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
import { enqueueAlert, enabledChannels, flushOutbox, makeSenders, outboxSummary, type OutboxConfig } from "./act/outbox";
import { resolveSiteUrl, writeFeeds } from "./act/feeds";
import { writeIndex } from "./act/index";
import { anchorStoredRun, nextAnchorPending, type AnchorRpc } from "./act/anchor";
import { buildUniverse, loadPinned, type PinnedEntry, type UniverseScope } from "./universe";
import type { CoinGeckoSource, EventScanResult, JsonApiList, TradeAttrs } from "./sources/coingecko";
import { fetchAndVerifyRemoval, fetchPoolOrigin, withLpSupply, type SolanaRpcSource } from "./sources/rpc";
import { removerActivityFromRpc, removerActivityFromTrades, type RemoverWindow } from "./sources/remover";
import { toStoredBody } from "./sources/stored";
import type { FixtureStore } from "./sources/fixtures";
import { runAftermath } from "./aftermath";
import { maybeWriteDigest } from "./digest";
import { gateDecision, gateNote, minGrowthRaw, readVaultBalances, scanPriority, uiToRaw, type AddGateInput } from "./add-gate";
import { QUIET_RESCAN_MAX_HOURS, baselineAfterScan, isTopUp, quietNote, removeGateDecision, topUpFits, type RemoveGateInput } from "./remove-gate";
import type {
  AddEvent,
  AddGateCheck,
  AddGateRecord,
  RemoveGateRecord,
  AlertFile,
  Case,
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
/** A pool whose last complete removal scan is older than this is scanned like a first sight (backfill). */
export const GAP_MS = 45 * 60_000;
/** Pages for a pool whose previous scan hit the page limit (or was rolled over). */
const HELD_MAX_PAGES = 10;
/** Solana RPC error rate above which the run is DEGRADED. */
const RPC_ERROR_RATE_DEGRADED = 0.3;
/** CoinGecko context calls per pool in the evidence pass (pool now, OHLCV, trades). */
const EVIDENCE_CALLS_PER_POOL = 3;
/** CoinGecko calls kept for aftermath records (pools/multi plus one OHLCV per record, 12 records per run). */
const AFTERMATH_CALLS = 13;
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
  // ticker.yml drives the 15-minute schedule by dispatching agent.yml with source=ticker.
  if (process.env.GITHUB_EVENT_NAME === "workflow_dispatch") return process.env.TRIPWIRE_TRIGGER === "ticker" ? "schedule" : "dispatch";
  return "local";
}

/**
 * The add gate's fallback baseline: the quote vault account and its balance right after the newest removal of
 * these cases, read from that removal's stored evidence pack (exact chain values from the removal tx).
 */
export function newestRemovalVault(store: DataStore, cases: Case[], decimals: number, side: "quote" | "base" = "quote"): { account: Base58; postRaw: string | null; at: Iso } | null {
  const removals = cases.flatMap((c) => c.removals).sort((a, b) => b.at.localeCompare(a.at) || a.txSig.localeCompare(b.txSig));
  let account: Base58 | null = null;
  for (const [i, r] of removals.entries()) {
    const pack = store.readJson<EvidencePack>(`evidence/${r.txSig}/pack.json`);
    const acc = pack?.rows.find((x) => x.key === `${side}Vault.account`)?.value;
    if (typeof acc !== "string") continue;
    account ??= acc;
    if (acc !== account) continue;
    const post = pack?.rows.find((x) => x.key === `${side}Vault.post`)?.value;
    // Only the newest removal's post balance is a baseline; an older one would miss adds made in between.
    return { account, postRaw: i === 0 && typeof post === "number" ? uiToRaw(post, decimals) : null, at: r.at };
  }
  return null;
}

function isActiveCase(state: string): boolean {
  return state === "open" || state === "escalated" || state === "refilled";
}

interface Group {
  pool: Pool;
  /** All events of this tx in this pool (sameTxEvents); the first is the observation's event. */
  events: RemovalEvent[];
  eventBody: StoredBody;
  /** Other liquidity_events pages holding events of this tx (rare: a tx straddling a page boundary). */
  extraEventBodies: StoredBody[];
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
  let incompleteScans = 0;
  let incompleteAddScans = 0;
  const prevUniverse = new Set(state.universe ? state.universe.pools.map((p) => p.address) : Object.keys(state.cursors));
  const backfillSince =new Date(nowMs - policy.scope.backfillHours * HOUR).toISOString();

  // Quiet gate (agent/remove-gate.ts): kept-on-watch pools (open case only) whose vaults are unchanged since
  // their last complete scan get no CoinGecko call. One free Solana read covers every such pool.
  const keptOnly = universe.pools.filter((p) => p.inclusion.length > 0 && p.inclusion.every((i) => i.kind === "open-case"));
  const removeGateInputs: RemoveGateInput[] = keptOnly.map((p) => {
    const cursor = state.cursors[p.address];
    const poolCases = Object.values(state.cases).filter((c) => c.pool === p.address);
    const quoteVault = cursor?.removeGate?.quote.account ?? newestRemovalVault(store, poolCases, 9, "quote")?.account ?? null;
    const baseVault = cursor?.removeGate?.base?.account ?? newestRemovalVault(store, poolCases, 9, "base")?.account ?? null;
    return {
      pool: p.address,
      quoteVault,
      baseVault,
      baseline: cursor?.removeGate ?? null,
      quoteNowRaw: null,
      baseNowRaw: null,
      owed: rolloverPrev.has(p.address) || !!cursor?.incompleteSince,
      lastScannedAt: cursor?.lastScannedAt ?? null,
    };
  });
  const quietRead = await readVaultBalances(rpc, removeGateInputs.flatMap((g) => [g.quoteVault, g.baseVault]).filter((a): a is Base58 => !!a));
  if (quietRead.errors.length && !(o.fixtures && quietRead.errors.every(isNotRecorded))) {
    notes.push(`quiet gate: vault read failed (${noUrl(quietRead.errors[0])}); affected pools scanned as before`);
  }
  for (const g of removeGateInputs) {
    g.quoteNowRaw = g.quoteVault ? (quietRead.balances.get(g.quoteVault)?.amountRaw ?? null) : null;
    g.baseNowRaw = g.baseVault ? (quietRead.balances.get(g.baseVault)?.amountRaw ?? null) : null;
  }
  const removeGateByPool = new Map(removeGateInputs.map((g) => [g.pool, { input: g, ...removeGateDecision(g, now) }]));
  const quiet: Base58[] = [];
  let topUpsDeferred = 0;
  const topUpLastScannedAt = new Map<Base58, Iso>();
  for (const [pool, g] of removeGateByPool) if (isTopUp(g.reasons) && g.input.lastScannedAt) topUpLastScannedAt.set(pool, g.input.lastScannedAt);
  const order = removeScanOrder(universe.pools, { rolledOver: rolloverPrev, activeCase: activeCasePools, topUpLastScannedAt });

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
    const gate = removeGateByPool.get(pool.address);
    if (gate && isTopUp(gate.reasons) && (breaker || !topUpFits(cg.remaining, reserve))) {
      // A due freshness rescan the budget does not reach: the vaults equal a confirmed baseline, so the pool is
      // quiet this run exactly like an unchanged one, and the top-up waits (at most until QUIET_RESCAN_MAX_HOURS).
      removeGateByPool.set(pool.address, { ...gate, decision: "skip", reasons: ["due", "deferred"] });
      topUpsDeferred++;
      quiet.push(pool.address);
      if (cursorsNext[pool.address]) cursorsNext[pool.address] = { ...cursorsNext[pool.address], lastQuietAt: now };
      continue;
    }
    if (gate?.decision === "skip") {
      // Unchanged since the last complete scan: nothing happened in the pool, so it counts as watched up to now.
      quiet.push(pool.address);
      if (cursorsNext[pool.address]) cursorsNext[pool.address] = { ...cursorsNext[pool.address], lastQuietAt: now };
      continue;
    }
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
      const plan = removeScanPlan(cursor, { inPrevUniverse: prevUniverse.has(pool.address), rolledOver: rolloverPrev.has(pool.address), nowMs, backfillSince, backfillHours: policy.scope.backfillHours });
      const firstSight = plan.firstSight;
      const scan: EventScanResult = await cg.scanLiquidityEvents(pool.address, {
        kind: "remove",
        minVolumeUsd: policy.scope.minEventVolumeUsd,
        stopAtTxSig: plan.stopAtTxSig,
        stopBeforeIso: plan.stopBeforeIso,
        backfillSinceIso: plan.backfillSinceIso,
        ...(plan.maxPages ? { maxPages: plan.maxPages } : {}),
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
      if (!scan.complete) {
        errors.push({ stage: "observe", pool: pool.address, message: `scan stopped at the page limit (${scan.stopReason}); older events not read, cursor held` });
        incompleteScans++;
        rollover.push(pool.address);
      }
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
        // A tx's events can straddle a page boundary: each other page is stored too, so every event's pointer
        // resolves in the body its bodyRef names.
        const extraEventBodies: StoredBody[] = [];
        const refBySha = new Map<string, string>([[page.provenance.bodySha256, ref]]);
        for (const e of evs) {
          const sha = e.provenance.bodySha256;
          if (refBySha.has(sha)) continue;
          const other = scan.pages.find((p) => p.provenance.bodySha256 === sha);
          if (!other) continue;
          const r = `evidence/${sig}/events-remove-${extraEventBodies.length + 2}.json`;
          refBySha.set(sha, r);
          extraEventBodies.push(bodyOf(other, r, null));
        }
        const events = evs.map((e) => ({ ...e, bodyRef: refBySha.get(e.provenance.bodySha256) ?? ref }));
        groups.push({ pool, events, eventBody: bodyOf(page, ref, null), extraEventBodies, backfilled: firstSight, fromPending: null });
      }

      // Cursor: newest event seen, only after a COMPLETE OK scan (saved with state at the end of the run). An
      // incomplete scan (page limit) holds the old cursor so the unread older events are read next run.
      const nextCursor = cursorAfterRemoveScan(cursor, scan, now);
      if (nextCursor) {
        // A complete scan of a gated pool: its pre-scan readings start, keep or confirm the quiet gate's baseline.
        const base = scan.complete && gate ? baselineAfterScan(gate.input, now) : null;
        cursorsNext[pool.address] = base ? { ...nextCursor, removeGate: base } : nextCursor;
      }

      poolObs.push({ pool: pool.address, status: "scanned", skipReason: null, removalsSeen: scan.events.length, addsSeen: 0 });
      if (breakerTripped()) breaker = true;
    } catch (e) {
      // Failure isolation: one pool's crash never ends the run.
      skip(`error: ${errMsg(e)}`, false);
      errors.push({ stage: "observe", pool: pool.address, message: errMsg(e) });
    }
  }
  // Adds (R5) for pools with an active case: a second, lower-priority pass after every removal scan, within the
  // budget left above the evidence reserve. A free Solana pre-check (agent/add-gate.ts) reads every candidate's
  // quote vault in one call and only pools whose vault grew (or that cannot be gated) get the CoinGecko call.
  // Pools not reached this run are checked first next run (refills only ever lower a severity, so they never
  // delay an alert).
  const addCasesByPool = new Map<Base58, Case[]>();
  for (const c of Object.values(state.cases)) {
    // Quiet pools stay in the add pass: the add gate is a free read against its own baseline, so an add check
    // deferred in an earlier run is still made.
    if (!isActiveCase(c.state) || !(poolObs.some((p) => p.pool === c.pool && p.status === "scanned") || quiet.includes(c.pool))) continue;
    addCasesByPool.set(c.pool, [...(addCasesByPool.get(c.pool) ?? []), c]);
  }
  const gateInputs: AddGateInput[] = [];
  for (const [poolAddr, cs] of addCasesByPool) {
    const cursor = cursorsNext[poolAddr];
    const quoteSymbol = universe.pools.find((p) => p.address === poolAddr)?.quoteSymbol ?? "SOL";
    // Every case of the pool (closed ones too): any later removal lowers the vault the baseline is read from.
    const fromRemoval = newestRemovalVault(store, Object.values(state.cases).filter((c) => c.pool === poolAddr), quoteSymbol === "USDC" ? 6 : 9);
    const quoteVault = cursor?.addGate?.account ?? fromRemoval?.account ?? null;
    const baseline =
      cursor?.addGate && cursor.addGate.account === quoteVault
        ? { amountRaw: cursor.addGate.amountRaw, at: cursor.addGate.at, from: "gate" as const }
        : fromRemoval && fromRemoval.account === quoteVault && fromRemoval.postRaw !== null
          ? { amountRaw: fromRemoval.postRaw, at: fromRemoval.at, from: "removal" as const }
          : null;
    // Before the gate existed, lastAddCheckedAt always meant a real scan.
    const lastScanAt = cursor?.lastAddScannedAt ?? (cursor?.addGate ? null : cursor?.lastAddCheckedAt) ?? cs.map((c) => c.openedAt).sort()[0] ?? null;
    // The quote side removed in the current episodes of these cases (R5's denominator), in raw units.
    const episodeRemoved = cs.reduce((sum, c) => sum + c.removals.filter((r) => !c.episodeStartAt || r.at >= c.episodeStartAt).reduce((t, r) => t + r.quoteRemoved, 0), 0);
    gateInputs.push({
      pool: poolAddr,
      caseIds: cs.map((c) => c.id).sort(),
      quoteVault,
      baseline,
      nowRaw: null,
      minGrowthRaw: minGrowthRaw(uiToRaw(episodeRemoved, quoteSymbol === "USDC" ? 6 : 9)),
      removalSeenThisRun: (poolObs.find((p) => p.pool === poolAddr)?.removalsSeen ?? 0) > 0,
      lastScanAt,
    });
  }
  const vaultRead = await readVaultBalances(rpc, gateInputs.map((g) => g.quoteVault).filter((a): a is Base58 => !!a));
  if (vaultRead.errors.length && !(o.fixtures && vaultRead.errors.every(isNotRecorded))) {
    notes.push(`adds: quote vault pre-check failed (${noUrl(vaultRead.errors[0])}); affected pools scanned as before`);
  }
  for (const g of gateInputs) g.nowRaw = g.quoteVault ? (vaultRead.balances.get(g.quoteVault)?.amountRaw ?? null) : null;
  const gateChecks: AddGateCheck[] = gateInputs.map((g) => {
    const d = gateDecision(g, now);
    return {
      pool: g.pool,
      caseIds: g.caseIds,
      quoteVault: g.quoteVault,
      baselineRaw: g.baseline?.amountRaw ?? null,
      baselineFrom: g.baseline?.from ?? null,
      baselineAt: g.baseline?.at ?? null,
      nowRaw: g.nowRaw,
      minGrowthRaw: g.minGrowthRaw,
      decision: d.decision,
      reasons: d.reasons,
      outcome: d.decision === "skip" ? "skipped" : "deferred",
    };
  });
  // Gate skips: the vault did not grow, so adds are known up to now without a CoinGecko call.
  for (const ch of gateChecks) {
    if (ch.decision !== "skip" || !cursorsNext[ch.pool] || !ch.quoteVault || ch.nowRaw === null) continue;
    // Did not grow: the reading is the new baseline. Grew by dust only: the old baseline is kept, so small
    // growth adds up across runs until it needs a scan.
    const keep = ch.reasons.includes("small-growth") && ch.baselineRaw !== null && ch.baselineFrom === "gate" ? cursorsNext[ch.pool].addGate : undefined;
    const baselineNext = keep ?? (ch.reasons.includes("small-growth") ? { account: ch.quoteVault, amountRaw: ch.baselineRaw!, at: ch.baselineAt ?? now } : { account: ch.quoteVault, amountRaw: ch.nowRaw, at: now });
    cursorsNext[ch.pool] = { ...cursorsNext[ch.pool], lastAddCheckedAt: now, addGate: baselineNext };
  }
  const lastChecked = (pool: Base58) => cursorsNext[pool]?.lastAddCheckedAt ?? "";
  const toScan = gateChecks
    .filter((ch) => ch.decision === "scan")
    .sort((a, b) => scanPriority(a.reasons) - scanPriority(b.reasons) || lastChecked(a.pool).localeCompare(lastChecked(b.pool)) || a.pool.localeCompare(b.pool));
  let addDeferred = 0;
  let addScans = 0;
  // Adds may use the part of the evidence reserve this run will not need: about 3 context calls per pool with a
  // new or pending removal, plus the aftermath records' share. The per-run cap itself never changes.
  const evidencePools = new Set([...groups.map((g) => g.pool.address), ...state.pending.map((p) => p.pool)]);
  const addReserve = Math.min(reserve, EVIDENCE_CALLS_PER_POOL * evidencePools.size + AFTERMATH_CALLS);
  for (const ch of toScan) {
    const c = addCasesByPool.get(ch.pool)!.slice().sort((x, y) => (x.episodeStartAt ?? x.openedAt).localeCompare(y.episodeStartAt ?? y.openedAt))[0];
    if (breaker || cg.remaining <= addReserve) {
      addDeferred++;
      continue;
    }
    ch.outcome = "scan-failed";
    addScans++;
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
        if (addScan.status === "SKIPPED") ch.outcome = "deferred";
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
      // The add cursor moves only after a complete scan. An incomplete one (page limit) holds it and keeps the
      // pool first in line next run; adds read now are counted once (decide() dedupes refills by tx).
      const newestAdd = addScan.events[0];
      if (addScan.complete && cursorsNext[c.pool]) {
        const { addGate: _old, ...rest } = cursorsNext[c.pool];
        void _old;
        cursorsNext[c.pool] = {
          ...rest,
          ...(newestAdd ? { lastAddTxSig: newestAdd.txSig, lastAddAt: newestAdd.blockTimestamp } : {}),
          lastAddCheckedAt: now,
          lastAddScannedAt: now,
          // The balance read before this scan is the next baseline (an add landing in between is read now
          // and raises the vault above it, so the next run scans again and the cursor dedupes it).
          ...(ch.quoteVault && ch.nowRaw !== null ? { addGate: { account: ch.quoteVault, amountRaw: ch.nowRaw, at: now } } : {}),
        };
        ch.outcome = "scanned";
      } else if (!addScan.complete) {
        incompleteAddScans++;
        ch.outcome = "scanned";
        errors.push({ stage: "observe-adds", pool: c.pool, message: `add scan stopped at the page limit (${addScan.stopReason}); add cursor held` });
      } else ch.outcome = "scanned";
      const po = poolObs.find((p) => p.pool === c.pool);
      if (po) po.addsSeen = n;
      if (breakerTripped()) breaker = true;
    } catch (e) {
      errors.push({ stage: "observe-adds", pool: c.pool, message: errMsg(e) });
    }
  }
  const addGate: AddGateRecord = { reads: vaultRead.reads, readSlot: vaultRead.slot, checks: gateChecks };
  const removeGate: RemoveGateRecord = {
    reads: quietRead.reads,
    readSlot: quietRead.slot,
    checks: [...removeGateByPool.values()].map(({ input: g, decision, reasons }) => ({
      pool: g.pool,
      quoteVault: g.quoteVault,
      baseVault: g.baseVault,
      baselineQuoteRaw: g.baseline?.quote.amountRaw ?? null,
      baselineBaseRaw: g.baseline?.base?.amountRaw ?? null,
      baselineAt: g.baseline?.at ?? null,
      quoteNowRaw: g.quoteNowRaw,
      baseNowRaw: g.baseNowRaw,
      lastScannedAt: g.lastScannedAt,
      decision,
      reasons,
    })),
  };
  const qn = quietNote(removeGate.checks, quietRead.reads.length + quietRead.errors.length);
  if (qn) notes.push(qn);
  if (topUpsDeferred) notes.push(`quiet gate: ${topUpsDeferred} due rescan${topUpsDeferred === 1 ? "" : "s"} of unchanged pools left for a later run (spare budget only; always made by ${QUIET_RESCAN_MAX_HOURS}h)`);
  const gn = gateNote(gateChecks, vaultRead.reads.length + vaultRead.errors.length);
  if (gn) notes.push(gn);
  if (breaker) statusReasons.push(`circuit breaker: CoinGecko error rate above ${policy.budget.circuitBreakerErrorRate * 100}%`);
  const realSkips = skipped.filter((s) => s.reason !== "not recorded (fixtures mode)");
  if (realSkips.length) {
    const byReason = new Map<string, number>();
    for (const s of realSkips) byReason.set(s.reason, (byReason.get(s.reason) ?? 0) + 1);
    statusReasons.push(`${realSkips.length} pools skipped: ${[...byReason].map(([r, n]) => `${n} ${r}`).join(", ")}`);
  }
  if (incompleteScans) statusReasons.push(`${incompleteScans} pools scanned incompletely (page limit): cursor held, older removals read next run`);
  if (incompleteAddScans) statusReasons.push(`${incompleteAddScans} add scans incomplete (page limit): add cursor held`);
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
    // Multi-event txs keep their whole group (and the other pages' bodies) across retries.
    const evs = p.sameTxEvents && p.sameTxEvents.length > 1 ? p.sameTxEvents : [{ ...p.event, bodyRef: ref }];
    const extraEventBodies = [...new Set(evs.map((e) => e.bodyRef).filter((r): r is string => !!r && r !== ref))]
      .map((r) => store.readJson<StoredBody>(r))
      .filter((b): b is StoredBody => !!b);
    groups.push({ pool, events: evs, eventBody, extraEventBodies, backfilled: p.backfilled ?? false, fromPending: p });
  }

  /* ---------------- 3. VERIFY ---------------- */
  const verified: Verified[] = [];
  const unverifiedObs: RemovalObservation[] = [];
  const pendingObs: RemovalObservation[] = [];
  const runPending: RunFile["pending"] = [];
  const runUnverified: RunFile["unverified"] = [];
  let pendingRpcErrors = 0;
  let droppedPending = 0;
  const pendingItem = (g: Group, event: RemovalEvent, attempts: number, lastError: string): PendingVerification => ({
    txSig: event.txSig,
    pool: g.pool.address,
    eventId: event.id,
    firstSeenAt: g.fromPending?.firstSeenAt ?? now,
    attempts,
    lastError,
    event,
    backfilled: g.backfilled,
    poolMeta: { address: g.pool.address, dex: g.pool.dex, name: g.pool.name, baseMint: g.pool.baseMint, quoteMint: g.pool.quoteMint, quoteSymbol: g.pool.quoteSymbol, poolCreatedAt: g.pool.poolCreatedAt },
    ...(g.events.length > 1 ? { sameTxEvents: g.events } : {}),
  });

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
        for (const b of g.extraEventBodies) store.writeJson(b.ref, b);
        if (txBody) store.writeJson(txRef, txBody);
      }
      const context = contextFor(g.pool, event);
      if (verification.status === "PENDING") {
        const attempts = (g.fromPending?.attempts ?? 0) + 1;
        const reason = verification.rpcError ?? verification.reasons.join("; ") ?? "pending";
        runPending.push({ txSig: sig, pool: g.pool.address, reason: noUrl(reason) });
        pendingObs.push({ event, verification, removerActivity: null, backfilled: g.backfilled, evidence: null, context });
        if (verification.rpcError && !(o.fixtures && isNotRecorded(verification.rpcError))) pendingRpcErrors++;
        if (attempts < policy.verification.maxPendingRuns) {
          pendingNext.push({
            ...pendingItem(g, event, attempts, noUrl(reason)),
          });
        } else {
          droppedPending++;
          errors.push({ stage: "verify", pool: g.pool.address, message: `${sig.slice(0, 8)} still PENDING after ${attempts} runs; no longer retried` });
        }
        continue;
      }
      if (verification.status === "UNVERIFIED") {
        runUnverified.push({ txSig: sig, pool: g.pool.address, reasons: verification.reasons });
        unverifiedObs.push({ event, verification, removerActivity: null, backfilled: g.backfilled, evidence: null, context });
        continue;
      }
      verified.push({ group: g, event, verification, txBody, bodies: txBody ? [g.eventBody, ...g.extraEventBodies, txBody] : [g.eventBody, ...g.extraEventBodies], pack: null, removerActivity: null, context });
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
        sameTxEvents: group.events.length > 1 ? group.events.map((e) => ({ event: e, body: [group.eventBody, ...group.extraEventBodies].find((b) => b.ref === e.bodyRef) ?? null })) : undefined,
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
      x.bodies = [group.eventBody, ...group.extraEventBodies, x.txBody!, poolNow, quoteVaultNow, baseVaultNow, lpSupplyNow, ohlcv].filter((b): b is StoredBody => !!b);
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

  // A VERIFIED removal whose evidence pass crashed is not decided on partial data: it is retried next run, up
  // to policy.verification.maxPendingRuns runs like any PENDING item, then dropped with an error.
  let droppedEvidence = 0;
  for (const x of verified) {
    if (x.pack) continue;
    const g = x.group;
    const attempts = (g.fromPending?.attempts ?? 0) + 1;
    runPending.push({ txSig: x.event.txSig, pool: g.pool.address, reason: "evidence pass failed" });
    if (attempts < policy.verification.maxPendingRuns) pendingNext.push(pendingItem(g, x.event, attempts, "evidence pass failed"));
    else {
      droppedEvidence++;
      errors.push({ stage: "evidence", pool: g.pool.address, message: `${x.event.txSig.slice(0, 8)}: evidence pass failed in ${attempts} runs; no longer retried` });
    }
  }
  if (droppedEvidence) statusReasons.push(`${droppedEvidence} verified removals dropped after ${policy.verification.maxPendingRuns} failed evidence passes`);
  if (droppedPending) statusReasons.push(`${droppedPending} removals dropped still PENDING after ${policy.verification.maxPendingRuns} runs (Solana RPC)`);

  if (evidenceBudgetSkips) notes.push(`evidence: ${evidenceBudgetSkips} CoinGecko context calls not made (per-run budget); those rows are absent, the decision inputs are chain values`);

  /* ---------------- 5. DECIDE ---------------- */
  const removals: RemovalObservation[] = [
    ...verified.filter((x) => x.pack).map((x) => ({ event: x.event, verification: x.verification, removerActivity: x.removerActivity, backfilled: x.group.backfilled, evidence: x.pack, context: x.context })),
    ...unverifiedObs,
    ...pendingObs,
  ];
  const observations: Observations = { slot: o.slot, now, pools: poolObs, removals, adds, ...(gateChecks.length ? { addGate } : {}), ...(removeGate.checks.length ? { removeGate } : {}) };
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
      const frozen = store.hasAlert(f.txSig);
      if (c) {
        // The case as it stands after this run, frozen beside the pack: the case rows' receipt (state/cases.json
        // keeps changing, this file does not once the alert exists).
        const caseRef = `evidence/${f.txSig}/case.json`;
        const caseSha = hashCanonical(c);
        if (!frozen) store.writeJson(caseRef, { schema: "tripwire.case-snapshot.v1", caseId: c.id, slot: o.slot, takenAt: now, caseSha256: caseSha, case: c });
        pack = withCaseRows(pack, c, {
          now,
          windowHours: policy.rules.R3.windowHours,
          snapshot: { ref: caseRef, sha256: caseSha, pointerBase: "/case" },
          quoteUnit: x.group.pool.quoteSymbol === "USDC" ? "USDC" : "SOL",
        });
      }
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
        // The model rewrites only the narratable lines; labels, R4 n/a, backfill, disputed and the disclaimer are
        // appended verbatim by code (render/templates.ts `kept`).
        const n = await narrate(pack, texts.body, { apiKey: o.narrator.apiKey, baseUrl: o.narrator.baseUrl, model: o.narrator.model, purpose: "alert", parts: texts.bodyParts });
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

  /* ---------------- Run status (final: nothing after this point calls CoinGecko or Solana) ---------------- */
  const cgStats = cg.stats();
  const rpcStats = rpc.stats();
  if (cgStats.capped) statusReasons.push(`CoinGecko call cap of ${cgStats.maxCalls} reached (${cgStats.skippedByCap} calls skipped)`);
  const realErrRate = cgStats.total - notRecorded > 0 ? (cgStats.errors - notRecorded) / (cgStats.total - notRecorded) : 0;
  if (!breaker && realErrRate > policy.budget.circuitBreakerErrorRate) statusReasons.push(`CoinGecko error rate ${(realErrRate * 100).toFixed(0)}%`);
  // Solana RPC health: a dead RPC turns every removal PENDING; that must show in the status, not only in notes.
  const rpcErrRate = rpcStats.total > 0 ? rpcStats.errors / rpcStats.total : 0;
  if (!o.fixtures && rpcStats.total >= 5 && rpcErrRate > RPC_ERROR_RATE_DEGRADED) statusReasons.push(`Solana RPC error rate ${(rpcErrRate * 100).toFixed(0)}% (${rpcStats.errors} of ${rpcStats.total} calls)`);
  if (pendingRpcErrors) statusReasons.push(`${pendingRpcErrors} verifications PENDING on a Solana RPC error`);
  if (universe.pools.length > 0 && scanned === 0) statusReasons.push("no pool was scanned");
  const status: RunFile["status"] = statusReasons.length ? "DEGRADED" : "OK";

  /* ---------------- 8. Daily digest (once per UTC day) ---------------- */
  let digestRef: string | null = null;
  try {
    const d = await maybeWriteDigest({
      store,
      now,
      slot: o.slot,
      narrator: o.narrator.apiKey ? { apiKey: o.narrator.apiKey, baseUrl: o.narrator.baseUrl, model: o.narrator.digestModel ?? o.narrator.model } : null,
      // This run's file is written after the digest: count it from here.
      currentRun: { slot: o.slot, status, startedAt: o.startedAt.toISOString() },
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
    addGateChecked: gateChecks.length,
    addGateSkipped: gateChecks.filter((ch) => ch.outcome === "skipped").length,
    addScans,
    addScansDeferred: addDeferred,
    findings: result.findings.length,
    findingsBySeverity: bySev,
    alerts: alertIds.length,
    alertsNew: alertsWritten.length,
    narrated,
    outboxEnqueued,
  };
  const finishedAt = new Date();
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
    pools: { universeSize: universe.pools.length, scanned, skipped, rollover, ...(quiet.length ? { quiet } : {}) },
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

export interface RemoveScanPlan {
  /** No cursor, or a gap (see below): backfill window applies, findings are labelled "backfilled". */
  firstSight: boolean;
  /** The pool has a cursor but was not watched since: out of the previous universe, or not scanned for GAP_MS. */
  gap: boolean;
  stopAtTxSig: Base58 | null;
  stopBeforeIso: Iso | null;
  backfillSinceIso: Iso | null;
  /** More pages for a pool whose previous scan was incomplete or rolled over; undefined = scanner default. */
  maxPages?: number;
}

/**
 * How to scan a pool's removals. A pool seen before but not watched since (it left the universe, or its last
 * complete scan is older than GAP_MS) is scanned like a first sight: bounded to the backfill window and its
 * findings labelled "backfilled", so gap events are never posted as live alerts.
 */
/**
 * The order of the removal-scan pass: owed pools (rolled over by the previous run), then pools with an active
 * case, then the other pools (the busiest), then top-ups (quiet pools due a freshness rescan, agent/remove-gate.ts)
 * oldest scan first. A top-up never takes budget from a pool where something may have happened. Stable within a rank.
 */
export function removeScanOrder<P extends { address: Base58 }>(
  pools: readonly P[],
  o: { rolledOver: ReadonlySet<Base58>; activeCase: ReadonlySet<Base58>; topUpLastScannedAt: ReadonlyMap<Base58, Iso> },
): P[] {
  const rank = (p: P) => (o.rolledOver.has(p.address) ? 0 : o.topUpLastScannedAt.has(p.address) ? 3 : o.activeCase.has(p.address) ? 1 : 2);
  return [...pools].sort((a, b) => {
    const d = rank(a) - rank(b);
    if (d || rank(a) !== 3) return d;
    const ta = o.topUpLastScannedAt.get(a.address)!;
    const tb = o.topUpLastScannedAt.get(b.address)!;
    return ta < tb ? -1 : ta > tb ? 1 : 0;
  });
}

export function removeScanPlan(
  cursor: PoolCursor | undefined,
  o: { inPrevUniverse: boolean; rolledOver: boolean; nowMs: number; backfillSince: Iso; backfillHours: number },
): RemoveScanPlan {
  // A quiet-gate check (vaults unchanged since the last complete scan) also counts as watched.
  const lastWatched = [cursor?.lastScannedAt, cursor?.lastQuietAt].filter((t): t is Iso => !!t).sort().pop();
  const gap = !!cursor && (!o.inPrevUniverse || (!!lastWatched && o.nowMs - Date.parse(lastWatched) > GAP_MS));
  const firstSight = !cursor || gap;
  const held = !!cursor?.incompleteSince || o.rolledOver;
  return {
    firstSight,
    gap,
    stopAtTxSig: cursor?.lastRemoveTxSig ?? null,
    stopBeforeIso: cursor ? (cursor.lastRemoveAt ?? new Date(Date.parse(cursor.firstScannedAt) - o.backfillHours * HOUR).toISOString()) : null,
    backfillSinceIso: firstSight ? o.backfillSince : null,
    ...(held ? { maxPages: HELD_MAX_PAGES } : {}),
  };
}

/**
 * The pool cursor after an OK removal scan. It advances to the newest event only when the scan was complete;
 * an incomplete scan (page limit) holds the old cursor (marked `incompleteSince`) so the unread older events
 * are read next run (the events read now are then skipped as already known). A first sight whose scan was
 * incomplete gets no cursor, so it stays a first sight. Returns undefined when there is nothing to store.
 */
export function cursorAfterRemoveScan(cursor: PoolCursor | undefined, scan: Pick<EventScanResult, "complete" | "events">, now: Iso): PoolCursor | undefined {
  if (!scan.complete) return cursor ? { ...cursor, incompleteSince: cursor.incompleteSince ?? now } : undefined;
  const newest = scan.events[0];
  return {
    lastRemoveTxSig: newest?.txSig ?? cursor?.lastRemoveTxSig ?? null,
    lastRemoveAt: newest?.blockTimestamp ?? cursor?.lastRemoveAt ?? null,
    lastAddTxSig: cursor?.lastAddTxSig ?? null,
    lastAddAt: cursor?.lastAddAt ?? null,
    firstScannedAt: cursor?.firstScannedAt ?? now,
    ...(cursor?.lastAddCheckedAt ? { lastAddCheckedAt: cursor.lastAddCheckedAt } : {}),
    // The add gate's state survives a removal scan (its baseline is a reading, not a removal fact).
    ...(cursor?.lastAddScannedAt ? { lastAddScannedAt: cursor.lastAddScannedAt } : {}),
    ...(cursor?.addGate ? { addGate: cursor.addGate } : {}),
    lastScannedAt: now,
  };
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
      // What replay computes: decide() on the empty observations still closes idle cases and prunes old seen
      // entries, so the logged hash is of its stateNext, not of prev.
      decideStateNextSha256: hashCanonical(decide(prev, observations, o.policy).stateNext),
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
  log(`publish: feed ${feeds.included.size} items; ${outboxSummary(flushed, p.outbox)}`);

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
  // Listing index for the site (raw.githubusercontent has no directory listing). Last, so it carries the
  // anchor results above. Rebuilt in full from disk, so a missed publish heals on the next one.
  const index = writeIndex(store);
  log(`publish: index ${index.runs} runs, ${index.alerts} alerts`);
  return {
    feedItems: feeds.included.size,
    outbox: { sent: flushed.sent, failed: flushed.failed, retrying: flushed.retrying, skipped: flushed.skipped },
    anchor: anchors,
  };
}

/** Re-exported for the CLI. */
export { resolveSiteUrl };
