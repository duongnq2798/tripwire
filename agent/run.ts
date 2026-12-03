/**
 * One Tripwire cycle (spec section 3): UNIVERSE → OBSERVE → VERIFY → EVIDENCE → DECIDE → AFTERMATH → ACT.
 *
 * Phase 1, `runCycle` (writes files, no fan-out):
 *  - UNIVERSE hourly from the megafilter, otherwise from state (agent/universe.ts).
 *  - OBSERVE each pool's liquidity_events (kind=remove) back to its cursor; a pool's first sight backfills
 *    policy.scope.backfillHours and those findings are labelled "backfilled". Adds are read for pools with an
 *    active case (R5). Each pool has its own try/catch; a failed/capped scan is a SKIPPED pool record and no
 *    finding is made from it (its cursor does not move). A circuit breaker stops scanning above the policy's
 *    CoinGecko error rate and the run ends DEGRADED.
 *  - VERIFY every new removal tx against getTransaction (sources/rpc.ts). PENDING is kept in state and retried.
 *  - EVIDENCE for VERIFIED removals only: pool now, vaults now, LP supply, OHLCV, remover activity (R4).
 *  - DECIDE: the pure decide() on (cases, seen) + observations. Its inputs are stored beside the run file.
 *  - AFTERMATH for alerts that are 1h / 24h old (agent/aftermath.ts), before the run is sealed so its calls count.
 *  - ACT (writes): evidence packs, alert files (write-once), outbox items (idempotent), daily digest, the run
 *    file (hash chain), then state (cursors advance only here, after the run's files are written).
 * Phase 2, `publish` (after the data commit in Actions): feeds, outbox flush, Memo anchor (+ pending retries).
 */
import { execFileSync } from "node:child_process";
import { APP_ROOT } from "./config";
import { ATTRIBUTION_TEXT } from "./types";
import { buildRemovalPack, rowByKey, withCaseRows, withFindingRows } from "./evidence";
import { decide } from "./policy/decide";
import { narrate } from "./render/narrator";
import { renderAlert } from "./render/templates";
import { DataStore, hashCanonical, sealAlert, sealRun } from "./act/store";
import { enqueueAlert, enabledChannels, flushOutbox, makeSenders, type OutboxConfig } from "./act/outbox";
import { resolveSiteUrl, writeFeeds } from "./act/feeds";
import { anchorStoredRun, nextAnchorPending, type AnchorRpc } from "./act/anchor";
import { buildUniverse, loadPinned, type PinnedEntry, type UniverseScope } from "./universe";
import type { CoinGeckoSource, EventScanResult, JsonApiList, TradeAttrs } from "./sources/coingecko";
import { fetchAndVerifyRemoval, fetchPoolOrigin, withLpSupply, type SolanaRpcSource } from "./sources/rpc";
import { removerActivityFromRpc, removerActivityFromTrades, type RemoverWindow } from "./sources/remover";
import { toStoredBody } from "./sources/stored";
import type { FixtureStore } from "./sources/fixtures";
import { runAftermath } from "./aftermath";
import { maybeWriteDigest } from "./digest";
import type {
  AddEvent,
  AlertFile,
  Base58,
  DecideState,
  EvidencePack,
  Fetched,
  Iso,
  LiquidityEvent,
  Observations,
  PendingVerification,
  Policy,
  Pool,
  PoolCursor,
  PoolObservation,
  RemovalContext,
  RemovalEvent,
  RemovalObservation,
  RemoverActivity,
  RenderedText,
  RunAttemptRef,
  RunFile,
  RunStats,
  SlotId,
  State,
  StoredBody,
  VerifiedRemoval,
} from "./types";

export { SCHEDULE_MINUTES, scheduledSlot, slotsBetween } from "./schedule";

/* ======================================================================
 * Options
 * ==================================================================== */

export interface NarratorConfig {
  apiKey: string | null;
  baseUrl?: string;
  model?: string;
  digestModel?: string;
  /** Alert bodies narrated per run (the rest keep the template). */
  maxAlertsPerRun: number;
}

export interface RunDeps {
  cg: CoinGeckoSource;
  rpc: SolanaRpcSource;
  /** Offline runs: the recorded bodies, so stored evidence keeps each body's recorded receipt. */
  fixtureStore?: FixtureStore | null;
}

export interface RunCycleOptions {
  store: DataStore;
  deps: RunDeps;
  policy: Policy;
  /** Actual start (wall clock). */
  startedAt: Date;
  slot: SlotId;
  scheduledAt: Iso;
  /** The run's logical "now" passed to decide() (actual start for live runs; fixed for fixtures). */
  now: Iso;
  trigger: RunFile["trigger"];
  fixtures: boolean;
  pinned?: PinnedEntry[];
  /** Megafilter pages override (fixtures mode: 0, i.e. pinned pools only). */
  universePages?: number;
  forceUniverse?: boolean;
  narrator: NarratorConfig;
  outbox: OutboxConfig;
  siteUrl: string | null;
  /** CoinGecko calls kept back from scanning for evidence and aftermath. Default 30. */
  evidenceReserve?: number;
  /** Removals per run that may use the R4 RPC fallback (up to 21 RPC calls each). Default 8. */
  maxRemoverRpcChecks?: number;
  /** Aftermath records per run. Default 12. */
  maxAftermathPerRun?: number;
  log?: (msg: string) => void;
  agentCommit?: string | null;
}

export interface RunCycleResult {
  run: RunFile;
  runRef: string;
  alertsWritten: string[];
  sampleAlert: AlertFile | null;
}

/* ======================================================================
 * Helpers
 * ==================================================================== */

const HOUR = 3600_000;
const noUrl = (s: string) => s.replace(/https?:\/\/\S+/g, "<url>").slice(0, 300);
const errMsg = (e: unknown) => noUrl(e instanceof Error ? e.message : String(e));
const isNotRecorded = (reason: string | null | undefined) => !!reason && reason.includes("no recorded fixture");

export function agentCommit(): string | null {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: APP_ROOT, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || null;
  } catch {
    return null;
  }
}

export function triggerFromEnv(fixtures: boolean): RunFile["trigger"] {
  if (fixtures) return "fixtures";
  if (process.env.GITHUB_EVENT_NAME === "schedule") return "schedule";
  if (process.env.GITHUB_EVENT_NAME === "workflow_dispatch") return "dispatch";
  return "local";
}

function isActiveCase(state: string): boolean {
  return state === "open" || state === "escalated" || state === "refilled";
}

interface Group {
  pool: Pool;
  /** All events of this tx in this pool (sameTxEvents); the first is the observation's event. */
  events: RemovalEvent[];
  eventBody: StoredBody;
  backfilled: boolean;
  fromPending: PendingVerification | null;
}

interface Verified {
  group: Group;
  event: RemovalEvent;
  verification: VerifiedRemoval;
  txBody: StoredBody | null;
  bodies: StoredBody[];
  pack: EvidencePack | null;
  removerActivity: RemoverActivity | null;
  context: RemovalContext;
}

/* ======================================================================
 * runCycle
 * ==================================================================== */

export async function runCycle(o: RunCycleOptions): Promise<RunCycleResult> {
  const { store, deps, policy } = o;
  const { cg, rpc } = deps;
  const log = o.log ?? (() => {});
  const now = o.now;
  const nowMs = Date.parse(now);
  const state = store.loadState();
  const errors: RunFile["errors"] = [];
  const notes: string[] = [];
  const statusReasons: string[] = [];
  const reserve = o.evidenceReserve ?? 30;
  let notRecorded = 0;

  /** StoredBody for a fetched response; offline runs reuse the recorded body (and its receipt). */
  const bodyOf = <T>(f: Fetched<T>, ref: string, trim?: null): StoredBody => {
    if (deps.fixtureStore) {
      const sb = deps.fixtureStore.bodies.find((b) => b.bodySha256 === f.provenance.bodySha256);
      if (sb) return { ...sb, ref };
    }
    return toStoredBody(f, ref, trim);
  };
  const copyBody = (sb: StoredBody, ref: string): StoredBody => ({ ...sb, ref });
  const cgFail = (stage: string, pool: Base58 | undefined, reason: string) => {
    if (o.fixtures && isNotRecorded(reason)) {
      notRecorded++;
      return;
    }
    errors.push({ stage, ...(pool ? { pool } : {}), message: noUrl(reason) });
  };

  /* ---------------- 1. UNIVERSE ---------------- */
  const scope: UniverseScope = {
    dexes: policy.scope.dexes,
    quoteMints: policy.scope.quoteMints,
    universe: { ...policy.scope.universe, pages: o.universePages ?? policy.scope.universe.pages },
    openCaseWatchHours: policy.scope.openCaseWatchHours,
  };
  const { universe, report } = await buildUniverse({
    cg,
    prev: state.universe,
    cases: state.cases,
    pinned: o.pinned ?? loadPinned(),
    now,
    policyVersion: policy.version,
    scope,
    force: o.forceUniverse,
  });
  for (const e of report.errors) errors.push({ stage: "universe", message: noUrl(e) });
  if (report.carriedOver.length) statusReasons.push(`universe: megafilter refresh incomplete, ${report.carriedOver.length} pools carried over`);
  if (report.unresolved.length) notes.push(`universe: ${report.unresolved.length} pinned/open-case pools unresolved`);
  if (o.fixtures) notes.push("fixtures mode: universe = recorded fixture pools (pinned); megafilter not called");
  log(`universe: ${universe.pools.length} pools (refreshed: ${report.refreshed}, out of scope: ${universe.outOfScope.length})`);

  /* ---------------- 2. OBSERVE ---------------- */
  const prevRun = state.chainHead ? store.readRun(state.chainHead.slot) : null;
  const rolloverPrev = new Set(prevRun?.pools.rollover ?? []);
  const activeCasePools = new Set(Object.values(state.cases).filter((c) => isActiveCase(c.state)).map((c) => c.pool));
  const order = [...universe.pools].sort((a, b) => {
    const ka = rolloverPrev.has(a.address) ? 0 : activeCasePools.has(a.address) ? 1 : 2;
    const kb = rolloverPrev.has(b.address) ? 0 : activeCasePools.has(b.address) ? 1 : 2;
    return ka - kb;
  });

  const known = new Set<string>();
  for (const c of Object.values(state.cases)) for (const r of c.removals) known.add(r.txSig);
  for (const sig of Object.keys(state.seen ?? {})) known.add(sig);
  const pendingSigs = new Set(state.pending.map((p) => p.txSig));

  const cursorsNext: Record<Base58, PoolCursor> = { ...state.cursors };
  const poolObs: PoolObservation[] = [];
  const skipped: RunFile["pools"]["skipped"] = [];
  const rollover: Base58[] = [];
  const groups: Group[] = [];
  const adds: AddEvent[] = [];
  let breaker = false;
  let removalEventsSeen = 0;
  let alreadyKnown = 0;
  let scanned = 0;
  const backfillSince = new Date(nowMs - policy.scope.backfillHours * HOUR).toISOString();

  const breakerTripped = () => {
    const s = cg.stats();
    const total = s.total - notRecorded;
    const errs = s.errors - notRecorded;
    return total >= 10 && errs / total > policy.budget.circuitBreakerErrorRate;
  };

  for (const pool of order) {
    const skip = (reason: string, roll: boolean) => {
      skipped.push({ pool: pool.address, reason });
      if (roll) rollover.push(pool.address);
      poolObs.push({ pool: pool.address, status: "skipped", skipReason: reason, removalsSeen: 0, addsSeen: 0 });
    };
    if (breaker) {
      skip("circuit breaker", true);
      continue;
    }
    if (cg.remaining <= reserve) {
      skip("budget cap", true);
      continue;
    }
    try {
      const cursor = state.cursors[pool.address];
      const firstSight = !cursor;
      const scan: EventScanResult = await cg.scanLiquidityEvents(pool.address, {
        kind: "remove",
        minVolumeUsd: policy.scope.minEventVolumeUsd,
        stopAtTxSig: cursor?.lastRemoveTxSig ?? null,
        stopBeforeIso: cursor ? (cursor.lastRemoveAt ?? new Date(Date.parse(cursor.firstScannedAt) - policy.scope.backfillHours * HOUR).toISOString()) : null,
        backfillSinceIso: firstSight ? backfillSince : null,
      });
      if (scan.status !== "OK") {
        const reason = scan.status === "SKIPPED" ? "budget cap" : (scan.reason ?? "error");
        if (o.fixtures && isNotRecorded(reason)) {
          notRecorded++;
          skip("not recorded (fixtures mode)", false);
        } else {
          skip(reason, scan.status === "SKIPPED");
          if (scan.status === "ERROR") errors.push({ stage: "observe", pool: pool.address, message: noUrl(reason) });
        }
        if (breakerTripped()) breaker = true;
        continue;
      }
      scanned++;
      for (const inv of scan.invalid) errors.push({ stage: "observe", pool: pool.address, message: `unparseable event row: ${inv}` });
      if (!scan.complete) errors.push({ stage: "observe", pool: pool.address, message: `scan stopped at the page limit (${scan.stopReason}); older events not read` });
      removalEventsSeen += scan.events.length;

      // Group by tx (one tx can yield several events), keeping the page each came from.
      const byTx = new Map<string, RemovalEvent[]>();
      for (const ev of scan.events as RemovalEvent[]) {
        const list = byTx.get(ev.txSig) ?? [];
        list.push(ev);
        byTx.set(ev.txSig, list);
      }
      for (const [sig, evs] of byTx) {
        if (known.has(sig) || pendingSigs.has(sig)) {
          alreadyKnown++;
          continue;
        }
        const page = scan.pages.find((p) => p.provenance.bodySha256 === evs[0].provenance.bodySha256);
        if (!page) {
          errors.push({ stage: "observe", pool: pool.address, message: `page body for ${sig.slice(0, 8)} not found` });
          continue;
        }
        const ref = `evidence/${sig}/events-remove.json`;
        const events = evs.map((e) => ({ ...e, bodyRef: ref }));
        groups.push({ pool, events, eventBody: bodyOf(page, ref, null), backfilled: firstSight, fromPending: null });
      }

      // Cursor: newest event seen (only after a complete OK scan; saved with state at the end of the run).
      const newest = scan.events[0];
      cursorsNext[pool.address] = {
        lastRemoveTxSig: newest?.txSig ?? cursor?.lastRemoveTxSig ?? null,
        lastRemoveAt: newest?.blockTimestamp ?? cursor?.lastRemoveAt ?? null,
        lastAddTxSig: cursor?.lastAddTxSig ?? null,
        lastAddAt: cursor?.lastAddAt ?? null,
        firstScannedAt: cursor?.firstScannedAt ?? now,
        ...(cursor?.lastAddCheckedAt ? { lastAddCheckedAt: cursor.lastAddCheckedAt } : {}),
      };

      poolObs.push({ pool: pool.address, status: "scanned", skipReason: null, removalsSeen: scan.events.length, addsSeen: 0 });
      if (breakerTripped()) breaker = true;
    } catch (e) {
      // Failure isolation: one pool's crash never ends the run.
      skip(`error: ${errMsg(e)}`, false);
      errors.push({ stage: "observe", pool: pool.address, message: errMsg(e) });
    }
  }
  // Adds (R5) for pools with an active case: a second, lower-priority pass after every removal scan, least
  // recently checked first, within the budget left above the evidence reserve. Pools not reached this run are
  // checked first next run (refills only ever lower a severity, so they never delay an alert).
  const addCandidates = Object.values(state.cases)
    .filter((c) => isActiveCase(c.state) && poolObs.some((p) => p.pool === c.pool && p.status === "scanned"))
    .sort((a, b) => (cursorsNext[a.pool]?.lastAddCheckedAt ?? "").localeCompare(cursorsNext[b.pool]?.lastAddCheckedAt ?? "") || a.pool.localeCompare(b.pool));
  const addChecked = new Set<Base58>();
  let addDeferred = 0;
  for (const c of addCandidates) {
    if (addChecked.has(c.pool)) continue;
    if (breaker || cg.remaining <= reserve) {
      addDeferred++;
      continue;
    }
    addChecked.add(c.pool);
    try {
      const cursor = cursorsNext[c.pool];
      const addScan = await cg.scanLiquidityEvents(c.pool, {
        kind: "add",
        stopAtTxSig: cursor?.lastAddTxSig ?? null,
        stopBeforeIso: cursor?.lastAddAt ?? c.episodeStartAt ?? c.openedAt,
        maxPages: 2,
      });
      if (addScan.status !== "OK") {
        cgFail("observe-adds", c.pool, addScan.status === "SKIPPED" ? "budget cap" : (addScan.reason ?? "error"));
        continue;
      }
      let n = 0;
      for (const ev of addScan.events) {
        const page = addScan.pages.find((p) => p.provenance.bodySha256 === ev.provenance.bodySha256);
        if (!page) continue;
        const ref = `evidence/${ev.txSig}/events-add.json`;
        if (!store.exists(ref)) store.writeJson(ref, bodyOf(page, ref, null));
        adds.push({ ...(ev as AddEvent), bodyRef: ref });
        n++;
      }
      const newestAdd = addScan.events[0];
      cursorsNext[c.pool] = {
        ...cursorsNext[c.pool],
        ...(newestAdd ? { lastAddTxSig: newestAdd.txSig, lastAddAt: newestAdd.blockTimestamp } : {}),
        lastAddCheckedAt: now,
      };
      const po = poolObs.find((p) => p.pool === c.pool);
      if (po) po.addsSeen = n;
      if (breakerTripped()) breaker = true;
    } catch (e) {
      errors.push({ stage: "observe-adds", pool: c.pool, message: errMsg(e) });
    }
  }
  if (addDeferred) notes.push(`adds: ${addDeferred} active-case pools not checked this run (budget); checked first next run`);
  if (breaker) statusReasons.push(`circuit breaker: CoinGecko error rate above ${policy.budget.circuitBreakerErrorRate * 100}%`);
  const realSkips = skipped.filter((s) => s.reason !== "not recorded (fixtures mode)");
  if (realSkips.length) {
    const byReason = new Map<string, number>();
    for (const s of realSkips) byReason.set(s.reason, (byReason.get(s.reason) ?? 0) + 1);
    statusReasons.push(`${realSkips.length} pools skipped: ${[...byReason].map(([r, n]) => `${n} ${r}`).join(", ")}`);
  }
  const notRecordedPools = skipped.length - realSkips.length;
  if (notRecordedPools) notes.push(`${notRecordedPools} pools have no recorded events (fixtures mode)`);
  log(`observe: ${scanned}/${universe.pools.length} pools scanned, ${removalEventsSeen} removal events, ${groups.length} new removal txs, ${alreadyKnown} already known, ${adds.length} adds`);

  /* ---------------- 2b. PENDING retries ---------------- */
  const pendingNext: PendingVerification[] = [];
  let pendingRetried = 0;
  for (const p of state.pending) {
    if (known.has(p.txSig)) continue;
    const pool = universe.pools.find((x) => x.address === p.pool) ?? (p.poolMeta ? ({ ...p.poolMeta, inclusion: [], firstSeenAt: p.firstSeenAt, lastSeenInMegafilterAt: null, origin: null } as Pool) : null);
    const ref = `evidence/${p.txSig}/events-remove.json`;
    const eventBody = store.readJson<StoredBody>(ref);
    if (!pool || !eventBody) {
      errors.push({ stage: "verify", pool: p.pool, message: `pending ${p.txSig.slice(0, 8)}: ${!pool ? "pool metadata" : "event body"} missing; dropped` });
      continue;
    }
    pendingRetried++;
    groups.push({ pool, events: [{ ...p.event, bodyRef: ref }], eventBody, backfilled: p.backfilled ?? false, fromPending: p });
  }

  /* ---------------- 3. VERIFY ---------------- */
  const verified: Verified[] = [];
  const unverifiedObs: RemovalObservation[] = [];
  const pendingObs: RemovalObservation[] = [];
  const runPending: RunFile["pending"] = [];
  const runUnverified: RunFile["unverified"] = [];

  for (const g of groups) {
    const event = g.events[0];
    const sig = event.txSig;
    try {
      const { verification: v0, fetched } = await fetchAndVerifyRemoval(rpc, event, {
        dex: g.pool.dex,
        verifiedAt: now,
        quoteSymbol: g.pool.quoteSymbol,
        sameTxEvents: g.events.length > 1 ? g.events : undefined,
        vaultDeltaTolerance: policy.verification.vaultDeltaTolerance,
        blockTimeToleranceSec: policy.verification.blockTimeToleranceSec,
        programs: policy.verification.programs,
      });
      const txRef = `evidence/${sig}/tx.json`;
      const txBody = fetched?.data ? bodyOf(fetched, txRef) : null;
      const verification: VerifiedRemoval = { ...v0, txBodyRef: txBody ? txRef : null };
      const frozen = store.hasAlert(sig);
      if (!frozen) {
        store.writeJson(g.eventBody.ref, g.eventBody);
        if (txBody) store.writeJson(txRef, txBody);
      }
      const context = contextFor(g.pool, event);
      if (verification.status === "PENDING") {
        const attempts = (g.fromPending?.attempts ?? 0) + 1;
        const reason = verification.rpcError ?? verification.reasons.join("; ") ?? "pending";
        runPending.push({ txSig: sig, pool: g.pool.address, reason: noUrl(reason) });
        pendingObs.push({ event, verification, removerActivity: null, backfilled: g.backfilled, evidence: null, context });
        if (attempts < policy.verification.maxPendingRuns) {
          pendingNext.push({
            txSig: sig,
            pool: g.pool.address,
            eventId: event.id,
            firstSeenAt: g.fromPending?.firstSeenAt ?? now,
            attempts,
            lastError: noUrl(reason),
            event,
            backfilled: g.backfilled,
            poolMeta: { address: g.pool.address, dex: g.pool.dex, name: g.pool.name, baseMint: g.pool.baseMint, quoteMint: g.pool.quoteMint, quoteSymbol: g.pool.quoteSymbol, poolCreatedAt: g.pool.poolCreatedAt },
          });
        } else errors.push({ stage: "verify", pool: g.pool.address, message: `${sig.slice(0, 8)} still PENDING after ${attempts} runs; no longer retried` });
        continue;
      }
      if (verification.status === "UNVERIFIED") {
        runUnverified.push({ txSig: sig, pool: g.pool.address, reasons: verification.reasons });
        unverifiedObs.push({ event, verification, removerActivity: null, backfilled: g.backfilled, evidence: null, context });
        continue;
      }
      verified.push({ group: g, event, verification, txBody, bodies: txBody ? [g.eventBody, txBody] : [g.eventBody], pack: null, removerActivity: null, context });
    } catch (e) {
      errors.push({ stage: "verify", pool: g.pool.address, message: `${sig.slice(0, 8)}: ${errMsg(e)}` });
    }
  }
  log(`verify: ${verified.length} VERIFIED, ${runUnverified.length} UNVERIFIED, ${runPending.length} PENDING`);

  /* ---------------- 4. EVIDENCE (VERIFIED only) ---------------- */
  // Biggest shares first, so the CoinGecko budget goes to the removals most likely to alert.
  verified.sort((a, b) => (b.verification.sharePct ?? 0) - (a.verification.sharePct ?? 0) || a.event.txSig.localeCompare(b.event.txSig));
  const poolNowCache = new Map<Base58, StoredBody | null>();
  const ohlcvCache = new Map<Base58, StoredBody | null>();
  const tradesCache = new Map<Base58, Fetched<JsonApiList<TradeAttrs>> | string>();
  const vaultCache = new Map<Base58, StoredBody | null>();
  const originTried = new Set<Base58>();
  let rpcFallbacks = 0;
  let evidenceBudgetSkips = 0;
  const aftermathReserve = 4;

  for (const x of verified) {
    const { event, verification: v, group } = x;
    const sig = event.txSig;
    const pool = group.pool;
    try {
      // Pool origin (context only), one getAccountInfo per pool, cached in the universe.
      if (pool.origin == null && !originTried.has(pool.address)) {
        originTried.add(pool.address);
        const r = await fetchPoolOrigin(rpc, pool.address, pool.dex);
        if (r.origin) {
          pool.origin = r.origin;
          const up = universe.pools.find((p) => p.address === pool.address);
          if (up) up.origin = r.origin;
        }
      }
      x.context = contextFor(pool, event);

      // Pool now (reported reserve, price).
      if (!poolNowCache.has(pool.address)) {
        let sb: StoredBody | null = null;
        if (cg.remaining > aftermathReserve) {
          const r = await cg.pool(pool.address);
          if (r.status === "OK") sb = bodyOf(r.fetched, "pool-now.json", null);
          else cgFail("evidence", pool.address, r.status === "SKIPPED" ? "pools/{pool}: budget cap" : r.reason);
        } else evidenceBudgetSkips++;
        poolNowCache.set(pool.address, sb);
      }
      const poolNowSb = poolNowCache.get(pool.address);
      const poolNow = poolNowSb ? copyBody(poolNowSb, `evidence/${sig}/pool-now.json`) : null;

      // Vaults now (onchain), cached per vault account.
      const vaultNow = async (account: string | undefined, name: string): Promise<StoredBody | null> => {
        if (!account) return null;
        if (!vaultCache.has(account)) {
          const r = await rpc.getTokenAccountBalance(account);
          vaultCache.set(account, r.status === "OK" ? bodyOf(r.fetched, "vault.json") : null);
          if (r.status !== "OK" && !(o.fixtures && isNotRecorded(r.reason))) errors.push({ stage: "evidence", pool: pool.address, message: `getTokenAccountBalance: ${noUrl(r.reason)}` });
        }
        const sb = vaultCache.get(account);
        return sb ? copyBody(sb, `evidence/${sig}/${name}.json`) : null;
      };
      const quoteVaultNow = await vaultNow(v.quoteVault?.account, "quote-vault-now");
      const baseVaultNow = await vaultNow(v.baseVault?.account, "base-vault-now");

      // LP supply now (PumpSwap LP mint).
      let lpSupplyNow: StoredBody | null = null;
      let verification = v;
      if (v.lp?.kind === "lp-mint" && v.lp.mint) {
        const r = await rpc.getTokenSupply(v.lp.mint);
        if (r.status === "OK") {
          lpSupplyNow = bodyOf(r.fetched, `evidence/${sig}/lp-supply-now.json`);
          verification = { ...v, lp: withLpSupply(v.lp, r.fetched.data?.value ?? null) };
        }
      }

      // OHLCV (price before / after), one call per pool.
      if (!ohlcvCache.has(pool.address)) {
        let sb: StoredBody | null = null;
        if (cg.remaining > aftermathReserve) {
          const newest = Math.max(...verified.filter((y) => y.group.pool.address === pool.address).map((y) => Date.parse(y.event.blockTimestamp)));
          // Live: for older events ask for candles ending shortly after the event. Fixtures: the recorded request.
          const before = !o.fixtures && nowMs - newest > 6 * HOUR ? Math.floor(newest / 1000) + 3600 : undefined;
          const r = await cg.ohlcvMinute(pool.address, { aggregate: 5, limit: 100, beforeTimestamp: before });
          if (r.status === "OK") sb = bodyOf(r.fetched, "ohlcv.json", null);
          else cgFail("evidence", pool.address, r.status === "SKIPPED" ? "ohlcv: budget cap" : r.reason);
        } else evidenceBudgetSkips++;
        ohlcvCache.set(pool.address, sb);
      }
      const ohlcvSb = ohlcvCache.get(pool.address);
      const ohlcv = ohlcvSb ? copyBody(ohlcvSb, `evidence/${sig}/ohlcv.json`) : null;

      // R4: did the remover sell within the window?
      x.removerActivity = await removerActivity(event, pool);

      const pack = buildRemovalPack({
        createdAt: now,
        event,
        eventBody: group.eventBody,
        verification,
        txBody: x.txBody!,
        pool: { address: pool.address, name: pool.name, dex: pool.dex, origin: pool.origin ?? null },
        poolNow: poolNow ? { body: poolNow, attrsPointer: "/data/attributes" } : null,
        quoteVaultNow,
        baseVaultNow,
        ohlcv,
        lpSupplyNow,
        removerActivity: x.removerActivity,
      });
      x.verification = verification;
      x.pack = pack;
      x.bodies = [group.eventBody, x.txBody!, poolNow, quoteVaultNow, baseVaultNow, lpSupplyNow, ohlcv].filter((b): b is StoredBody => !!b);
    } catch (e) {
      errors.push({ stage: "evidence", pool: pool.address, message: `${sig.slice(0, 8)}: ${errMsg(e)}` });
    }
  }

  async function removerActivity(event: RemovalEvent, pool: Pool): Promise<RemoverActivity> {
    const windowMin = policy.rules.R4.windowMin;
    const endMs = Date.parse(event.blockTimestamp) + windowMin * 60_000;
    const na = (reason: string): RemoverActivity => ({ status: "n/a", source: null, windowMin, reason, sells: [], firstSellAt: null, provenance: [] });
    if (nowMs < endMs) return na(`window still open until ${new Date(endMs).toISOString()}`);
    const w: RemoverWindow = {
      remover: event.from,
      baseMint: event.raw.base_token_address,
      quoteMint: event.raw.quote_token_address,
      eventAt: event.blockTimestamp,
      removalTxSig: event.txSig,
      windowMin,
    };
    if (!tradesCache.has(pool.address)) {
      if (cg.remaining > aftermathReserve) {
        const r = await cg.trades(pool.address);
        if (r.status === "OK") tradesCache.set(pool.address, r.fetched);
        else {
          tradesCache.set(pool.address, r.status === "SKIPPED" ? "budget cap" : `fetch failed: ${r.reason}`);
          if (r.status === "ERROR") cgFail("evidence", pool.address, `trades: ${r.reason}`);
        }
      } else {
        tradesCache.set(pool.address, "budget cap");
        evidenceBudgetSkips++;
      }
    }
    const t = tradesCache.get(pool.address)!;
    const fromTrades: RemoverActivity =
      typeof t === "string" ? { ...na(t), source: "coingecko-trades" } : removerActivityFromTrades(t, w);
    if (fromTrades.status !== "n/a") return fromTrades;
    const max = o.maxRemoverRpcChecks ?? 8;
    if (rpcFallbacks >= max) return { ...na(`trades: ${fromTrades.reason}; rpc: fallback limit of ${max} removals per run reached`), provenance: fromTrades.provenance };
    rpcFallbacks++;
    const fromRpc = await removerActivityFromRpc(rpc, w, { now });
    if (fromRpc.status !== "n/a") return { ...fromRpc, provenance: [...fromTrades.provenance, ...fromRpc.provenance] };
    return { ...na(`trades: ${fromTrades.reason}; rpc: ${fromRpc.reason}`), provenance: [...fromTrades.provenance, ...fromRpc.provenance] };
  }

  // A VERIFIED removal whose evidence pass crashed is not decided on partial data: it is retried next run.
  for (const x of verified) {
    if (x.pack) continue;
    const g = x.group;
    runPending.push({ txSig: x.event.txSig, pool: g.pool.address, reason: "evidence pass failed" });
    pendingNext.push({
      txSig: x.event.txSig,
      pool: g.pool.address,
      eventId: x.event.id,
      firstSeenAt: g.fromPending?.firstSeenAt ?? now,
      attempts: (g.fromPending?.attempts ?? 0) + 1,
      lastError: "evidence pass failed",
      event: x.event,
      backfilled: g.backfilled,
      poolMeta: { address: g.pool.address, dex: g.pool.dex, name: g.pool.name, baseMint: g.pool.baseMint, quoteMint: g.pool.quoteMint, quoteSymbol: g.pool.quoteSymbol, poolCreatedAt: g.pool.poolCreatedAt },
    });
  }

  if (evidenceBudgetSkips) notes.push(`evidence: ${evidenceBudgetSkips} CoinGecko context calls not made (per-run budget); those rows are absent, the decision inputs are chain values`);

  /* ---------------- 5. DECIDE ---------------- */
  const removals: RemovalObservation[] = [
    ...verified.filter((x) => x.pack).map((x) => ({ event: x.event, verification: x.verification, removerActivity: x.removerActivity, backfilled: x.group.backfilled, evidence: x.pack, context: x.context })),
    ...unverifiedObs,
    ...pendingObs,
  ];
  const observations: Observations = { slot: o.slot, now, pools: poolObs, removals, adds };
  const prevDecide: DecideState = { cases: state.cases, seen: state.seen ?? {} };
  const result = decide(prevDecide, observations, policy);
  log(`decide: ${result.findings.length} findings, ${result.findings.filter((f) => f.alert).length} alerting`);

  /* ---------------- 6. AFTERMATH (alerts 1h / 24h old) ---------------- */
  let aftermathRefs: string[] = [];
  try {
    const am = await runAftermath({
      store,
      cg,
      rpc,
      now,
      slot: o.slot,
      cases: result.stateNext.cases,
      maxPerRun: o.maxAftermathPerRun ?? 12,
      bodyOf,
      onError: (stage, msg, pool) => cgFail(stage, pool, msg),
    });
    aftermathRefs = am.written;
    if (am.deferred) notes.push(`aftermath: ${am.deferred} deferred to the next run`);
  } catch (e) {
    errors.push({ stage: "aftermath", message: errMsg(e) });
  }

  /* ---------------- 7. ACT: evidence, alerts, outbox ---------------- */
  const byTx = new Map(verified.map((x) => [x.event.txSig, x]));
  const alertIds: Base58[] = [];
  const alertsWritten: string[] = [];
  let sampleAlert: AlertFile | null = null;
  let narrated = 0;
  let outbox = state.outbox;
  let outboxEnqueued = 0;
  const channels = enabledChannels(o.outbox);
  const latency: RunFile["latency"] = [];

  for (const f of result.findings) {
    if (f.type !== "removal") {
      if (f.type === "refill" && f.alert) notes.push(`refill finding ${f.id}: recorded in the case and this run file (no alert file)`);
      continue;
    }
    const x = byTx.get(f.txSig);
    if (!x?.pack) continue;
    try {
      const c = result.stateNext.cases[f.caseId];
      let pack: EvidencePack = { ...x.pack, rows: [...x.pack.rows, ...(f.computedEvidence ?? [])] };
      pack = withFindingRows(pack, f);
      if (c) pack = withCaseRows(pack, c, { now, windowHours: policy.rules.R3.windowHours });
      const frozen = store.hasAlert(f.txSig);
      if (!frozen) store.writeEvidence(pack, x.bodies);

      if (!f.alert) continue;
      alertIds.push(f.txSig);
      if (frozen) {
        // A re-run never rebuilds an alert (alerts are immutable); the outbox below is idempotent anyway.
        const existing = store.readAlert(f.txSig);
        if (existing) ({ outbox } = withEnqueue(outbox, existing));
        continue;
      }
      const ctx = { disputed: f.disputed, backfilled: f.backfilled, removerStatus: x.removerActivity?.status ?? null };
      const texts = renderAlert(pack, ctx);
      let body: RenderedText = texts.body;
      let bodyTemplate: RenderedText | undefined;
      if (o.narrator.apiKey && narrated < o.narrator.maxAlertsPerRun) {
        narrated++;
        const n = await narrate(pack, texts.body, { apiKey: o.narrator.apiKey, baseUrl: o.narrator.baseUrl, model: o.narrator.model, purpose: "alert" });
        if (n.narrator === "deepseek") {
          body = n;
          bodyTemplate = texts.body;
        } else body = n;
      }
      const pool = x.group.pool;
      const alert = sealAlert({
        schema: "tripwire.alert.v1",
        id: f.txSig,
        slot: o.slot,
        createdAt: now,
        pool: { address: pool.address, dex: pool.dex, name: pool.name, baseMint: pool.baseMint, quoteMint: pool.quoteMint, quoteSymbol: pool.quoteSymbol, poolCreatedAt: pool.poolCreatedAt, origin: pool.origin ?? null },
        remover: f.remover,
        caseId: f.caseId,
        severity: f.severity!,
        rulesFired: f.rulesFired,
        hits: f.hits,
        disputed: f.disputed,
        backfilled: f.backfilled,
        event: x.event,
        verification: x.verification,
        removerActivity: x.removerActivity,
        poolNow: {
          reportedReserveUsdEvidenceId: rowByKey(pack, "pool.reportedReserveUsd")?.id ?? null,
          quoteVaultNowEvidenceId: rowByKey(pack, "quoteVault.now")?.id ?? null,
          baseVaultNowEvidenceId: rowByKey(pack, "baseVault.now")?.id ?? null,
        },
        evidence: pack,
        text: bodyTemplate ? { headline: texts.headline, body, bodyTemplate } : { headline: texts.headline, body },
        policyVersion: f.policyVersion,
        attribution: ATTRIBUTION_TEXT,
      });
      store.writeAlert(alert);
      alertsWritten.push(alert.id);
      if (!sampleAlert || (bodyTemplate && !sampleAlert.text.bodyTemplate)) sampleAlert = alert;
      ({ outbox } = withEnqueue(outbox, alert));
      if (!f.backfilled) {
        const committedAt = new Date().toISOString();
        latency.push({ txSig: f.txSig, blockTimestamp: x.event.blockTimestamp, committedAt, seconds: Math.round((Date.parse(committedAt) - Date.parse(x.event.blockTimestamp)) / 1000) });
      }
    } catch (e) {
      errors.push({ stage: "act", pool: f.pool, message: `${f.txSig.slice(0, 8)}: ${errMsg(e)}` });
    }
  }

  function withEnqueue(ob: typeof outbox, alert: AlertFile) {
    const r = enqueueAlert(ob, alert, channels, { now, siteUrl: o.siteUrl });
    outboxEnqueued += r.added.length;
    return r;
  }
  log(`act: ${alertIds.length} alerts (${alertsWritten.length} new), ${outboxEnqueued} outbox items enqueued, ${narrated} narrated`);

  /* ---------------- 8. Daily digest (once per UTC day) ---------------- */
  let digestRef: string | null = null;
  try {
    const d = await maybeWriteDigest({
      store,
      now,
      slot: o.slot,
      narrator: o.narrator.apiKey ? { apiKey: o.narrator.apiKey, baseUrl: o.narrator.baseUrl, model: o.narrator.digestModel ?? o.narrator.model } : null,
    });
    digestRef = d?.ref ?? null;
    if (d) log(`digest: ${d.ref} (${d.file.text.narrator})`);
  } catch (e) {
    errors.push({ stage: "digest", message: errMsg(e) });
  }

  /* ---------------- 9. Run file (hash chain) and state ---------------- */
  const existing = store.readRun(o.slot);
  const attempt = existing ? (existing.attempt ?? 1) + 1 : 1;
  const rerunOf: RunAttemptRef[] = [];
  if (existing) {
    rerunOf.push(...(existing.rerunOf ?? []));
    const ref = store.archiveRunAttempt(existing);
    rerunOf.push({ attempt: existing.attempt ?? 1, ref, hash: existing.hash, startedAt: existing.startedAt, alerts: existing.alerts, memoSig: existing.memoSig });
    notes.push(`re-run of slot ${o.slot} (attempt ${attempt}); earlier attempt archived at ${ref}`);
  }
  const inputs = store.writeRunInputs(o.slot, observations, prevDecide, attempt);
  const cgStats = cg.stats();
  const rpcStats = rpc.stats();
  if (cgStats.capped) statusReasons.push(`CoinGecko call cap of ${cgStats.maxCalls} reached (${cgStats.skippedByCap} calls skipped)`);
  const realErrRate = cgStats.total - notRecorded > 0 ? (cgStats.errors - notRecorded) / (cgStats.total - notRecorded) : 0;
  if (!breaker && realErrRate > policy.budget.circuitBreakerErrorRate) statusReasons.push(`CoinGecko error rate ${(realErrRate * 100).toFixed(0)}%`);
  if (runPending.length) notes.push(`${runPending.length} verifications PENDING (retried next run)`);
  if (o.fixtures && notRecorded) notes.push(`${notRecorded} requests had no recorded fixture (not counted as errors)`);

  const bySev: RunStats["findingsBySeverity"] = { CRITICAL: 0, WARNING: 0, NOTICE: 0, none: 0 };
  for (const f of result.findings) bySev[f.severity ?? "none"]++;
  const stats: RunStats = {
    removalEventsSeen,
    removalTxs: groups.length - pendingRetried + alreadyKnown,
    alreadyKnown,
    pendingRetried,
    verified: verified.length,
    unverified: runUnverified.length,
    pending: runPending.length,
    addsSeen: adds.length,
    findings: result.findings.length,
    findingsBySeverity: bySev,
    alerts: alertIds.length,
    alertsNew: alertsWritten.length,
    narrated,
    outboxEnqueued,
  };
  const finishedAt = new Date();
  const status: RunFile["status"] = statusReasons.length ? "DEGRADED" : "OK";
  const runBody = {
    schema: "tripwire.run.v1" as const,
    slot: o.slot,
    scheduledAt: o.scheduledAt,
    startedAt: o.startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - o.startedAt.getTime(),
    trigger: o.trigger,
    status,
    statusReasons,
    policyVersion: policy.version,
    agentCommit: o.agentCommit ?? null,
    calls: {
      coingecko: { total: cgStats.total, byEndpoint: cgStats.byEndpoint, capped: cgStats.capped },
      rpc: { total: rpcStats.total, byMethod: rpcStats.byMethod },
    },
    pools: { universeSize: universe.pools.length, scanned, skipped, rollover },
    inputs,
    findings: result.findings,
    alerts: alertIds,
    unverified: runUnverified,
    pending: runPending,
    errors,
    latency,
    memoSig: null,
    anchor: { status: "pending" as const, memo: null, attempts: 0, lastError: null },
    attribution: ATTRIBUTION_TEXT,
    attempt,
    ...(rerunOf.length ? { rerunOf } : {}),
    decideStateNextSha256: hashCanonical(result.stateNext),
    aftermath: aftermathRefs,
    digestRef,
    stats,
    notes,
  };
  const run = sealRun(runBody, store.prevHashFor(o.slot));
  const { ref: runRef } = store.writeRun(run);

  const nextState: State = {
    ...state,
    universe,
    cursors: cursorsNext,
    cases: result.stateNext.cases,
    seen: result.stateNext.seen ?? {},
    outbox,
    pending: pendingNext,
    anchorPending: state.anchorPending,
    chainHead: store.readChainHead(),
  };
  store.saveState(nextState);
  log(`run ${o.slot}: ${status}${statusReasons.length ? ` (${statusReasons.join("; ")})` : ""}, hash ${run.hash.slice(0, 16)}…, ${runRef}`);
  return { run, runRef, alertsWritten, sampleAlert };
}

function contextFor(pool: Pool, event: LiquidityEvent): RemovalContext {
  const o = pool.origin;
  if (!o) return { poolOrigin: "unknown", poolCreator: null, removerIsPoolCreator: null };
  return { poolOrigin: o.kind, poolCreator: o.creator, removerIsPoolCreator: o.creator ? o.creator === event.from : null };
}

/**
 * A run that crashed before its run file was written still leaves a FAILED record in the chain (with empty
 * decide() inputs, so replay and verify-chain keep working). State (cursors, cases) is not advanced.
 */
export function writeFailedRun(o: { store: DataStore; slot: SlotId; scheduledAt: Iso; startedAt: Date; now: Iso; trigger: RunFile["trigger"]; policy: Policy; error: unknown; agentCommit?: string | null }): RunFile {
  const { store } = o;
  const state = store.loadState();
  const existing = store.readRun(o.slot);
  const attempt = existing ? (existing.attempt ?? 1) + 1 : 1;
  const rerunOf: RunAttemptRef[] = [];
  if (existing) {
    rerunOf.push(...(existing.rerunOf ?? []));
    const ref = store.archiveRunAttempt(existing);
    rerunOf.push({ attempt: existing.attempt ?? 1, ref, hash: existing.hash, startedAt: existing.startedAt, alerts: existing.alerts, memoSig: existing.memoSig });
  }
  const observations: Observations = { slot: o.slot, now: o.now, pools: [], removals: [], adds: [] };
  const prev: DecideState = { cases: state.cases, seen: state.seen ?? {} };
  const inputs = store.writeRunInputs(o.slot, observations, prev, attempt);
  const finishedAt = new Date();
  const run = sealRun(
    {
      schema: "tripwire.run.v1",
      slot: o.slot,
      scheduledAt: o.scheduledAt,
      startedAt: o.startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - o.startedAt.getTime(),
      trigger: o.trigger,
      status: "FAILED",
      statusReasons: [`run failed: ${errMsg(o.error)}`],
      policyVersion: o.policy.version,
      agentCommit: o.agentCommit ?? null,
      calls: { coingecko: { total: 0, byEndpoint: {}, capped: false }, rpc: { total: 0, byMethod: {} } },
      pools: { universeSize: state.universe?.pools.length ?? 0, scanned: 0, skipped: [], rollover: [] },
      inputs,
      findings: [],
      alerts: [],
      unverified: [],
      pending: [],
      errors: [{ stage: "run", message: errMsg(o.error) }],
      latency: [],
      memoSig: null,
      anchor: { status: "pending", memo: null, attempts: 0, lastError: null },
      attribution: ATTRIBUTION_TEXT,
      attempt,
      ...(rerunOf.length ? { rerunOf } : {}),
      decideStateNextSha256: hashCanonical(prev),
      aftermath: [],
      digestRef: null,
      notes: [],
    },
    store.prevHashFor(o.slot),
  );
  store.writeRun(run);
  return run;
}

/* ======================================================================
 * Phase 2: publish (feeds, outbox, anchor)
 * ==================================================================== */

export interface PublishOptions {
  store: DataStore;
  outbox: OutboxConfig;
  siteUrl: string | null;
  /** AGENT_KEYPAIR (never logged); null → anchoring "not-configured" with no RPC call. */
  agentKeypair: string | null;
  anchorRpc: AnchorRpc | null;
  /** Older pending anchors retried per run. Default 3. */
  maxAnchorRetries?: number;
  fetchImpl?: Parameters<typeof makeSenders>[1]["fetchImpl"];
  log?: (msg: string) => void;
}

export interface PublishResult {
  feedItems: number;
  outbox: { sent: string[]; failed: string[]; retrying: string[]; skipped: string[] };
  anchor: Array<{ slot: SlotId; status: string; sig: string | null; lastError: string | null }>;
}

export async function publish(p: PublishOptions): Promise<PublishResult> {
  const { store } = p;
  const log = p.log ?? (() => {});
  const state = store.loadState();

  // Feeds first: the "feed" channel counts as sent once its alert is in the regenerated feed.
  const feeds = writeFeeds(store, { siteUrl: p.siteUrl });
  const flushed = await flushOutbox(state.outbox, makeSenders(p.outbox, { feedCovered: feeds.covered, fetchImpl: p.fetchImpl }), {
    persist: (o) => store.writeOutbox(o),
  });
  log(`publish: feed ${feeds.included.size} items; outbox sent ${flushed.sent.length}, retrying ${flushed.retrying.length}, failed ${flushed.failed.length}`);

  // Anchor: the head run, then older pending slots (oldest first).
  const anchors: PublishResult["anchor"] = [];
  let pending = state.anchorPending;
  const head = store.readChainHead();
  const slots: SlotId[] = [];
  if (head) slots.push(head.slot);
  for (const s of [...pending].sort()) if (!slots.includes(s) && slots.length < 1 + (p.maxAnchorRetries ?? 3)) slots.push(s);
  const rpc: AnchorRpc = p.anchorRpc ?? {
    call: async () => {
      throw new Error("no RPC configured for anchoring");
    },
  };
  for (const slot of slots) {
    if (!store.readRun(slot)) {
      pending = pending.filter((s) => s !== slot);
      continue;
    }
    const { result } = await anchorStoredRun(store, slot, { secret: p.agentKeypair, rpc });
    pending = nextAnchorPending(pending, slot, result.status);
    anchors.push({ slot, status: result.status, sig: result.sig, lastError: result.lastError });
    log(`anchor ${slot}: ${result.status}${result.sig ? ` ${result.sig}` : ""}`);
  }
  store.writeJson("state/anchor-pending.json", pending);
  return {
    feedItems: feeds.included.size,
    outbox: { sent: flushed.sent, failed: flushed.failed, retrying: flushed.retrying, skipped: flushed.skipped },
    anchor: anchors,
  };
}

/** Re-exported for the CLI. */
export { resolveSiteUrl };
