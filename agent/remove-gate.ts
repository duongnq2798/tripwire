/**
 * The quiet gate (removal scans): a free Solana read that decides which kept-on-watch pools need a CoinGecko
 * removal scan this run.
 *
 * Why: a pool with an open case stays watched for 72h after its last activity, even after it leaves the
 * megafilter. Most of those pools have already been emptied, yet each one cost a `liquidity_events?kind=remove`
 * call every run; with 77 of them next to the 99 busiest pools, the 150-call budget ran out every run and about
 * 50 pools were pushed to the next run (DEGRADED). A removal takes tokens out of the pool's vaults, so when both
 * vaults hold EXACTLY the raw amounts of a confirmed baseline, no removal has happened since that baseline was
 * read. Such a pool is "quiet" and gets no CoinGecko call this run.
 *
 * CoinGecko indexing lag: a removal that lands just before a reading can be missing from the scan made right
 * after it. So a reading becomes a usable baseline only once a LATER complete scan, at least INDEX_LAG_MINUTES
 * after the reading, found the vaults still at the same amounts (by then CoinGecko has had time to list any
 * removal that happened before the reading, and that scan read it). Until then the pool is scanned.
 *
 * Scope: only pools watched for an open case alone (not in this run's megafilter list and not pinned). The busy
 * pools are scanned every run as before.
 *
 * What it does not change: the gate never creates or drops an event, and policy semantics are untouched. A pool
 * that is scanned again reads back to its cursor, so a skip can only delay a removal, never lose it. The delay is
 * bounded: any change in either vault scans at once, a pool whose last real scan is QUIET_RESCAN_HOURS old is
 * rescanned when spare budget allows, and one QUIET_RESCAN_MAX_HOURS old is scanned anyway. The inputs and decisions are stored with the run's observations
 * (Observations.removeGate).
 *
 * Pure apart from the vault read (agent/add-gate.ts readVaultBalances: one RPC call per 100 vaults).
 */
import type { Base58, Iso, RemoveGateCheck, RemoveGateReason } from "./types";

/**
 * Freshness rescans of quiet pools, in two tiers (3-4 Dec: with ~10 new cases an hour each kept for 72h, a fixed
 * 6h rescan came in waves that pushed the busiest pools past the budget, run 2026-12-03T22:22):
 * - QUIET_RESCAN_HOURS: the pool is "due". It is a top-up: scanned last, oldest first, and only while spare
 *   budget remains. Not reached, it stays quiet this run (its vaults are unchanged, so nothing happened).
 * - QUIET_RESCAN_MAX_HOURS: the pool is "stale" and scanned like any other pool that needs a scan.
 * 24h, not 12h: at the expected ~700 kept pools, spare budget covers ~5 top-ups a run, and a 12h ceiling would
 * still force ~10 rescans a run next to the 99 busiest (115 of 120 calls). A rescan only guards against vaults that
 * returned to the exact same raw amounts after a removal; any other removal changes a vault and is scanned at once.
 */
export const QUIET_RESCAN_HOURS = 6;
export const QUIET_RESCAN_MAX_HOURS = 24;
/** Calls a top-up leaves free above the evidence reserve, for the add pass that follows the removal scans. */
export const TOPUP_HEADROOM = 10;
/** A baseline is confirmed by a complete scan made at least this long after the reading (CoinGecko indexing lag). */
export const INDEX_LAG_MINUTES = 10;

export interface VaultBaseline {
  account: Base58;
  amountRaw: string;
}

/** Vault readings taken just before the last complete removal scan (the quiet gate's baseline). */
export interface RemoveGateBaseline {
  quote: VaultBaseline;
  base: VaultBaseline | null;
  /** When the readings were taken. */
  at: Iso;
  /** A later complete scan that found the same amounts (at least INDEX_LAG_MINUTES after `at`); absent until then. */
  confirmedAt?: Iso;
}

export interface RemoveGateInput {
  pool: Base58;
  quoteVault: Base58 | null;
  baseVault: Base58 | null;
  baseline: RemoveGateBaseline | null;
  /** Balances read this run; null when not read. */
  quoteNowRaw: string | null;
  baseNowRaw: string | null;
  /** The pool was rolled over or held by the previous run (its scan is owed). */
  owed: boolean;
  /** Last complete removal scan of the pool. */
  lastScannedAt: Iso | null;
}

/** Scan or skip, with every reason that applies (in a fixed order, so stored records are deterministic). */
export function removeGateDecision(x: RemoveGateInput, now: Iso): { decision: "scan" | "skip"; reasons: RemoveGateReason[] } {
  const reasons: RemoveGateReason[] = [];
  if (x.owed) reasons.push("owed");
  // Both vaults are compared: a removal can take one side only (a DAMM v2 position at its price bound).
  if (!x.quoteVault || !x.baseVault) reasons.push("no-vault");
  else if (x.quoteNowRaw === null || x.baseNowRaw === null) reasons.push("no-reading");
  else if (!x.baseline || x.baseline.quote.account !== x.quoteVault || x.baseline.base?.account !== x.baseVault) reasons.push("no-baseline");
  else if (x.quoteNowRaw !== x.baseline.quote.amountRaw || x.baseNowRaw !== x.baseline.base?.amountRaw) reasons.push("changed");
  else if (!isConfirmed(x.baseline)) reasons.push("unconfirmed");
  const last = x.lastScannedAt ? Date.parse(x.lastScannedAt) : NaN;
  const age = Date.parse(now) - last;
  if (!Number.isFinite(last) || age >= QUIET_RESCAN_MAX_HOURS * 3600_000) reasons.push("stale");
  else if (age >= QUIET_RESCAN_HOURS * 3600_000) reasons.push("due");
  if (!reasons.length) return { decision: "skip", reasons: ["unchanged"] };
  return { decision: "scan", reasons };
}

/** True when the only reason to scan is a due freshness rescan (the pool is otherwise quiet). */
export function isTopUp(reasons: readonly RemoveGateReason[]): boolean {
  return reasons.length === 1 && reasons[0] === "due";
}

/** A top-up is made only while the budget left is above the evidence reserve plus TOPUP_HEADROOM. */
export function topUpFits(remaining: number, reserve: number): boolean {
  return remaining > reserve + TOPUP_HEADROOM;
}

/** True when a later complete scan, at least INDEX_LAG_MINUTES after the reading, found the same amounts. */
export function isConfirmed(b: RemoveGateBaseline): boolean {
  if (!b.confirmedAt) return false;
  return Date.parse(b.confirmedAt) - Date.parse(b.at) >= INDEX_LAG_MINUTES * 60_000;
}

/**
 * The baseline to store after a complete scan, from this run's readings (taken before the scan). Readings equal to
 * the stored baseline keep it (and its time) and confirm it when the scan is far enough after the reading; new
 * amounts start a new, unconfirmed baseline. Null when a reading is missing (the next run then scans).
 */
export function baselineAfterScan(x: Pick<RemoveGateInput, "quoteVault" | "baseVault" | "quoteNowRaw" | "baseNowRaw" | "baseline">, now: Iso): RemoveGateBaseline | null {
  if (!x.quoteVault || !x.baseVault || x.quoteNowRaw === null || x.baseNowRaw === null) return null;
  const b = x.baseline;
  const same = !!b && b.quote.account === x.quoteVault && b.quote.amountRaw === x.quoteNowRaw && b.base?.account === x.baseVault && b.base.amountRaw === x.baseNowRaw;
  if (same && b) {
    if (isConfirmed(b)) return b;
    return Date.parse(now) - Date.parse(b.at) >= INDEX_LAG_MINUTES * 60_000 ? { ...b, confirmedAt: now } : b;
  }
  return { quote: { account: x.quoteVault, amountRaw: x.quoteNowRaw }, base: { account: x.baseVault, amountRaw: x.baseNowRaw }, at: now };
}

/** The note the run file shows for the gate (counts only); null when no pool was gated. */
export function quietNote(checks: RemoveGateCheck[], calls: number): string | null {
  if (!checks.length) return null;
  const quiet = checks.filter((c) => c.decision === "skip").length;
  return `quiet gate: ${checks.length} kept-on-watch pools checked on Solana (${calls} RPC call${calls === 1 ? "" : "s"}), ${quiet} with both vaults unchanged since a confirmed reading (no CoinGecko call), ${checks.length - quiet} scanned or queued`;
}
