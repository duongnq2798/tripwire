/**
 * /feed.json: the agent's JSON Feed 1.1 (feed.json on the data branch), served with its media type.
 * The agent writes site-relative links when it runs without SITE_URL; they are made absolute here (feed readers
 * need absolute URLs). Items published by the same run are ordered by event time, newest removal first (the agent
 * breaks those ties by signature). Nothing else is changed. Data by CoinGecko API.
 */
import { absolute, originOf } from "@/lib/actions";
import { readLiveText } from "@/lib/data";
import { eventRank, feedOrder } from "@/lib/feed-order";
import { ATTRIBUTION } from "@/lib/site";

const HEADERS = {
  "access-control-allow-origin": "*",
  "x-data-attribution": ATTRIBUTION,
  "x-content-type-options": "nosniff",
};

export async function GET(req: Request) {
  const origin = originOf(req);
  let text: string | null;
  try {
    text = await readLiveText("feed.json");
  } catch {
    return new Response(JSON.stringify({ error: "data-unreachable", attribution: ATTRIBUTION }), { status: 502, headers: { ...HEADERS, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  }
  if (text === null) {
    return new Response(JSON.stringify({ error: "no feed yet", attribution: ATTRIBUTION }), { status: 404, headers: { ...HEADERS, "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=60" } });
  }
  const rank = await eventRank();
  let body: string;
  try {
    const feed = JSON.parse(text) as { home_page_url?: string; feed_url?: string; items?: Array<{ id?: string; url?: string; date_published?: string }> };
    if (Array.isArray(feed.items) && feed.items.length > 1) {
      const pos = new Map(feed.items.map((it, i) => [it, i] as const));
      feed.items.sort(feedOrder(rank, (it) => Date.parse(it.date_published ?? ""), (it) => String(it.id ?? ""), pos));
    }
    feed.home_page_url = absolute(origin, feed.home_page_url ?? "/");
    feed.feed_url = absolute(origin, feed.feed_url ?? "/feed.json");
    for (const it of feed.items ?? []) if (typeof it.url === "string") it.url = absolute(origin, it.url);
    body = JSON.stringify(feed, null, 2);
  } catch {
    return new Response(JSON.stringify({ error: "corrupt feed", attribution: ATTRIBUTION }), { status: 502, headers: { ...HEADERS, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  }
  return new Response(body, { headers: { ...HEADERS, "content-type": "application/feed+json; charset=utf-8", "cache-control": "public, max-age=60, s-maxage=60" } });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: { ...HEADERS, "access-control-allow-methods": "GET,OPTIONS" } });
}
