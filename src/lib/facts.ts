/**
 * Plain facts about one alert, for readers who know nothing about crypto: how many dollars left, how much of the
 * pot that was, who created the pot and whether the same wallet took the money out, how long the pot lived, what
 * the price did, and what is left now.
 *
 * Every fact is a Receipt built only from stored evidence: an evidence row of the alert (or of its aftermath
 * records), a field of the alert record, or a "Tripwire computation" over those with its inputs listed. A fact
 * that the stored evidence does not support is null, and the page leaves it out (never a guess, never a zero).
 *
 * Pure: safe in server and client components.
 */
import policy from "../../agent/policy/policy.v1.json";
import type { AftermathFile, AlertFile, QuoteSymbol } from "../../agent/types";
import { computed, findRow, fromEvidence, fromRecord, type Receipt } from "./receipts";

/* ======================================================================
 * Plain words for a share, from the policy's own thresholds
 * ==================================================================== */

export type ShareWord = "basically all" | "most" | "a lot" | "some";

/**
 * The policy thresholds that name a share (policy v1): R2's single-transaction line, R2's compounded line, R1's
 * minimum share. The same lines decide CRITICAL / the cumulative drain / NOTICE, so the words never say more than
 * the rules do.
 */
export const SHARE_WORD_THRESHOLDS: ReadonlyArray<{ word: ShareWord; minPct: number; pointer: string }> = [
  { word: "basically all", minPct: policy.rules.R2.singleTxSharePct, pointer: "/rules/R2/singleTxSharePct" },
  { word: "most", minPct: policy.rules.R2.cumulativeSharePct, pointer: "/rules/R2/cumulativeSharePct" },
  { word: "a lot", minPct: policy.rules.R1.minSharePct, pointer: "/rules/R1/minSharePct" },
];

export function shareWord(pct: number): ShareWord {
  for (const t of SHARE_WORD_THRESHOLDS) if (pct >= t.minPct) return t.word;
  return "some";
}

const SHARE_WORD_FORMULA =
  SHARE_WORD_THRESHOLDS.map((t) => `share ≥ ${t.minPct}% (policy ${policy.version} ${t.pointer.slice(1).replace(/\//g, ".")}) → "${t.word}"`).join("; ") + '; otherwise "some"';

/* ======================================================================
 * Durations in plain words
 * ==================================================================== */

/** 2088 → "35 min"; 42 → "42 s"; 7300 → "2 h 2 min"; 200000 → "2 days 7 h". Rounded to the nearest unit shown. */
export function plainDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "n/a";
  const s = Math.round(sec);
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (h < 48) return `${h} h${mm ? ` ${mm} min` : ""}`;
  const d = Math.floor(h / 24);
  const hh = h % 24;
  return `${d} days${hh ? ` ${hh} h` : ""}`;
}

/* ======================================================================
 * Facts
 * ==================================================================== */

export interface AlertFacts {
  id: string;
  quoteSymbol: QuoteSymbol;
  /** When the money left (CoinGecko block_timestamp, iso). */
  removedAt: Receipt | null;
  /** The wallet that took it out (address). */
  remover: Receipt | null;
  /** Dollars taken out: the quote side removed, in USD at the event's SOL/USDC price (computation row). */
  dollarsOut: Receipt | null;
  /** The same amount in SOL or USDC (computation row, exact from the vault balances). */
  amountOut: Receipt | null;
  /** Share of the pot's SOL/USDC side taken (pct). */
  share: Receipt | null;
  /** That share in plain words: "basically all" / "most" / "a lot" / "some" (text, Tripwire computation). */
  shareWords: Receipt | null;
  /** The SOL price used for the dollars (CoinGecko, at the event). Null for USDC pools. */
  solPrice: Receipt | null;
  /** The pot's SOL/USDC side just before the removal, and in dollars. */
  potBefore: Receipt | null;
  potBeforeUsd: Receipt | null;
  /** When the pool was created (CoinGecko pool_created_at, kept in the alert record). */
  poolCreatedAt: Receipt | null;
  /** The wallet that created the pool (read from the pool account, kept in the alert record). */
  poolCreator: Receipt | null;
  /** How the pool came to exist (context row): "pumpswap-user", "pumpfun-canonical", "damm-v2", "unknown". */
  poolOrigin: Receipt | null;
  /** Whether the remover is the pool's creator (bool row; null when the creator is unknown). */
  creatorIsRemover: Receipt | null;
  /** Seconds from the pool's creation to the removal (Tripwire computation). */
  potLifetime: Receipt | null;
  /** The coin's price before and after the removal, and the change in percent. */
  priceBefore: Receipt | null;
  priceAfter: Receipt | null;
  priceChange: Receipt | null;
  /** "candle-after": the first 5-min candle after the removal; "reported": CoinGecko's price when the alert was written. */
  priceAfterKind: "candle-after" | "reported" | null;
  /** SOL/USDC left in the pot at the latest reading (alert time, or a later aftermath record). */
  moneyLeft: Receipt | null;
  moneyLeftUsd: Receipt | null;
  /** Where the latest reading comes from. */
  moneyLeftFrom: "alert" | "aftermath-1h" | "aftermath-24h" | null;
  /** When that reading was taken (iso; Tripwire computation: the fetchedAt of the `moneyLeft` row). */
  moneyLeftAt: Receipt | null;
  /** Rules that raised the level above what the share alone sets (R3 repeat removals, R4 sold soon after). */
  raises: Array<{ rule: "R3" | "R4"; text: string; r: Receipt }>;
  /** Share of the pot before the removal that is still there (pct, Tripwire computation). */
  leftShare: Receipt | null;
  /** SOL/USDC put back into the pool (by any address) since the removal, at the latest aftermath record. */
  putBack: Receipt | null;
  /** Whether anything was put back (bool, Tripwire computation over `putBack`). */
  anythingPutBack: Receipt | null;
  /**
   * The remover's swaps as CoinGecko wallet PnL records them, read once for the 1 h aftermath record (records from
   * 9 Dec 2026). Context only: no rule reads it, and it says nothing about why the money was taken out. Null when
   * there is no such record.
   */
  removerSwaps: RemoverSwaps | null;
}

export interface RemoverSwaps {
  /** Tokens the wallet has swap stats for, all time (count), and its realized PnL from swaps over all of them (USD). */
  tokens: Receipt | null;
  realizedUsd: Receipt | null;
  /**
   * This coin: "rows" = CoinGecko's row for it (below); "none" = CoinGecko recorded no swap of it by this wallet;
   * "unknown" = not in the rows the call returned (a wallet with more tokens than one page), so nothing is said.
   */
  coin: "rows" | "none" | "unknown";
  buys: Receipt | null;
  sells: Receipt | null;
  boughtUsd: Receipt | null;
  soldUsd: Receipt | null;
  coinRealizedUsd: Receipt | null;
}

/** The reason the agent writes when the PnL response has every row and none is this coin (agent/remover-pnl.ts). */
export const REMOVER_NO_SWAP_REASON = "remover.pnl.token: CoinGecko recorded no swap of this token by the remover";

const num = (r: Receipt | null): number | null => (r && typeof r.value === "number" && Number.isFinite(r.value) ? r.value : null);
const str = (r: Receipt | null): string | null => (r && typeof r.value === "string" && r.value ? r.value : null);

/**
 * The facts for one alert. `aftermath` (optional): its 1h / 24h records; the newest reading of the pot and of
 * anything put back wins. Ids of computations are prefixed with the alert id so several alerts can share a page.
 */
export function alertFacts(a: AlertFile, opts: { aftermath?: Array<AftermathFile | null | undefined> } = {}): AlertFacts {
  const p = a.evidence;
  const ev = (key: string) => fromEvidence(p, key);
  const cid = (name: string) => `${a.id.slice(0, 8)}:${name}`;
  const alertRef = `alerts/${a.id}.json`;
  const rec = (pointer: string, label: string, value: string | number | boolean | null, unit: "iso" | "address" | "text" | "count") =>
    fromRecord({ ref: alertRef, pointer, label, value, unit, recordHash: a.hash, at: a.createdAt, kind: "alert" });

  const quoteSymbol: QuoteSymbol = a.pool.quoteSymbol === "USDC" ? "USDC" : "SOL";
  const removedAt = ev("event.blockTimestamp");
  const share = ev("sharePct");
  const sharePct = num(share);
  const shareWords =
    share && sharePct !== null
      ? computed({ id: cid("share-words"), label: "Share taken, in plain words", value: shareWord(sharePct), unit: "text", formula: SHARE_WORD_FORMULA, inputs: [share] })
      : null;

  const quotePrice = ev("event.quotePriceUsd");
  const potBefore = ev("quoteVault.pre");
  const potBeforeUsd =
    num(potBefore) !== null && num(quotePrice) !== null
      ? computed({
          id: cid("pot-before-usd"),
          label: `${quoteSymbol} in the pool just before the removal, in USD at the event's ${quoteSymbol} price`,
          value: num(potBefore)! * num(quotePrice)!,
          unit: "USD",
          formula: `${potBefore!.id} × ${quotePrice!.id}`,
          inputs: [potBefore!, quotePrice!],
        })
      : null;

  // Pool creation: CoinGecko's pool_created_at, kept in the alert record (hashed with the alert).
  const createdIso = a.pool.poolCreatedAt && Number.isFinite(Date.parse(a.pool.poolCreatedAt)) ? a.pool.poolCreatedAt : null;
  const poolCreatedAt = createdIso ? rec("/pool/poolCreatedAt", "Pool created at (CoinGecko pool_created_at)", createdIso, "iso") : null;
  const creator = a.pool.origin?.creator ?? null;
  const poolCreator = creator ? rec("/pool/origin/creator", "Pool creator (read from the pool account on Solana)", creator, "address") : null;
  const poolOrigin = ev("pool.origin");
  const creatorRow = findRow(p, "remover.isPoolCreator");
  const creatorIsRemover = creatorRow && typeof creatorRow.value === "boolean" ? ev("remover.isPoolCreator") : null;

  const removedMs = str(removedAt) ? Date.parse(str(removedAt)!) : NaN;
  const createdMs = createdIso ? Date.parse(createdIso) : NaN;
  const potLifetime =
    poolCreatedAt && removedAt && Number.isFinite(removedMs) && Number.isFinite(createdMs) && removedMs >= createdMs
      ? computed({
          id: cid("pot-lifetime"),
          label: "Time from the pool's creation to the removal",
          value: (removedMs - createdMs) / 1000,
          unit: "seconds",
          formula: `${removedAt.id} − pool created at (alert record /pool/poolCreatedAt), in seconds`,
          inputs: [removedAt, poolCreatedAt],
        })
      : null;

  // Price: before = the last 5-min candle closing before the removal (OHLCV). After = the first candle after it
  // when there was one; otherwise CoinGecko's price when the alert was written, if that was read after the removal.
  const before = ev("price.before");
  const priceBefore = num(before) !== null ? before : null;
  let priceAfter: Receipt | null = null;
  let priceAfterKind: AlertFacts["priceAfterKind"] = null;
  const candleAfter = ev("price.after");
  if (num(candleAfter) !== null) {
    priceAfter = candleAfter;
    priceAfterKind = "candle-after";
  } else {
    const reported = ev("pool.priceUsd");
    const fetchedMs = reported?.fetchedAt ? Date.parse(reported.fetchedAt) : NaN;
    if (num(reported) !== null && Number.isFinite(fetchedMs) && Number.isFinite(removedMs) && fetchedMs > removedMs) {
      priceAfter = reported;
      priceAfterKind = "reported";
    }
  }
  const storedChange = priceAfterKind === "candle-after" ? ev("price.changePct") : null;
  const priceChange =
    storedChange && num(storedChange) !== null
      ? storedChange
      : priceBefore && priceAfter && num(priceBefore)! > 0
        ? computed({
            id: cid("price-change"),
            label:
              priceAfterKind === "reported"
                ? "Price change, from the last candle before the removal to CoinGecko's price when the alert was written"
                : "Price change across the removal",
            value: 100 * (num(priceAfter)! / num(priceBefore)! - 1),
            unit: "pct",
            formula: `100 × (${priceAfter.id} / ${priceBefore.id} − 1)`,
            inputs: [priceAfter, priceBefore],
          })
        : null;

  // Money left: the newest reading (aftermath 24h, then 1h, then the alert's own).
  const afs = (opts.aftermath ?? []).filter((x): x is AftermathFile => !!x && x.alertId === a.id);
  const byHorizon = (h: "1h" | "24h") => afs.find((x) => x.horizon === h) ?? null;
  let moneyLeft: Receipt | null = null;
  let moneyLeftUsd: Receipt | null = null;
  let moneyLeftFrom: AlertFacts["moneyLeftFrom"] = null;
  for (const af of [byHorizon("24h"), byHorizon("1h")]) {
    const r = af?.values.quoteVaultNow ? fromEvidence(af.evidence, af.values.quoteVaultNow) : null;
    if (r && num(r) !== null) {
      moneyLeft = r;
      moneyLeftFrom = af!.horizon === "24h" ? "aftermath-24h" : "aftermath-1h";
      break;
    }
  }
  if (!moneyLeft) {
    const r = fromEvidence(p, a.poolNow?.quoteVaultNowEvidenceId ?? "quoteVault.now");
    if (r && num(r) !== null) {
      moneyLeft = r;
      moneyLeftFrom = "alert";
      moneyLeftUsd = ev("quoteVault.nowUsd");
    }
  }
  if (moneyLeft && !moneyLeftUsd) {
    const price = moneyLeftFrom === "alert" ? (ev("pool.quotePriceUsd") ?? quotePrice) : quotePrice;
    if (num(price) !== null) {
      moneyLeftUsd = computed({
        id: cid("money-left-usd"),
        label: `${quoteSymbol} left in the pool, in USD at ${price === quotePrice ? `the ${quoteSymbol} price of the removal` : `CoinGecko's ${quoteSymbol} price when the alert was written`}`,
        value: num(moneyLeft)! * num(price)!,
        unit: "USD",
        formula: `${moneyLeft.id} × ${price!.id}`,
        inputs: [moneyLeft, price!],
      });
    }
  }
  const leftAtIso = moneyLeft?.fetchedAt && Number.isFinite(Date.parse(moneyLeft.fetchedAt)) ? moneyLeft.fetchedAt : null;
  const moneyLeftAt =
    moneyLeft && leftAtIso
      ? computed({ id: cid("money-left-at"), label: "When the latest reading of the pot was taken", value: leftAtIso, unit: "iso", formula: `fetched_at of ${moneyLeft.id}`, inputs: [moneyLeft] })
      : null;
  const leftShare =
    moneyLeft && num(potBefore)
      ? computed({
          id: cid("left-share"),
          label: `Share of the pool's ${quoteSymbol} before the removal that is still there`,
          value: Math.min(100, (100 * num(moneyLeft)!) / num(potBefore)!),
          unit: "pct",
          formula: `100 × ${moneyLeft.id} / ${potBefore!.id}`,
          inputs: [moneyLeft, potBefore!],
        })
      : null;

  // Put back: the newest aftermath record of quote added since the removal. The alert's own refill rows are not
  // used: they count from the case episode's start, which can be before this removal.
  let putBack: Receipt | null = null;
  for (const af of [byHorizon("24h"), byHorizon("1h")]) {
    const r = af?.values.refillQuoteAdded ? fromEvidence(af.evidence, af.values.refillQuoteAdded) : null;
    if (r && num(r) !== null) {
      putBack = r;
      break;
    }
  }
  const anythingPutBack = putBack
    ? computed({ id: cid("put-back"), label: "Anything put back into the pool after the removal", value: num(putBack)! > 0, unit: "bool", formula: `${putBack.id} > 0`, inputs: [putBack] })
    : null;

  // The remover's swaps: only the 1 h record reads them.
  const af1 = byHorizon("1h");
  const rv = af1?.values.remover;
  let removerSwaps: RemoverSwaps | null = null;
  if (af1 && rv) {
    const r = (id: string | null) => (id ? fromEvidence(af1.evidence, id) : null);
    const hasRow = !!(rv.tokenBuys || rv.tokenSells || rv.tokenBoughtUsd || rv.tokenSoldUsd);
    removerSwaps = {
      tokens: r(rv.tokens),
      realizedUsd: r(rv.realizedUsd),
      coin: hasRow ? "rows" : (af1.reasons ?? []).includes(REMOVER_NO_SWAP_REASON) ? "none" : "unknown",
      buys: r(rv.tokenBuys),
      sells: r(rv.tokenSells),
      boughtUsd: r(rv.tokenBoughtUsd),
      soldUsd: r(rv.tokenSoldUsd),
      coinRealizedUsd: r(rv.tokenRealizedUsd),
    };
  }

  // Raises: R3 / R4 hits that actually raised the level, read from the alert record's hits (the inputs the agent
  // recorded when it decided). A hit without the expected inputs is left out.
  const raises: AlertFacts["raises"] = [];
  (a.hits ?? []).forEach((h, i) => {
    if (h.effect !== "raise" || (typeof h.inputs.appliedLevels === "number" && h.inputs.appliedLevels <= 0)) return;
    if (h.rule === "R3" && typeof h.inputs.removalsInWindow === "number" && typeof h.inputs.windowHours === "number") {
      const n = h.inputs.removalsInWindow;
      const r = rec(`/hits/${i}/inputs/removalsInWindow`, `Removals by this wallet from this pot within ${h.inputs.windowHours} h (rule R3 raised the level)`, n, "count");
      raises.push({ rule: "R3", text: `Same wallet: ${n} removals in ${h.inputs.windowHours} h`, r });
    } else if (h.rule === "R4" && typeof h.inputs.windowMin === "number") {
      const r = rec(`/hits/${i}/rule`, `Rule R4 raised the level: the wallet sold the coin within ${h.inputs.windowMin} min of the removal`, "R4", "text");
      raises.push({ rule: "R4", text: `Wallet sold the coin within ${h.inputs.windowMin} min`, r });
    }
  });

  return {
    id: a.id,
    quoteSymbol,
    removedAt,
    remover: ev("event.txFrom"),
    dollarsOut: ev("quoteRemovedUsd"),
    amountOut: ev("quoteRemoved"),
    share,
    shareWords,
    solPrice: quoteSymbol === "SOL" ? quotePrice : null,
    potBefore,
    potBeforeUsd,
    poolCreatedAt,
    poolCreator,
    poolOrigin,
    creatorIsRemover,
    potLifetime,
    priceBefore,
    priceAfter,
    priceChange,
    priceAfterKind,
    moneyLeft,
    moneyLeftUsd,
    moneyLeftFrom,
    moneyLeftAt,
    raises,
    leftShare,
    putBack,
    anythingPutBack,
    removerSwaps,
  };
}

/* ======================================================================
 * Short display strings for story surfaces (the full value stays in the receipt)
 * ==================================================================== */

const groupInt = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Cut toward zero to `frac` decimals, trailing zeros dropped: never shows more than the value. */
function cut(n: number, frac: number): string {
  const wide = Math.abs(n).toFixed(Math.min(20, frac + 8));
  const dot = wide.indexOf(".");
  const int = dot < 0 ? wide : wide.slice(0, dot);
  const f = dot < 0 ? "" : wide.slice(dot + 1, dot + 1 + frac).replace(/0+$/, "");
  return groupInt(int) + (f ? `.${f}` : "");
}

/** Rounded half-up to `frac` decimals, trailing zeros dropped (the same rounding as the evidence rows' SOL amounts). */
function round(n: number, frac: number): string {
  const s = Math.abs(n).toFixed(frac);
  const [int, f = ""] = s.split(".");
  const ff = f.replace(/0+$/, "");
  return groupInt(int) + (ff ? `.${ff}` : "");
}

/**
 * A SOL / USDC amount for headlines and story lines: 2 decimals at 1 and above ("253.32 SOL", "1,572.73 SOL") and
 * 2 significant digits below 1 ("0.000000033 SOL"). Rounded half-up, like the receipt's own value (which keeps
 * more digits), so the same amount never reads differently on two pages.
 */
export function shortAmount(n: number, unit: string): string {
  const a = Math.abs(n);
  if (a === 0) return `0 ${unit}`;
  if (a >= 1) return `${round(n, 2)} ${unit}`;
  const digits = Math.min(12, Math.ceil(-Math.log10(a)) + 1);
  return `${round(n, digits)} ${unit}`;
}

/**
 * Dollar totals for story lines: whole dollars from $10 ("$16,982"), cents below, 2 significant digits under $1.
 * Cut toward zero, like the receipt: a total never reads as crossing a policy line (R1's $5,000) it did not reach.
 */
export function shortUsd(n: number): string {
  const a = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (a >= 10) return `${sign}$${cut(a, 0)}`;
  if (a >= 1) return `${sign}$${cut(a, 2)}`;
  if (a === 0) return "$0";
  const digits = Math.min(14, Math.ceil(-Math.log10(a)) + 1);
  return `${sign}$${cut(a, digits)}`;
}

/** A price per unit (SOL in dollars): always with cents ("$63.86"), cut like its receipt, so "400 SOL, $63.86 each" checks out. */
export function unitUsd(n: number): string {
  const a = Math.abs(n);
  if (a < 1) return shortUsd(n);
  const s = cut(a, 2);
  const [i, f = ""] = s.split(".");
  return `${n < 0 ? "-" : ""}$${i}.${f.padEnd(2, "0")}`;
}

/** `sig` significant digits, cut toward zero (like the receipt), trailing zeros kept so two prices line up. */
function sigCut(a: number, sig: number): string {
  if (a >= 1) {
    const intDigits = Math.floor(Math.log10(a)) + 1;
    const frac = Math.max(2, sig - intDigits);
    const wide = a.toFixed(Math.min(20, frac + 8));
    const dot = wide.indexOf(".");
    return `${groupInt(wide.slice(0, dot))}.${wide.slice(dot + 1, dot + 1 + frac)}`;
  }
  const frac = Math.min(18, Math.ceil(-Math.log10(a)) + sig - 1);
  const wide = a.toFixed(Math.min(20, frac + 8));
  const dot = wide.indexOf(".");
  return `0.${wide.slice(dot + 1, dot + 1 + frac)}`;
}

/**
 * A coin's price before and after, with enough digits that two different prices never print the same
 * ("$0.000200 → $0.000208", never "$0.0002 → $0.0002" beside "rose 4.3%"): 3 significant digits, widened up to 8
 * until the two differ. Cut toward zero like the receipts. Equal prices print equal.
 */
export function pricePair(before: number, after: number): [string, string] {
  const one = (x: number, sig: number) => (x === 0 ? "$0" : `${x < 0 ? "-" : ""}$${sigCut(Math.abs(x), sig)}`);
  let sig = 3;
  while (sig < 8 && before !== after && one(before, sig) === one(after, sig)) sig++;
  return [one(before, sig), one(after, sig)];
}

/** A price change in words a newcomer reads at once: "fell >99.9%", "fell 42%", "rose 7%", "rose <0.1%", "unchanged". */
export function changeWords(pct: number): string {
  if (!Number.isFinite(pct)) return "n/a";
  if (pct <= -99.9) return "fell >99.9%";
  if (pct === 0) return "unchanged";
  if (Math.abs(pct) < 0.1) return pct < 0 ? "fell <0.1%" : "rose <0.1%";
  if (pct < 0) return `fell ${cut(-pct, Math.abs(pct) < 10 ? 1 : 0)}%`;
  return `rose ${cut(pct, pct < 10 ? 1 : 0)}%`;
}

export type ChipKind = "creator-removed" | "other-remover" | "pot-age" | "price" | "pot-empty" | "raised";

/** Below this share of the pot left (pct), the pot "holds almost nothing": selling into it returns close to nothing. */
export const ALMOST_NOTHING_LEFT_PCT = 1;

/** True when the latest reading shows less than ALMOST_NOTHING_LEFT_PCT of the pot left. Null when unknown. */
export function potAlmostEmpty(f: AlertFacts): boolean | null {
  const left = num(f.leftShare);
  return left === null ? null : left < ALMOST_NOTHING_LEFT_PCT;
}

export interface FactChip {
  kind: ChipKind;
  /** Short plain text; render it as the receipt trigger's children. */
  text: string;
  r: Receipt;
}

/**
 * Up to three chips that tell alerts apart: who took the money out (creator or not), how old the pot was, and
 * either that almost nothing is left in the pot or, when money is still there, what the price did. A quoted price
 * means little once the pot is empty (a withdrawal takes both halves, so the quote barely moves, yet nothing can be
 * sold at it), so for an emptied pot the chip names what is left instead. When R3 or R4 raised the level, a first
 * chip says why (e.g. "Same wallet: 2 removals in 24 h"). A chip whose fact is missing is left out.
 * Pages can group a feed by `kind`.
 */
export function factChips(f: AlertFacts): FactChip[] {
  const out: FactChip[] = [];
  // Why the level is above what the share alone sets (WARNING after R3 or R4): first, so a raised card says why.
  const raise = f.raises[0];
  if (raise) out.push({ kind: "raised", text: raise.text, r: raise.r });
  if (f.creatorIsRemover?.value === true) out.push({ kind: "creator-removed", text: "Creator took it out", r: f.creatorIsRemover });
  else if (f.creatorIsRemover?.value === false) out.push({ kind: "other-remover", text: "Not the pot's creator", r: f.creatorIsRemover });
  if (f.potLifetime && typeof f.potLifetime.value === "number") out.push({ kind: "pot-age", text: `Pot was ${plainDuration(f.potLifetime.value)} old`, r: f.potLifetime });
  if (potAlmostEmpty(f) === true && f.leftShare) out.push({ kind: "pot-empty", text: "Almost nothing left", r: f.leftShare });
  else if (f.priceChange && typeof f.priceChange.value === "number") out.push({ kind: "price", text: `Price ${changeWords(f.priceChange.value)}`, r: f.priceChange });
  return out;
}
