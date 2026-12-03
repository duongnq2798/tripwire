/**
 * The add gate (R5 input): a free Solana read that decides which active-case pools need a CoinGecko add scan.
 *
 * Why: every active case's pool used to get a `liquidity_events?kind=add` call, competing with the removal scans
 * for the 150-call budget; the backlog of unchecked pools grew every run. An add always deposits the quote side,
 * so a pool whose quote vault did NOT grow since the last reading cannot have had a net add in between. The gate
 * reads every candidate vault in one `getMultipleAccounts` call (no CoinGecko budget) and only pools whose vault
 * grew (or that cannot be gated) get the CoinGecko call.
 *
 * What it does not change: R5 still reads adds from CoinGecko (the gate never creates or drops an add event), and
 * a later scan reads back to the pool's add cursor, so a skipped run never loses an add, it only delays it. Two
 * guards bound that delay: a removal seen in the same run forces a scan (a removal could hide an add in the
 * balance), and a pool whose last real scan is older than ADD_RESCAN_HOURS is rescanned (sells in the same window
 * could hide an add). The inputs and decisions are stored with the run's observations (Observations.addGate).
 *
 * Pure apart from `readVaultBalances` (one RPC call per 100 vaults).
 */
import type { AddGateCheck, AddGateReason, Base58, Iso, Provenance } from "./types";
import type { SolanaRpcSource } from "./sources/rpc";

/** A pool whose last real add scan is older than this gets one even when its vault did not grow. */
export const ADD_RESCAN_HOURS = 12;
/**
 * Growth below this share of the quote side removed in the case's episode does not need a scan: R5 needs adds
 * worth policy.rules.R5.refillSharePct (50%) of it, so dust buys into an emptied pool never trigger a call. The
 * baseline is kept on such a skip, so growth accumulates across runs until it crosses this line.
 */
export const ADD_MIN_GROWTH_PCT = 1;
/** getMultipleAccounts takes at most 100 accounts per call. */
const MAX_ACCOUNTS_PER_CALL = 100;

export interface AddGateInput {
  pool: Base58;
  caseIds: string[];
  quoteVault: Base58 | null;
  baseline: { amountRaw: string; at: Iso; from: "gate" | "removal" } | null;
  /** Balance read this run; null when not read. */
  nowRaw: string | null;
  /** Growth (raw) over the baseline that needs a scan; "0" = any growth. */
  minGrowthRaw: string;
  /** This run's removal scan saw at least one removal event in the pool. */
  removalSeenThisRun: boolean;
  /** Last real CoinGecko add scan of the pool, else the case's opening time (the stale clock starts there). */
  lastScanAt: Iso | null;
}

/** Scan or skip, with every reason that applies (in a fixed order, so stored records are deterministic). */
export function gateDecision(x: AddGateInput, now: Iso): { decision: "scan" | "skip"; reasons: AddGateReason[] } {
  const reasons: AddGateReason[] = [];
  if (!x.quoteVault) reasons.push("no-vault");
  else if (x.nowRaw === null) reasons.push("no-reading");
  else if (!x.baseline) reasons.push("no-baseline");
  else if (BigInt(x.nowRaw) > BigInt(x.baseline.amountRaw) + BigInt(x.minGrowthRaw)) reasons.push("grew");
  if (x.removalSeenThisRun) reasons.push("removal-this-run");
  const nowMs = Date.parse(now);
  const last = x.lastScanAt ? Date.parse(x.lastScanAt) : NaN;
  if (!Number.isFinite(last) || nowMs - last >= ADD_RESCAN_HOURS * 3600_000) reasons.push("stale");
  if (!reasons.length) return { decision: "skip", reasons: [x.nowRaw !== null && x.baseline && BigInt(x.nowRaw) > BigInt(x.baseline.amountRaw) ? "small-growth" : "not-grown"] };
  return { decision: "scan", reasons };
}

/**
 * Scan order: pools with a concrete signal (grew, removal this run, cannot be gated) before pools that are only
 * stale; within a group, least recently checked first (the caller's order is kept: Array.sort is stable).
 */
export function scanPriority(reasons: AddGateReason[]): number {
  return reasons.every((r) => r === "stale") ? 1 : 0;
}

/** ADD_MIN_GROWTH_PCT of the episode's removed quote side, in raw units ("0" when unknown: any growth scans). */
export function minGrowthRaw(removedRaw: string | null): string {
  if (!removedRaw) return "0";
  return String((BigInt(removedRaw) * BigInt(ADD_MIN_GROWTH_PCT)) / 100n);
}

/** Converts a UI amount (as stored in an evidence row) to raw base units. Exact for amounts below 2^53 base units. */
export function uiToRaw(ui: number, decimals: number): string | null {
  if (!Number.isFinite(ui) || ui < 0) return null;
  const raw = Math.round(ui * 10 ** decimals);
  return Number.isSafeInteger(raw) ? String(raw) : null;
}

export interface VaultReading {
  amountRaw: string;
}

export interface VaultReadResult {
  balances: Map<Base58, VaultReading>;
  reads: Provenance[];
  slot: number | null;
  errors: string[];
}

interface ParsedTokenAccount {
  data?: { parsed?: { info?: { tokenAmount?: { amount?: string } } } } | [string, string];
}

/**
 * Reads token-account balances in batches of 100 (getMultipleAccounts, jsonParsed). An account that is missing,
 * closed or not a token account is simply absent from `balances` (the gate then scans that pool).
 */
export async function readVaultBalances(rpc: Pick<SolanaRpcSource, "call">, accounts: Base58[]): Promise<VaultReadResult> {
  const out: VaultReadResult = { balances: new Map(), reads: [], slot: null, errors: [] };
  const uniq = [...new Set(accounts)].sort();
  for (let i = 0; i < uniq.length; i += MAX_ACCOUNTS_PER_CALL) {
    const chunk = uniq.slice(i, i + MAX_ACCOUNTS_PER_CALL);
    const r = await rpc.call<{ context: { slot: number }; value: Array<ParsedTokenAccount | null> }>("getMultipleAccounts", [chunk, { encoding: "jsonParsed", commitment: "confirmed" }]);
    if (r.status !== "OK") {
      out.errors.push(r.reason);
      continue;
    }
    out.reads.push(r.fetched.provenance);
    const v = r.fetched.data;
    if (typeof v?.context?.slot === "number") out.slot = Math.max(out.slot ?? 0, v.context.slot);
    chunk.forEach((account, j) => {
      const acc = v?.value?.[j];
      const data = acc?.data;
      const amount = data && !Array.isArray(data) ? data.parsed?.info?.tokenAmount?.amount : undefined;
      if (typeof amount === "string" && /^\d+$/.test(amount)) out.balances.set(account, { amountRaw: amount });
    });
  }
  return out;
}

/** The note the run file shows for the gate (counts only). */
export function gateNote(checks: AddGateCheck[], calls: number): string | null {
  if (!checks.length) return null;
  const count = (o: AddGateCheck["outcome"]) => checks.filter((c) => c.outcome === o).length;
  const skipped = count("skipped");
  const small = checks.filter((c) => c.reasons.includes("small-growth")).length;
  const scanned = count("scanned");
  const deferred = count("deferred");
  const failed = count("scan-failed");
  const parts = [`${checks.length} active-case pools checked on Solana (${calls} RPC call${calls === 1 ? "" : "s"})`, `${skipped} quote vault${skipped === 1 ? "" : "s"} did not grow${small ? ` or grew by dust only (${small})` : ""} (no CoinGecko call)`, `${scanned} scanned`];
  if (failed) parts.push(`${failed} scan${failed === 1 ? "" : "s"} failed`);
  if (deferred) parts.push(`${deferred} deferred (budget), checked first next run`);
  return `adds: ${parts.join(", ")}`;
}
