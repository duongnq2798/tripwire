/**
 * /feed.xml: the agent's RSS 2.0 feed (feed.xml on the data branch), served as application/rss+xml.
 * Site-relative <link> values (written when the agent runs without SITE_URL) are made absolute, and a self link
 * is added when missing. Items published by the same run are ordered by event time, newest removal first.
 * Nothing else is changed. Data by CoinGecko API.
 */
import { originOf } from "@/lib/actions";
import { readLiveText } from "@/lib/data";
import { eventRank, reorderRssItems } from "@/lib/feed-order";
import { ATTRIBUTION } from "@/lib/site";

const HEADERS = {
  "access-control-allow-origin": "*",
  "x-data-attribution": ATTRIBUTION,
  "x-content-type-options": "nosniff",
};

const xmlAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export async function GET(req: Request) {
  const origin = originOf(req);
  let text: string | null;
  try {
    text = await readLiveText("feed.xml");
  } catch {
    return new Response("Data source unreachable\n", { status: 502, headers: { ...HEADERS, "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }
  if (text === null) return new Response("No feed yet\n", { status: 404, headers: { ...HEADERS, "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=60" } });

  let xml = reorderRssItems(text, await eventRank());
  xml = xml.replace(/<link>\/([^<]*)<\/link>/g, (_m, rest: string) => `<link>${xmlAttr(origin)}/${rest}</link>`);
  if (!xml.includes('rel="self"')) {
    xml = xml.replace(/<channel>\n?/, (m) => `${m}<atom:link href="${xmlAttr(origin)}/feed.xml" rel="self" type="application/rss+xml"/>\n`);
  }
  return new Response(xml, { headers: { ...HEADERS, "content-type": "application/rss+xml; charset=utf-8", "cache-control": "public, max-age=60, s-maxage=60" } });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: { ...HEADERS, "access-control-allow-methods": "GET,OPTIONS" } });
}
