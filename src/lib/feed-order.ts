/**
 * Feed item order. The agent's feeds are sorted by publication time (date_published / pubDate = the run's write
 * time, identical for every alert of one run) and break ties by signature, so inside one run the order is not the
 * order in which the removals happened. The site keeps publication time as the primary key (it is what the feed
 * states) and orders items published together by their event time, newest removal first, using the alert index.
 * Items the index does not know keep their place after the known ones of the same publication time.
 */
import "server-only";
import { listAlerts } from "./data";

/** id → position in the alert index (newest removal first). Empty when the index cannot be read. */
export async function eventRank(): Promise<Map<string, number>> {
  try {
    const { items } = await listAlerts();
    return new Map(items.map((a, i) => [a.id, i]));
  } catch {
    return new Map();
  }
}

/** Comparator: publication time descending, then event rank ascending, then the original position. */
export function feedOrder<T>(rank: Map<string, number>, published: (t: T) => number, id: (t: T) => string, pos: Map<T, number>) {
  return (a: T, b: T): number => {
    const d = (published(b) || 0) - (published(a) || 0);
    if (d !== 0) return d;
    const ra = rank.get(id(a)) ?? Number.MAX_SAFE_INTEGER;
    const rb = rank.get(id(b)) ?? Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    return (pos.get(a) ?? 0) - (pos.get(b) ?? 0);
  };
}

/** Reorders the <item> blocks of an RSS document by feedOrder; anything outside the items is left as written. */
export function reorderRssItems(xml: string, rank: Map<string, number>): string {
  const re = /<item>[\s\S]*?<\/item>\n?/g;
  const blocks = xml.match(re);
  if (!blocks || blocks.length < 2) return xml;
  const first = xml.indexOf(blocks[0]);
  const pos = new Map(blocks.map((b, i) => [b, i] as const));
  const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const guid = (b: string) => unescape(/<guid[^>]*>([^<]*)<\/guid>/.exec(b)?.[1] ?? "");
  const pub = (b: string) => Date.parse(/<pubDate>([^<]*)<\/pubDate>/.exec(b)?.[1] ?? "");
  const sorted = [...blocks].sort(feedOrder(rank, pub, guid, pos));
  const rest = xml.replace(re, "");
  return rest.slice(0, first) + sorted.join("") + rest.slice(first);
}
