/**
 * The home share card's model (src/app/opengraph-image.tsx). Pure, no I/O: the route reads the data, this decides
 * what the card may say.
 *
 * The card prints one number: the alerts on record (entries in index/alerts.json, the same count the home page
 * shows as "on record since Tripwire started"), with the UTC day it was read. Anything short of a complete list
 * (no index, a partial fallback listing, an error, a timeout) gives the fallback card, which carries no number.
 */
import type { IndexResult } from "./data";

/** Upper bound for the card's data read; past it the card is drawn without numbers. */
export const CARD_DATA_TIMEOUT_MS = 8_000;

export type IndexSource = IndexResult<unknown>["source"];

/** What the route read: the alerts on record, where the list came from, and when it was read. */
export interface HomeCardInput {
  alerts: number;
  source: IndexSource;
  readAtMs: number;
}

export type HomeCardModel =
  | { kind: "live"; count: string; noun: "withdrawal" | "withdrawals"; asOf: string }
  | { kind: "fallback" };

/** Listings that cover every alert. The remote fallbacks (feed.json, chain head) list only the newest few. */
const COMPLETE: ReadonlySet<IndexSource> = new Set<IndexSource>(["index", "local-listing"]);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "1,204": grouped, no abbreviation (the card prints the exact count). */
export function cardCount(n: number): string {
  return Math.trunc(n).toLocaleString("en-US");
}

/** "4 Dec 2026" (UTC), or null for an invalid time. */
export function cardDate(ms: number): string | null {
  const d = new Date(ms);
  if (!Number.isFinite(ms) || Number.isNaN(d.getTime())) return null;
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** Live card only for a complete listing with at least one alert and a valid read time; otherwise the fallback. */
export function homeCardModel(input: HomeCardInput | null): HomeCardModel {
  if (!input || !COMPLETE.has(input.source)) return { kind: "fallback" };
  const { alerts } = input;
  if (!Number.isInteger(alerts) || alerts < 1) return { kind: "fallback" };
  const asOf = cardDate(input.readAtMs);
  if (!asOf) return { kind: "fallback" };
  return { kind: "live", count: cardCount(alerts), noun: alerts === 1 ? "withdrawal" : "withdrawals", asOf };
}

/** Resolves like `p`, or rejects after `ms` (the card then falls back instead of waiting). */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms / 1000} s`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}
