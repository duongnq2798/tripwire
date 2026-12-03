/**
 * Site-side display rules from the review: newest-first means event time, one set of rule names, the headline
 * share's receipt label, timestamps inside agent text, and feed items published together.
 */
import { describe, expect, it, vi } from "vitest";
import { RULE_TITLE, ruleListText } from "../../src/lib/rules";
import { rowLabel } from "../../src/lib/receipts";
import { humanizeIsoInText, lastIsoInText } from "../../src/lib/time";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheLife: () => {} }));
const { byEventDesc } = await import("../../src/lib/data");
const { feedOrder, reorderRssItems } = await import("../../src/lib/feed-order");

describe("alert order", () => {
  it("sorts by event time, newest first, not by the run's write time", () => {
    const e = (id: string, eventAt: string) => ({ id, eventAt, createdAt: "2026-12-03T04:48:19.884Z" }) as Parameters<typeof byEventDesc>[0];
    const items = [e("24W1", "2026-12-03T04:24:41Z"), e("2fhH", "2026-12-03T04:42:53Z"), e("4rdL", "2026-12-03T04:31:09Z"), e("aaaa", "2026-12-02T20:49:58Z")];
    expect(items.sort(byEventDesc).map((x) => x.id)).toEqual(["2fhH", "4rdL", "24W1", "aaaa"]);
  });

  it("orders feed items published together by event rank and keeps RSS outside the items", () => {
    const rank = new Map([["b", 0], ["a", 1]]);
    const xml = `<rss><channel><title>t</title>\n<item><guid>a</guid><pubDate>Thu, 03 Dec 2026 04:48:19 GMT</pubDate></item>\n<item><guid>b</guid><pubDate>Thu, 03 Dec 2026 04:48:19 GMT</pubDate></item>\n<item><guid>c</guid><pubDate>Thu, 03 Dec 2026 04:12:38 GMT</pubDate></item>\n</channel></rss>`;
    const out = reorderRssItems(xml, rank);
    expect([...out.matchAll(/<guid>(\w)<\/guid>/g)].map((m) => m[1])).toEqual(["b", "a", "c"]);
    expect(out.startsWith("<rss><channel><title>t</title>\n<item>")).toBe(true);
    expect(out.endsWith("</channel></rss>")).toBe(true);
    const items = [{ id: "a", t: 2 }, { id: "c", t: 1 }, { id: "b", t: 2 }];
    const pos = new Map(items.map((x, i) => [x, i] as const));
    expect(items.sort(feedOrder(rank, (x) => x.t, (x) => x.id, pos)).map((x) => x.id)).toEqual(["b", "a", "c"]);
  });
});

describe("rule names", () => {
  it("uses the published vocabulary, never 'verified' or 'drain'", () => {
    for (const t of Object.values(RULE_TITLE)) expect(t).not.toMatch(/verified|drain|pull|rug|scam/i);
    expect(RULE_TITLE.V).toBe("Confirmed on Solana");
  });
  it("rewrites the agent's internal rule names in a rule list", () => {
    expect(ruleListText("R1 PULL, R2 DRAIN, R3 REPEAT REMOVER")).toBe("R1 a large share removed, R2 most of the pool withdrawn, R3 the same address again");
    expect(ruleListText("R4 REMOVE + SELL")).toBe("R4 the remover later sold");
  });
});

describe("text display", () => {
  it("upper-cases the quote symbol in the headline share's label only", () => {
    expect(rowLabel("Share of the pre-event sol vault removed")).toBe("Share of the pre-event SOL vault removed");
    expect(rowLabel("Share of the pre-event base token vault removed")).toBe("Share of the pre-event base token vault removed");
    expect(rowLabel("Quote amount removed (CoinGecko, SOL)")).toBe("Quote amount removed (CoinGecko, SOL)");
  });
  it("formats ISO timestamps inside agent text and finds the latest one", () => {
    const t = "window still open until 2026-12-03T05:31:09.000Z";
    expect(humanizeIsoInText(t)).toBe("window still open until 3 Dec, 05:31 UTC");
    expect(lastIsoInText(t)).toBe(Date.parse("2026-12-03T05:31:09.000Z"));
    expect(lastIsoInText("no time here")).toBeNull();
  });
});

describe("canonical domain", () => {
  it("prefers SITE_URL, then the canonical domain on Vercel, never the default *.vercel.app project domain", async () => {
    const { publicOrigin, CANONICAL_SITE_URL } = await import("../../src/lib/site");
    expect(CANONICAL_SITE_URL).toBe("https://tripwire-sol.vercel.app");
    expect(publicOrigin({ SITE_URL: "https://tripwire-sol.vercel.app/", VERCEL_PROJECT_PRODUCTION_URL: "tripwire-omega-beryl.vercel.app" })).toBe("https://tripwire-sol.vercel.app");
    expect(publicOrigin({ VERCEL: "1", VERCEL_PROJECT_PRODUCTION_URL: "tripwire-omega-beryl.vercel.app" })).toBe(CANONICAL_SITE_URL);
    expect(publicOrigin({ SITE_URL: "not a url" , VERCEL_ENV: "preview" })).toBe(CANONICAL_SITE_URL);
    expect(publicOrigin({})).toBeNull();
  });
});
