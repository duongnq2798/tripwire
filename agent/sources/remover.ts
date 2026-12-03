/**
 * "Did the remover sell the base token after removing?" (R4 input, spec section 3 EVIDENCE).
 *
 *  1. Pool trades (CoinGecko, last 300) filtered client-side to tx_from_address, kind sell of the base token,
 *     inside [removal, removal + windowMin].
 *  2. If the trades do not cover the window, RPC fallback: getSignaturesForAddress(remover, until = removal tx)
 *     and up to 20 of the remover's transactions inside the window, each checked for a base-token decrease
 *     paired with a quote increase (native SOL lamports count for a SOL quote).
 *  3. If neither covers the window, the result is "n/a" with the reason. Never "not_sold" without coverage.
 *
 * The analysers are pure; `checkRemoverActivity` does the fetching.
 */
import type { Base58, Fetched, Iso, Provenance, RemoverActivity, RemoverSell } from "../types";
import { WSOL } from "../constants";
import type { CoinGeckoSource, JsonApiList, TradeAttrs } from "./coingecko";
import { normalizeMint } from "./mints";
import { rawToUi, tokenDeltas, type ParsedTransaction, type SignatureInfo, type SolanaRpcSource } from "./rpc";

/** CoinGecko pool trades returns at most this many rows. */
export const TRADES_PAGE_MAX = 300;
/** Spec: ≤ 20 remover transactions after the event. */
export const MAX_REMOVER_TXS = 20;

const n = (v: unknown): number | null => {
  const x = typeof v === "number" ? v : Number(v);
  return v === null || v === undefined || v === "" || !Number.isFinite(x) ? null : x;
};

export interface RemoverWindow {
  remover: Base58;
  baseMint: Base58;
  quoteMint: Base58;
  /** The removal's block_timestamp. */
  eventAt: Iso;
  /** The removal tx (excluded from the search). */
  removalTxSig: Base58;
  /** policy.rules.R4.windowMin (60). */
  windowMin: number;
}

/* ---------------- Source 1: pool trades ---------------- */

/**
 * Coverage: the trades list runs from its oldest row up to its fetch time. It covers the window when the oldest
 * row is at or before the removal (or the list is shorter than 300 rows and the removal is within its 24h span),
 * and the fetch happened after the window closed. A sell found inside the window counts even without full coverage.
 */
export function removerActivityFromTrades(trades: Fetched<JsonApiList<TradeAttrs>>, w: RemoverWindow): RemoverActivity {
  const rows = (Array.isArray(trades.data?.data) ? trades.data.data : []).map((r) => r.attributes).filter((a): a is TradeAttrs => !!a && typeof a.block_timestamp === "string");
  const evMs = Date.parse(w.eventAt);
  const endMs = evMs + w.windowMin * 60_000;
  const fetchedMs = Date.parse(trades.provenance.fetchedAt);
  const baseMint = normalizeMint(w.baseMint);
  const quoteMint = normalizeMint(w.quoteMint);

  const sells: RemoverSell[] = rows
    .filter((a) => {
      const t = Date.parse(a.block_timestamp);
      return a.tx_from_address === w.remover && normalizeMint(a.from_token_address) === baseMint && a.tx_hash !== w.removalTxSig && t >= evMs && t <= endMs;
    })
    .map((a) => ({
      txSig: a.tx_hash,
      at: a.block_timestamp,
      baseSold: n(a.from_token_amount) ?? 0,
      quoteReceived: normalizeMint(a.to_token_address) === quoteMint ? n(a.to_token_amount) : null,
      volumeUsd: n(a.volume_in_usd),
    }))
    .sort((a, b) => a.at.localeCompare(b.at));

  const base = { source: "coingecko-trades" as const, windowMin: w.windowMin, provenance: [trades.provenance] };
  if (sells.length) return { ...base, status: "sold", reason: null, sells, firstSellAt: sells[0].at };

  if (rows.length === 0) return { ...base, status: "n/a", reason: "no trades returned", sells: [], firstSellAt: null };
  const oldestMs = Math.min(...rows.map((a) => Date.parse(a.block_timestamp)));
  const coversStart = oldestMs <= evMs || (rows.length < TRADES_PAGE_MAX && fetchedMs - evMs <= 24 * 3600_000);
  if (!coversStart) {
    return {
      ...base,
      status: "n/a",
      reason: `window too short: oldest of ${rows.length} trades is ${new Date(oldestMs).toISOString()}, after the removal`,
      sells: [],
      firstSellAt: null,
    };
  }
  if (fetchedMs < endMs) {
    return { ...base, status: "n/a", reason: `window still open: trades fetched at ${trades.provenance.fetchedAt}, window ends ${new Date(endMs).toISOString()}`, sells: [], firstSellAt: null };
  }
  return { ...base, status: "not_sold", reason: null, sells: [], firstSellAt: null };
}

/* ---------------- Source 2: the remover's own transactions (RPC) ---------------- */

export interface SignatureSelection {
  /** Successful remover txs inside the window, oldest first, at most `max`. */
  selected: SignatureInfo[];
  /** True when the list provably contains every remover tx from the removal to the end of the window (or to now). */
  covered: boolean;
  /** True when the window had more txs than `max` (only the first `max` are checked). */
  truncated: boolean;
  reason: string | null;
}

/**
 * Picks the remover's signatures inside (removal, removal + windowMin]. `limit` is the limit the list was fetched
 * with; `untilUsed` says whether it was fetched with `until = removal tx` (then a list shorter than `limit` holds
 * every tx since the removal).
 */
export function selectSignaturesInWindow(
  sigs: SignatureInfo[],
  p: { removalTxSig: Base58; eventAt: Iso; windowMin: number; limit: number; untilUsed: boolean; max?: number },
): SignatureSelection {
  const evSec = Date.parse(p.eventAt) / 1000;
  const endSec = evSec + p.windowMin * 60;
  const max = p.max ?? MAX_REMOVER_TXS;
  const reachesRemoval = sigs.some((s) => s.signature === p.removalTxSig || (s.blockTime !== null && s.blockTime < evSec));
  const complete = sigs.length < p.limit && p.untilUsed;
  const inWindow = sigs
    .filter((s) => s.signature !== p.removalTxSig && s.err === null && s.blockTime !== null && s.blockTime >= evSec && s.blockTime <= endSec)
    .sort((a, b) => (a.blockTime! - b.blockTime!) || (a.slot - b.slot));
  const covered = reachesRemoval || complete;
  const reason = covered
    ? null
    : `signature list does not reach back to the removal: ${sigs.length} signatures (limit ${p.limit}), oldest ${
        sigs.length ? new Date((Math.min(...sigs.map((s) => s.blockTime ?? Infinity)) || 0) * 1000).toISOString() : "none"
      }`;
  return { selected: inWindow.slice(0, max), covered, truncated: inWindow.length > max, reason };
}

export interface SwapAnalysis {
  /** Remover's base-token change (UI units; negative = left the remover). */
  baseDelta: number;
  /** Remover's quote change (UI units). For SOL: WSOL token change + lamport change + the fee when the remover paid it. */
  quoteDelta: number;
  isSell: boolean;
  /** Raw strings for receipts. */
  baseDeltaRaw: string;
  quoteDeltaRaw: string;
}

/**
 * Is this tx a sale of the base token by the remover? Base decreased AND quote increased by more than
 * `minQuoteIncrease` (default 0.01 SOL/USDC, so rent refunds from closing token accounts do not count).
 */
export function analyzeRemoverSwap(tx: ParsedTransaction, remover: Base58, baseMint: Base58, quoteMint: Base58, minQuoteIncrease = 0.01): SwapAnalysis {
  const bm = normalizeMint(baseMint);
  const qm = normalizeMint(quoteMint);
  let baseRaw = 0n;
  let baseDec = 0;
  let quoteTokRaw = 0n;
  let quoteDec = qm === WSOL ? 9 : 6;
  for (const d of tokenDeltas(tx)) {
    if (d.owner !== remover) continue;
    if (d.mint === bm) {
      baseRaw += d.postRaw - d.preRaw;
      baseDec = d.decimals;
    } else if (d.mint === qm) {
      quoteTokRaw += d.postRaw - d.preRaw;
      quoteDec = d.decimals;
    }
  }
  let quoteRaw = quoteTokRaw;
  if (qm === WSOL && tx.meta) {
    const keys = tx.transaction.message.accountKeys;
    const i = keys.findIndex((k) => k.pubkey === remover);
    if (i >= 0) {
      const lamports = BigInt(tx.meta.postBalances[i] ?? 0) - BigInt(tx.meta.preBalances[i] ?? 0);
      const fee = i === 0 ? BigInt(tx.meta.fee ?? 0) : 0n;
      quoteRaw += lamports + fee;
    }
  }
  const baseDelta = Number(rawToUi(baseRaw, baseDec));
  const quoteDelta = Number(rawToUi(quoteRaw, quoteDec));
  const ok = !tx.meta || tx.meta.err === null || tx.meta.err === undefined;
  return { baseDelta, quoteDelta, isSell: ok && baseRaw < 0n && quoteDelta > minQuoteIncrease, baseDeltaRaw: baseRaw.toString(), quoteDeltaRaw: quoteRaw.toString() };
}

/** RPC fallback: signatures since the removal, then up to 20 txs in the window. */
export async function removerActivityFromRpc(rpc: SolanaRpcSource, w: RemoverWindow, opts: { limit?: number; now?: Iso } = {}): Promise<RemoverActivity> {
  const limit = opts.limit ?? 1000;
  const provenance: Provenance[] = [];
  const na = (reason: string): RemoverActivity => ({ status: "n/a", source: "rpc-signatures", windowMin: w.windowMin, reason, sells: [], firstSellAt: null, provenance });
  const sigs = await rpc.getSignaturesForAddress(w.remover, { limit, until: w.removalTxSig });
  if (sigs.status !== "OK") return na(`fetch failed: ${sigs.reason}`);
  provenance.push(sigs.fetched.provenance);
  const sel = selectSignaturesInWindow(sigs.fetched.data ?? [], { removalTxSig: w.removalTxSig, eventAt: w.eventAt, windowMin: w.windowMin, limit, untilUsed: true });

  const sells: RemoverSell[] = [];
  let failed = 0;
  for (const s of sel.selected) {
    const t = await rpc.getTransaction(s.signature);
    if (t.status !== "OK" || !t.fetched.data) {
      failed++;
      continue;
    }
    provenance.push(t.fetched.provenance);
    const a = analyzeRemoverSwap(t.fetched.data, w.remover, w.baseMint, w.quoteMint);
    if (a.isSell) {
      sells.push({ txSig: s.signature, at: new Date((s.blockTime ?? 0) * 1000).toISOString(), baseSold: -a.baseDelta, quoteReceived: a.quoteDelta, volumeUsd: null });
    }
  }
  if (sells.length) return { status: "sold", source: "rpc-signatures", windowMin: w.windowMin, reason: null, sells, firstSellAt: sells[0].at, provenance };
  if (!sel.covered) return na(sel.reason ?? "signatures do not cover the window");
  if (sel.truncated) return na(`more than ${MAX_REMOVER_TXS} remover transactions in the window; first ${MAX_REMOVER_TXS} checked, no sale`);
  if (failed) return na(`${failed} of ${sel.selected.length} remover transactions could not be fetched`);
  const nowMs = Date.parse(opts.now ?? sigs.fetched.provenance.fetchedAt);
  const endMs = Date.parse(w.eventAt) + w.windowMin * 60_000;
  if (nowMs < endMs) return na(`window still open until ${new Date(endMs).toISOString()}`);
  return { status: "not_sold", source: "rpc-signatures", windowMin: w.windowMin, reason: null, sells: [], firstSellAt: null, provenance };
}

/**
 * Trades first; RPC fallback when trades are n/a. Returns n/a with both reasons when neither covers the window.
 * Pass `trades` when the pool's trades were already fetched this run (saves a CoinGecko call).
 */
export async function checkRemoverActivity(
  sources: { cg: CoinGeckoSource; rpc: SolanaRpcSource | null },
  pool: Base58,
  w: RemoverWindow,
  opts: { trades?: Fetched<JsonApiList<TradeAttrs>> | null; now?: Iso } = {},
): Promise<RemoverActivity> {
  let fromTrades: RemoverActivity;
  if (opts.trades) {
    fromTrades = removerActivityFromTrades(opts.trades, w);
  } else {
    const r = await sources.cg.trades(pool);
    fromTrades =
      r.status === "OK"
        ? removerActivityFromTrades(r.fetched, w)
        : { status: "n/a", source: "coingecko-trades", windowMin: w.windowMin, reason: r.status === "SKIPPED" ? "budget cap" : `fetch failed: ${r.reason}`, sells: [], firstSellAt: null, provenance: [] };
  }
  if (fromTrades.status !== "n/a" || !sources.rpc) return fromTrades;
  const fromRpc = await removerActivityFromRpc(sources.rpc, w, { now: opts.now });
  if (fromRpc.status !== "n/a") return { ...fromRpc, provenance: [...fromTrades.provenance, ...fromRpc.provenance] };
  return {
    status: "n/a",
    source: null,
    windowMin: w.windowMin,
    reason: `trades: ${fromTrades.reason}; rpc: ${fromRpc.reason}`,
    sells: [],
    firstSellAt: null,
    provenance: [...fromTrades.provenance, ...fromRpc.provenance],
  };
}
