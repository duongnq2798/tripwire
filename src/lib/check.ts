/**
 * "Has liquidity left this token's pools?" answered from committed data only (the agent's data branch through
 * src/lib/data.ts). Used by GET /api/check/[mint], the Solana Action POST, its icon and the /check page.
 *
 * Window: the 24 hours before `nowMs` (the request time), on the CoinGecko block_timestamp of each removal.
 * Sources, all written by the agent:
 *  - pools: state/universe.json (watched now), index/alerts.json and state/pending.json (pool metadata);
 *  - verified removals: state/cases.json (every verified removal is recorded in a case, alerted or not), with
 *    the numbers read from that removal's evidence pack (evidence/{sig}/pack.json) so each has a receipt;
 *  - pending: state/pending.json (the RPC could not read the transaction yet);
 *  - not confirmed on Solana: state/seen.json (outcome "unverified"; time = when the agent decided it).
 *
 * The site never calls CoinGecko or Solana here.
 */
import "server-only";
import type { AlertFile, Base58, CaseState, CheckResponse, Dex, EvidencePack, QuoteSymbol, Severity, SlotId } from "../../agent/types";
import { findRow } from "./receipts";
import { getAlert, getCases, getChainHead, getEvidencePack, getPending, getSeen, getUniverse, listAlerts, publicDataUrl } from "./data";
import policy from "../../agent/policy/policy.v1.json";

export const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const CHECK_WINDOW_HOURS = 24;
const QUOTE_MINTS = new Set<string>(Object.values(policy.scope.quoteMints));

export type MintProblem = "invalid" | "quote-mint";

export function mintProblem(mint: string): MintProblem | null {
  if (!MINT_RE.test(mint)) return "invalid";
  if (QUOTE_MINTS.has(mint)) return "quote-mint";
  return null;
}

/** Technical wording, for the JSON API and the Solana Action (precise for developers and bots). */
export const MINT_PROBLEM_TEXT: Record<MintProblem, string> = {
  invalid: "That does not look like a Solana token mint address (base58, 32 to 44 characters).",
  "quote-mint": "That is the SOL or USDC mint, the quote side of every watched pool. Paste the other token's mint instead.",
};

/** True when an input that is not a mint looks like a coin's name or ticker (letters, spaces, short). */
export function looksLikeName(input: string): boolean {
  const t = input.trim();
  return t.length > 0 && t.length < 32 && /^[$\p{L}\p{N} ._-]+$/u.test(t);
}

/** Plain wording for the /check page: what is wrong, and what to do next, without developer words. */
export function mintProblemPlain(problem: MintProblem, input: string): string {
  if (problem === "quote-mint") return "That is the ID of SOL or USDC, the cash side of every pot. Paste the ID of the coin you hold instead.";
  if (looksLikeName(input))
    return "That looks like a name. Anyone can give a coin any name, so Tripwire looks coins up by their ID: a long code of letters and digits. In Phantom, tap the coin, then copy its address.";
  return "That is not a coin ID. A coin's ID is a long code of letters and digits. In Phantom, tap the coin, then copy its address; on CoinGecko it is the coin's contract or token address.";
}

export type RemovalStatus = "verified" | "pending" | "unverified";

export interface CheckPool {
  address: Base58;
  dex: Dex | null;
  quoteSymbol: QuoteSymbol | null;
  /** Untrusted CoinGecko pool name (render with <UntrustedText>; never as HTML or a link). */
  name: string | null;
  /** In the universe Tripwire scanned in its latest run. */
  watchedNow: boolean;
}

export interface CheckRemoval {
  sig: Base58;
  pool: Base58;
  status: RemovalStatus;
  /** CoinGecko block_timestamp (verified, pending); for unverified, when the agent decided it. */
  at: string;
  atKind: "event" | "decided";
  sharePct: number | null;
  quoteRemoved: number | null;
  quoteRemovedUsd: number | null;
  quoteSymbol: QuoteSymbol;
  severity: Severity | null;
  alerted: boolean;
  backfilled: boolean;
  disputed: boolean;
  caseId: string | null;
  /** Evidence pack (verified only) and the alert file (alerted only), for receipts on the page. */
  pack: EvidencePack | null;
  alert: AlertFile | null;
  packRef: string | null;
  alertRef: string | null;
  note: string | null;
}

export interface CheckOpenCase {
  id: string;
  pool: Base58;
  state: CaseState;
  severity: Severity | null;
  openedAt: string;
  updatedAt: string;
}

export interface CheckData {
  mint: Base58;
  nowMs: number;
  fromMs: number;
  pools: CheckPool[];
  /** Pools Tripwire scanned in its latest run (the size of the universe), for "not watched" answers. */
  universeSize: number;
  watched: boolean;
  removals: CheckRemoval[];
  openCases: CheckOpenCase[];
  asOfSlot: SlotId | null;
  dataUpdatedAt: string | null;
  policyVersion: string;
}

const inWindow = (iso: string | null | undefined, fromMs: number, nowMs: number) => {
  if (!iso) return false;
  const t = Date.parse(iso);
  return Number.isFinite(t) && t >= fromMs && t <= nowMs;
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Loads everything the answer needs. Throws DataUnreachableError when the data branch cannot be read. */
export async function checkMint(mint: Base58, nowMs: number): Promise<CheckData> {
  const fromMs = nowMs - CHECK_WINDOW_HOURS * 3_600_000;
  const [universe, alerts, cases, pending, seen, head] = await Promise.all([getUniverse(), listAlerts(), getCases(), getPending(), getSeen(), getChainHead()]);

  // Pools of this mint: watched now, plus pools that left the universe but have alerts or pending checks.
  const pools = new Map<Base58, CheckPool>();
  for (const p of universe?.pools ?? []) {
    if (p.baseMint === mint) pools.set(p.address, { address: p.address, dex: p.dex, quoteSymbol: p.quoteSymbol, name: p.name ?? null, watchedNow: true });
  }
  const alertById = new Map(alerts.items.map((a) => [a.id, a]));
  for (const a of alerts.items) {
    if (a.baseMint === mint && !pools.has(a.pool)) pools.set(a.pool, { address: a.pool, dex: a.dex, quoteSymbol: a.quoteSymbol, name: null, watchedNow: false });
  }
  for (const p of pending) {
    const m = p.poolMeta;
    if (m && m.baseMint === mint && !pools.has(m.address)) pools.set(m.address, { address: m.address, dex: m.dex, quoteSymbol: m.quoteSymbol, name: m.name ?? null, watchedNow: false });
  }

  const removals: CheckRemoval[] = [];
  const done = new Set<string>();

  // Verified removals (cases), numbers from the evidence pack.
  for (const c of Object.values(cases)) {
    const pool = pools.get(c.pool);
    if (!pool) continue;
    for (const r of c.removals) {
      if (!inWindow(r.at, fromMs, nowMs) || done.has(r.txSig)) continue;
      done.add(r.txSig);
      const [pack, alert] = await Promise.all([getEvidencePack(r.txSig), alertById.has(r.txSig) ? getAlert(r.txSig) : Promise.resolve(null)]);
      const row = (k: string) => findRow(pack, k)?.value;
      const quoteRow = findRow(pack, "quoteRemoved");
      if (!pool.name && alert) pool.name = findRow(alert.evidence, "pool.name")?.value?.toString() ?? alert.pool.name ?? null;
      removals.push({
        sig: r.txSig,
        pool: c.pool,
        status: "verified",
        at: typeof row("event.blockTimestamp") === "string" ? String(row("event.blockTimestamp")) : r.at,
        atKind: "event",
        sharePct: num(row("sharePct")) ?? num(r.sharePct),
        quoteRemoved: num(row("quoteRemoved")) ?? num(r.quoteRemoved),
        quoteRemovedUsd: num(row("quoteRemovedUsd")) ?? num(r.quoteRemovedUsd),
        quoteSymbol: quoteRow?.unit === "USDC" ? "USDC" : quoteRow?.unit === "SOL" ? "SOL" : (pool.quoteSymbol ?? "SOL"),
        severity: alert?.severity ?? null,
        alerted: alert !== null,
        backfilled: alert?.backfilled ?? row("finding.backfilled") === true,
        disputed: alert?.disputed ?? row("finding.disputed") === true,
        caseId: c.id,
        pack,
        alert,
        packRef: pack ? `evidence/${r.txSig}/pack.json` : null,
        alertRef: alert ? `alerts/${r.txSig}.json` : null,
        note: alert ? null : "Recorded in a case; no alert (below the policy thresholds, or within the re-alert cooldown).",
      });
    }
  }

  // Alerted removals whose case is missing (should not happen; kept so an alert is never silently dropped).
  for (const a of alerts.items) {
    if (!pools.has(a.pool) || done.has(a.id) || !inWindow(a.eventAt, fromMs, nowMs)) continue;
    done.add(a.id);
    const alert = await getAlert(a.id);
    if (!alert) continue;
    const row = (k: string) => findRow(alert.evidence, k)?.value;
    removals.push({
      sig: a.id,
      pool: a.pool,
      status: "verified",
      at: a.eventAt,
      atKind: "event",
      sharePct: num(row("sharePct")),
      quoteRemoved: num(row("quoteRemoved")),
      quoteRemovedUsd: num(row("quoteRemovedUsd")),
      quoteSymbol: a.quoteSymbol,
      severity: a.severity,
      alerted: true,
      backfilled: a.backfilled,
      disputed: a.disputed,
      caseId: a.caseId,
      pack: alert.evidence,
      alert,
      packRef: `evidence/${a.id}/pack.json`,
      alertRef: `alerts/${a.id}.json`,
      note: null,
    });
  }

  // Pending: the agent could not read the transaction yet. No chain numbers exist, so none are shown.
  for (const p of pending) {
    const poolAddr = p.poolMeta?.address ?? p.pool;
    if (!pools.has(poolAddr) || done.has(p.txSig) || !inWindow(p.event.blockTimestamp, fromMs, nowMs)) continue;
    done.add(p.txSig);
    removals.push({
      sig: p.txSig,
      pool: poolAddr,
      status: "pending",
      at: p.event.blockTimestamp,
      atKind: "event",
      sharePct: null,
      quoteRemoved: null,
      quoteRemovedUsd: null,
      quoteSymbol: p.poolMeta?.quoteSymbol ?? pools.get(poolAddr)?.quoteSymbol ?? "SOL",
      severity: null,
      alerted: false,
      backfilled: p.backfilled === true,
      disputed: false,
      caseId: null,
      pack: null,
      alert: null,
      packRef: null,
      alertRef: null,
      note: `Waiting for the Solana RPC (attempt ${p.attempts}); retried next run.`,
    });
  }

  // Not confirmed on Solana: CoinGecko reported a removal the transaction did not confirm. Never alerted.
  for (const [sig, s] of Object.entries(seen)) {
    if (s.outcome !== "unverified" || !pools.has(s.pool) || done.has(sig) || !inWindow(s.at, fromMs, nowMs)) continue;
    done.add(sig);
    removals.push({
      sig,
      pool: s.pool,
      status: "unverified",
      at: s.at,
      atKind: "decided",
      sharePct: null,
      quoteRemoved: null,
      quoteRemovedUsd: null,
      quoteSymbol: pools.get(s.pool)?.quoteSymbol ?? "SOL",
      severity: null,
      alerted: false,
      backfilled: false,
      disputed: false,
      caseId: null,
      pack: null,
      alert: null,
      packRef: null,
      alertRef: null,
      note: "Not confirmed on Solana: the transaction did not match the CoinGecko event, so it was not alerted.",
    });
  }

  removals.sort((a, b) => (a.at === b.at ? (a.sig < b.sig ? -1 : 1) : a.at < b.at ? 1 : -1));

  const openCases: CheckOpenCase[] = Object.values(cases)
    .filter((c) => pools.has(c.pool) && c.state !== "closed")
    .map((c) => ({ id: c.id, pool: c.pool, state: c.state, severity: c.severity, openedAt: c.openedAt, updatedAt: c.updatedAt }))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));

  return {
    mint,
    nowMs,
    fromMs,
    pools: [...pools.values()].sort((a, b) => Number(b.watchedNow) - Number(a.watchedNow) || (a.address < b.address ? -1 : 1)),
    universeSize: universe?.pools.length ?? 0,
    watched: pools.size > 0,
    removals,
    openCases,
    asOfSlot: head?.slot ?? null,
    dataUpdatedAt: head?.updatedAt ?? null,
    policyVersion: policy.version,
  };
}

/* ======================================================================
 * JSON (GET /api/check/[mint])
 * ==================================================================== */

export interface CheckApiResponse extends CheckResponse {
  watched: boolean;
  window: { hours: number; from: string; to: string; on: "CoinGecko block_timestamp" };
  poolsDetail: Array<{ address: Base58; dex: Dex | null; quoteSymbol: QuoteSymbol | null; watchedNow: boolean; nameUntrusted: string | null }>;
  removals24h: Array<
    CheckResponse["removals24h"][number] & {
      status: RemovalStatus;
      at: string;
      atKind: "event" | "decided";
      quoteRemovedUsd: number | null;
      alerted: boolean;
      backfilled: boolean;
      disputed: boolean;
      /** Evidence row ids in `evidence.pack` for each number (the receipt: source, request, JSON pointer, sha256). */
      evidence: { pack: string | null; rows: Record<string, string> } | null;
      alertUrl: string | null;
      solscan: string;
    }
  >;
  dataUpdatedAt: string | null;
  notes: string[];
  attributionUrl: string;
}

/** Builds the API JSON. `abs` turns a site-relative URL absolute (data URLs are relative in local mode). */
export function toApiResponse(d: CheckData, abs: (u: string) => string, cleanName: (s: string | null) => string | null): CheckApiResponse {
  const evidenceUrls: string[] = [];
  const removals24h = d.removals.map((r) => {
    const packUrl = r.packRef ? abs(publicDataUrl(r.packRef)) : null;
    if (packUrl) evidenceUrls.push(packUrl);
    if (r.alertRef) evidenceUrls.push(abs(publicDataUrl(r.alertRef)));
    const rows: Record<string, string> = {};
    for (const k of ["sharePct", "quoteRemoved", "quoteRemovedUsd", "event.blockTimestamp", "verification.status"]) {
      const row = findRow(r.pack, k);
      if (row) rows[k] = row.id;
    }
    return {
      sig: r.sig,
      pool: r.pool,
      sharePct: r.sharePct,
      quoteRemoved: r.quoteRemoved,
      quoteSymbol: r.quoteSymbol,
      verified: r.status === "verified",
      severity: r.severity,
      status: r.status,
      at: r.at,
      atKind: r.atKind,
      quoteRemovedUsd: r.quoteRemovedUsd,
      alerted: r.alerted,
      backfilled: r.backfilled,
      disputed: r.disputed,
      evidence: packUrl ? { pack: packUrl, rows } : null,
      alertUrl: r.alerted ? abs(`/alert/${r.sig}`) : null,
      solscan: `https://solscan.io/tx/${r.sig}`,
    };
  });
  return {
    mint: d.mint,
    watched: d.watched,
    window: { hours: CHECK_WINDOW_HOURS, from: new Date(d.fromMs).toISOString(), to: new Date(d.nowMs).toISOString(), on: "CoinGecko block_timestamp" },
    pools: d.pools.map((p) => p.address),
    poolsDetail: d.pools.map((p) => ({ address: p.address, dex: p.dex, quoteSymbol: p.quoteSymbol, watchedNow: p.watchedNow, nameUntrusted: cleanName(p.name) })),
    removals24h,
    openCases: d.openCases.map((c) => ({ id: c.id, pool: c.pool, state: c.state, severity: c.severity })),
    policyVersion: d.policyVersion,
    evidenceUrls,
    asOfSlot: d.asOfSlot,
    dataUpdatedAt: d.dataUpdatedAt,
    notes: [
      "Answered from Tripwire's committed data only (the agent's data branch); this endpoint never calls CoinGecko or Solana.",
      "Scheduled every 15 minutes, not real-time: removals after the last run are not here yet.",
      "sharePct = 100 * (1 - quoteVault.post / quoteVault.pre) from the removal transaction's own token balances (Tripwire computation). quoteRemovedUsd and severity are Tripwire computations, not CoinGecko fields.",
      d.watched
        ? "Only PumpSwap and Meteora DAMM v2 pools in Tripwire's universe are covered; other pools of this token are not watched."
        : "Tripwire does not watch any pool of this mint, so it has no record either way. No record does NOT mean the coin is safe.",
      "Taking money out is not proof of wrongdoing; Tripwire shows what happened, not why.",
    ],
    attribution: "Data by CoinGecko API",
    attributionUrl: "https://www.coingecko.com/en/api",
  };
}

/** Recent alerted mints, newest first (for "try one" links). */
export async function recentAlertedMints(limit = 4): Promise<Array<{ mint: Base58; pool: Base58; sig: Base58; name: string | null }>> {
  const alerts = await listAlerts();
  const out: Array<{ mint: Base58; pool: Base58; sig: Base58; name: string | null }> = [];
  const seen = new Set<string>();
  for (const a of alerts.items) {
    if (seen.has(a.baseMint)) continue;
    seen.add(a.baseMint);
    const file = await getAlert(a.id);
    const name = file ? (findRow(file.evidence, "pool.name")?.value?.toString() ?? file.pool.name ?? null) : null;
    out.push({ mint: a.baseMint, pool: a.pool, sig: a.id, name });
    if (out.length >= limit) break;
  }
  return out;
}
