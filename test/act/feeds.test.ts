/**
 * act/feeds: JSON Feed 1.1 and RSS 2.0 from alert files. Alerts are SYNTHETIC (helpers.ts).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildJsonFeed, buildRssFeed, resolveSiteUrl, writeFeeds } from "../../agent/act/feeds";
import { DataStore } from "../../agent/act/store";
import { ATTRIBUTION } from "../../agent/constants";
import { BUFFET_SIG, syntheticAlert, tempDataDir } from "./helpers";

const SITE = "https://tripwire.example";
const older = syntheticAlert();
/** SYNTHETIC pack with only a pool.name row: the feed title takes the name from the pack, never pool metadata. */
const nameRowPack = (name: string) => ({ ...older.evidence, rows: [{ id: "e1", key: "pool.name", label: "Pool name (SYNTHETIC)", value: name, unit: "text" as const, kind: "observed" as const, source: "coingecko" as const, request: null, jsonPointer: null, fetchedAt: null, bodySha256: null, bodyRef: null }] });
const newer = syntheticAlert({ id: "4".repeat(87), createdAt: "2026-12-03T00:00:00.000Z", severity: "NOTICE", evidence: nameRowPack(`A&B <"x"> ${String.fromCharCode(1)}`) });

describe("JSON Feed 1.1", () => {
  it("has the 1.1 shape, newest first, links and attribution on every item", () => {
    const f = buildJsonFeed([older, newer], { siteUrl: SITE });
    expect(f.version).toBe("https://jsonfeed.org/version/1.1");
    expect(f.feed_url).toBe(`${SITE}/feed.json`);
    expect(f.description).toContain(ATTRIBUTION);
    expect(f.items.map((i) => i.id)).toEqual([newer.id, BUFFET_SIG]);
    for (const i of f.items) {
      expect(i.url).toBe(`${SITE}/alert/${i.id}`);
      expect(i.content_text).toContain(ATTRIBUTION);
      expect(i._tripwire.attribution).toBe(ATTRIBUTION);
      expect(new Date(i.date_published).toISOString()).toBe(i.date_published);
    }
    expect(f.items[1].title).toContain("[CRITICAL]");
    expect(f.items[1].title).toContain("backfilled");
  });

  it("is deterministic and respects limit", () => {
    expect(JSON.stringify(buildJsonFeed([older, newer], { siteUrl: SITE }))).toBe(JSON.stringify(buildJsonFeed([newer, older], { siteUrl: SITE })));
    expect(buildJsonFeed([older, newer], { siteUrl: SITE, limit: 1 }).items).toHaveLength(1);
  });
});

describe("RSS 2.0", () => {
  it("is escaped XML with one item per alert and attribution", () => {
    const xml = buildRssFeed([older, newer], { siteUrl: SITE });
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"')).toBe(true);
    expect(xml.match(/<item>/g)).toHaveLength(2);
    expect(xml).toContain(`<guid isPermaLink="false">${BUFFET_SIG}</guid>`);
    expect(xml).toContain(`<link>${SITE}/alert/${BUFFET_SIG}</link>`);
    expect(xml).toContain("A&amp;B &lt;&quot;x&quot;&gt;");
    expect(xml).not.toContain("\u0001");
    expect(xml).toContain(ATTRIBUTION);
    expect(xml).toContain(`<lastBuildDate>${new Date(newer.createdAt).toUTCString()}</lastBuildDate>`);
  });
});

describe("writeFeeds", () => {
  it("writes feed.json and feed.xml from stored alerts and reports covered ids", () => {
    const store = new DataStore(tempDataDir());
    store.writeAlert(older);
    const r = writeFeeds(store, { siteUrl: null });
    expect([...r.covered]).toEqual([BUFFET_SIG]);
    const json = JSON.parse(readFileSync(path.join(store.dir, "feed.json"), "utf8"));
    expect(json.items[0].url).toBe(`/alert/${BUFFET_SIG}`);
    expect(readFileSync(path.join(store.dir, "feed.xml"), "utf8")).toContain("<rss");
  });

  it("resolveSiteUrl trims and validates", () => {
    expect(resolveSiteUrl({ SITE_URL: " https://x.example/ " } as unknown as NodeJS.ProcessEnv)).toBe("https://x.example");
    expect(resolveSiteUrl({ SITE_URL: "javascript:alert(1)" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(resolveSiteUrl({} as unknown as NodeJS.ProcessEnv)).toBeNull();
  });
});
