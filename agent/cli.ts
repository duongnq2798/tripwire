/**
 * Tripwire CLI (tsx; the package is CommonJS, so everything runs inside main()).
 *
 *   once [--fixtures] [--no-publish] [--force-universe]   one cycle (live, or offline from test/fixtures)
 *   publish [--fixtures]                                 feeds, outbox flush, Memo anchor (after the data commit)
 *   replay <slot> [--fixtures]                           re-run decide() on stored inputs, diff with logged findings
 *   replay-last [N] [--fixtures]                         replay the last N runs (default 24)
 *   verify-chain [--fixtures]                            check the run hash chain and stored inputs
 *   watchdog                                             is the last healthy run older than 45 min, or 8 runs DEGRADED?
 *
 * `--fixtures` runs fully offline from test/fixtures with no keys (CoinGecko, DeepSeek, Discord, Telegram and the
 * Memo key are all ignored) and writes to DATA_DIR/fixtures-run (wiped first by `once`).
 * Secrets are never printed: the config summary shows presence and length only.
 */
import { appendFileSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import { describeConfig, loadLocalEnv, readConfig, type AgentConfig } from "./config";
import { DataStore, verifyChain } from "./act/store";
import { loadPolicyV1 } from "./policy/policy";
import { CoinGeckoSource } from "./sources/coingecko";
import { SolanaRpcSource } from "./sources/rpc";
import { FixtureStore, fixtureCgTransport, fixtureRpcTransport, DEFAULT_FIXTURES_DIR } from "./sources/fixtures";
import { SolanaRpcClient } from "./lib/solana-rpc";
import { agentCommit, publish, resolveSiteUrl, runCycle, triggerFromEnv, writeFailedRun } from "./run";
import { scheduledSlot } from "./schedule";
import { replayLast, replaySlot, type ReplayResult } from "./replay";
import { checkWatchdog } from "./watchdog";
import { FIXTURES_NOW, fixturePinned } from "./fixtures-mode";

const log = (m: string) => console.log(m);

function ghOutput(kv: Record<string, string | number | boolean>) {
  const f = process.env.GITHUB_OUTPUT;
  if (!f) return;
  appendFileSync(f, Object.entries(kv).map(([k, v]) => `${k}=${String(v).replace(/\n/g, " ")}`).join("\n") + "\n");
}

function dataDirFor(cfg: AgentConfig, fixtures: boolean): string {
  return fixtures ? path.join(cfg.dataDir, "fixtures-run") : cfg.dataDir;
}

async function cmdOnce(flags: Set<string>): Promise<number> {
  const fixtures = flags.has("--fixtures");
  if (!fixtures) loadLocalEnv();
  const cfg = readConfig(process.env, { fixtures });
  const policy = loadPolicyV1();
  const dataDir = dataDirFor(cfg, fixtures);
  if (fixtures && existsSync(dataDir)) rmSync(dataDir, { recursive: true, force: true });
  const store = new DataStore(dataDir);

  const startedAt = new Date();
  const now = fixtures ? FIXTURES_NOW : startedAt.toISOString();
  const { slot, scheduledAt } = scheduledSlot(new Date(now));
  const trigger = triggerFromEnv(fixtures);
  const commit = agentCommit();

  let fixtureStore: FixtureStore | null = null;
  let cg: CoinGeckoSource;
  let rpc: SolanaRpcSource;
  const maxCalls = Math.min(cfg.maxCoinGeckoCallsPerRun, policy.budget.maxCoinGeckoCallsPerRun);
  if (fixtures) {
    fixtureStore = FixtureStore.load(DEFAULT_FIXTURES_DIR);
    cg = new CoinGeckoSource({ transport: fixtureCgTransport(fixtureStore), maxCalls });
    rpc = new SolanaRpcSource({ transport: fixtureRpcTransport(fixtureStore), retries: 0 });
    log(`tripwire once --fixtures: offline from ${path.relative(process.cwd(), DEFAULT_FIXTURES_DIR) || DEFAULT_FIXTURES_DIR}, no keys used; data dir ${dataDir}`);
  } else {
    if (!cfg.coingecko.apiKey) {
      console.error("COINGECKO_API_KEY is not set (use --fixtures to run offline)");
      return 2;
    }
    cg = new CoinGeckoSource({ maxCalls, perSecond: policy.budget.coingeckoPerSecond });
    rpc = new SolanaRpcSource({ url: cfg.solanaRpcUrl, perSecond: policy.budget.rpcPerSecond });
    log(`tripwire once: ${JSON.stringify(describeConfig(cfg))}`);
  }
  log(`slot ${slot} (scheduled ${scheduledAt}, started ${startedAt.toISOString()}, trigger ${trigger})`);

  const outboxCfg = fixtures ? { discordWebhookUrl: null, telegram: { botToken: null, chatId: null } } : { discordWebhookUrl: cfg.discordWebhookUrl, telegram: cfg.telegram };
  const siteUrl = resolveSiteUrl();
  let status = "FAILED";
  try {
    const res = await runCycle({
      store,
      deps: { cg, rpc, fixtureStore },
      policy,
      startedAt,
      slot,
      scheduledAt,
      now,
      trigger,
      fixtures,
      pinned: fixtures ? fixturePinned(fixtureStore!) : undefined,
      universePages: fixtures ? 0 : undefined,
      forceUniverse: flags.has("--force-universe"),
      narrator: fixtures
        ? { apiKey: null, maxAlertsPerRun: 0 }
        : { apiKey: cfg.deepseek.apiKey, baseUrl: cfg.deepseek.baseUrl, model: cfg.deepseek.model, digestModel: cfg.deepseek.model, maxAlertsPerRun: Number(process.env.NARRATOR_MAX_PER_RUN) || 20 },
      outbox: outboxCfg,
      siteUrl,
      maxRemoverRpcChecks: fixtures ? 8 : Number(process.env.MAX_REMOVER_RPC_CHECKS) || 8,
      log,
      agentCommit: commit,
    });
    status = res.run.status;
    const s = res.run.stats!;
    log(
      `summary: status ${res.run.status}; universe ${res.run.pools.universeSize}, scanned ${res.run.pools.scanned}, skipped ${res.run.pools.skipped.length}; ` +
        `removal events ${s.removalEventsSeen} (${s.removalTxs} txs, ${s.alreadyKnown} already known); verified ${s.verified}, unverified ${s.unverified}, pending ${s.pending}; ` +
        `findings ${s.findings} (CRITICAL ${s.findingsBySeverity.CRITICAL}, WARNING ${s.findingsBySeverity.WARNING}, NOTICE ${s.findingsBySeverity.NOTICE}, none ${s.findingsBySeverity.none}); ` +
        `alerts ${s.alerts} (${s.alertsNew} new); CoinGecko calls ${res.run.calls.coingecko.total}; RPC calls ${res.run.calls.rpc.total}`,
    );
    for (const r of res.run.statusReasons) log(`  status reason: ${r}`);
    for (const n of res.run.notes ?? []) log(`  note: ${n}`);
    ghOutput({ slot, status: res.run.status, alerts: res.run.alerts.length, hash: res.run.hash });
  } catch (e) {
    console.error(`run failed: ${(e instanceof Error ? e.message : String(e)).replace(/https?:\/\/\S+/g, "<url>")}`);
    try {
      const run = writeFailedRun({ store, slot, scheduledAt, startedAt, now, trigger, policy, error: e, agentCommit: commit });
      log(`wrote FAILED run ${run.slot} (${run.hash.slice(0, 16)}…)`);
      ghOutput({ slot, status: "FAILED", alerts: 0, hash: run.hash });
    } catch (e2) {
      console.error(`could not write the FAILED run file: ${(e2 as Error).message}`);
    }
    return 1;
  }

  // Publish has its own failure path: the run file and state are already written (and posts may be sent), so a
  // publish error must not replace the successful run with a FAILED attempt. It is logged and exits non-zero.
  if (!flags.has("--no-publish")) {
    try {
      const p = await publish({
        store,
        outbox: outboxCfg,
        siteUrl,
        agentKeypair: fixtures ? null : cfg.agentKeypair,
        anchorRpc: !fixtures && cfg.agentKeypair ? new SolanaRpcClient({ url: cfg.solanaRpcUrl }) : null,
        log,
      });
      log(`publish: feed ${p.feedItems}; outbox delivered ${p.outbox.sent.length}; anchor ${p.anchor.map((a) => `${a.slot}:${a.status}`).join(", ") || "none"}`);
    } catch (e) {
      console.error(`publish failed (run ${slot} is kept as written): ${(e instanceof Error ? e.message : String(e)).replace(/https?:\/\/\S+/g, "<url>")}`);
      return 1;
    }
  }
  return status === "FAILED" ? 1 : 0;
}

async function cmdPublish(flags: Set<string>): Promise<number> {
  const fixtures = flags.has("--fixtures");
  if (!fixtures) loadLocalEnv();
  const cfg = readConfig(process.env, { fixtures });
  const store = new DataStore(dataDirFor(cfg, fixtures));
  const outboxCfg = fixtures ? { discordWebhookUrl: null, telegram: { botToken: null, chatId: null } } : { discordWebhookUrl: cfg.discordWebhookUrl, telegram: cfg.telegram };
  const p = await publish({
    store,
    outbox: outboxCfg,
    siteUrl: resolveSiteUrl(),
    agentKeypair: fixtures ? null : cfg.agentKeypair,
    anchorRpc: !fixtures && cfg.agentKeypair ? new SolanaRpcClient({ url: cfg.solanaRpcUrl }) : null,
    log,
  });
  log(`publish: feed ${p.feedItems}; outbox delivered ${p.outbox.sent.length}, retrying ${p.outbox.retrying.length}, failed ${p.outbox.failed.length}; anchor ${p.anchor.map((a) => `${a.slot}:${a.status}`).join(", ") || "none"}`);
  const head = store.readChainHead();
  if (head) ghOutput({ slot: head.slot, anchor: head.anchorStatus });
  return 0;
}

function printReplay(results: ReplayResult[]): number {
  let diffs = 0;
  let findings = 0;
  for (const r of results) {
    findings += r.reproduced;
    diffs += r.diffs.length;
    log(`replay ${r.slot}${r.attempt > 1 || r.ref.includes(".r") ? ` (attempt ${r.attempt})` : ""}: ${r.reproduced}/${r.findings} findings reproduced, ${r.diffs.length} diffs${r.stateNextChecked ? ", stateNext checked" : ""}`);
    for (const d of r.diffs) log(`  diff ${d.findingId}: ${d.problem}`);
  }
  log(`${results.length} runs replayed: ${findings} findings reproduced, ${diffs} diffs`);
  return diffs ? 1 : 0;
}

function cmdReplay(args: string[], flags: Set<string>): number {
  loadLocalEnv();
  const cfg = readConfig(process.env);
  const store = new DataStore(dataDirFor(cfg, flags.has("--fixtures")));
  const slot = args[0];
  if (!slot) {
    console.error("usage: replay <slot YYYY-MM-DDTHH:MM> [--fixtures]");
    return 2;
  }
  return printReplay(replaySlot(store, slot));
}

function cmdReplayLast(args: string[], flags: Set<string>): number {
  loadLocalEnv();
  const cfg = readConfig(process.env);
  const store = new DataStore(dataDirFor(cfg, flags.has("--fixtures")));
  const n = Number(args[0]) > 0 ? Number(args[0]) : 24;
  const results = replayLast(store, n);
  if (!results.length) log("no runs to replay");
  return printReplay(results);
}

function cmdVerifyChain(flags: Set<string>): number {
  loadLocalEnv();
  const cfg = readConfig(process.env);
  const dir = dataDirFor(cfg, flags.has("--fixtures"));
  const v = verifyChain(dir);
  log(`verify-chain ${dir}: ${v.ok ? "ok" : "FAILED"}; ${v.runs} runs (${v.firstSlot ?? "-"} → ${v.lastSlot ?? "-"}), head ${v.headHash ? v.headHash.slice(0, 16) + "…" : "-"}; evidence receipts re-hashed ${v.bodies.ok}/${v.bodies.checked} (${v.bodies.unverifiable} without raw text)`);
  for (const p of v.problems) log(`  problem ${p.slot ?? "-"} ${p.ref}: ${p.problem}`);
  for (const w of v.warnings) log(`  warning ${w.slot ?? "-"} ${w.ref}: ${w.problem}`);
  return v.ok ? 0 : 1;
}

function cmdWatchdog(): number {
  loadLocalEnv();
  const cfg = readConfig(process.env);
  const w = checkWatchdog(cfg.dataDir);
  log(JSON.stringify(w));
  ghOutput({ stale: w.stale, missed: w.missedRuns, last_slot: w.lastSuccessSlot ?? "none", age_min: w.ageMin ?? -1, reason: w.reason ?? "", degraded_streak: w.degradedStreak });
  return 0;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const rest = argv.slice(1);
  const flags = new Set(rest.filter((a) => a.startsWith("--")));
  const args = rest.filter((a) => !a.startsWith("--"));
  switch (cmd) {
    case "once":
      return cmdOnce(flags);
    case "publish":
      return cmdPublish(flags);
    case "replay":
      return cmdReplay(args, flags);
    case "replay-last":
      return cmdReplayLast(args, flags);
    case "verify-chain":
      return cmdVerifyChain(flags);
    case "watchdog":
      return cmdWatchdog();
    default:
      console.error("usage: tsx agent/cli.ts once|publish|replay <slot>|replay-last [N]|verify-chain|watchdog [--fixtures]");
      return 2;
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e) => {
    console.error((e instanceof Error ? e.message : String(e)).replace(/https?:\/\/\S+/g, "<url>"));
    process.exitCode = 1;
  },
);
