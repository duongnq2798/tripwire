/**
 * Public feeds generated from alert files: feed.json (JSON Feed 1.1) and feed.xml (RSS 2.0).
 *
 * Every item text comes from the alert's rendered templates (numbers filled from evidence slots) and ends with
 * the attribution line. Output depends only on the alerts and options (no clock), so regenerating the feed from
 * the same alerts gives byte-identical files.
 */
import { ATTRIBUTION, ATTRIBUTION_URL } from "../constants";
import type { AlertFile } from "../types";
import { DataStore } from "./store";
import { truncateAddress } from "../render/format";

export interface FeedOptions {
  /** Public site base URL (SITE_URL), no trailing slash. Null → relative links. */
  siteUrl: string | null;
  /** Max items (newest first). Default 50. */
  limit?: number;
  title?: string;
}

export const FEED_JSON_REF = "feed.json";
export const FEED_XML_REF = "feed.xml";
const DEFAULT_TITLE = "Tripwire: liquidity removals on PumpSwap and Meteora DAMM v2";
const DESCRIPTION =
  "Scheduled every 15 minutes: liquidity removals verified against the Solana transaction. " +
  "Severity, rules and shares are Tripwire computations, not CoinGecko fields. A removal is not proof of wrongdoing. " +
  ATTRIBUTION +
  ".";

/** Trimmed SITE_URL without trailing slash, or null. */
export function resolveSiteUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = env.SITE_URL?.trim();
  if (!v) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  } catch {
    return null;
  }
  return v.replace(/\/+$/, "");
}

export function alertUrl(siteUrl: string | null, sig: string): string {
  return `${siteUrl ?? ""}/alert/${sig}`;
}

/** Bidi overrides/isolates, zero-width and other invisible format characters (can reverse or hide text). */
const INVISIBLE_RE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g;

/**
 * Untrusted display text (pool names come from CoinGecko token symbols): one line, no control chars, no
 * bidi / zero-width characters, bounded length.
 */
export function safeText(s: string | null | undefined, max = 80): string {
  const t = (s ?? "").replace(INVISIBLE_RE, "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

/**
 * Breaks anything a chat client or feed reader could turn into a link ("https://x" → "https[:]//x",
 * "evil.example" → "evil[.]example"). Numbers are untouched ("757.5 SOL": a digit follows the dot).
 */
export function defangLinks(s: string): string {
  return s.replace(/:\/\//g, "[:]//").replace(/([\p{L}\p{N}_-])\.(?=\p{L}{2,})/gu, "$1[.]");
}

/** Untrusted text for a post or feed title: safeText + defangLinks. */
export function chatSafe(s: string | null | undefined, max = 80): string {
  return defangLinks(safeText(s, max));
}

/**
 * The pool's display label: the alert pack's `pool.name` evidence row when it has one (so the name traces to a
 * receipt), else the truncated pool address, as the headline template does. Never the universe metadata name.
 */
export function poolLabel(a: Pick<AlertFile, "evidence" | "pool">, max = 60): string {
  const row = a.evidence?.rows?.find((r) => r.key === "pool.name" && typeof r.value === "string" && r.value.trim() !== "");
  return row ? chatSafe(String(row.value), max) : truncateAddress(a.pool.address);
}

export function alertTitle(a: AlertFile): string {
  const tags = [a.backfilled ? "backfilled" : null, a.disputed ? "disputed" : null].filter(Boolean);
  return `[${a.severity}] ${poolLabel(a)}: ${chatSafe(a.text.headline.text, 200)}${tags.length ? ` (${tags.join(", ")})` : ""}`;
}

export function alertSummary(a: AlertFile): string {
  return [
    chatSafe(a.text.headline.text, 300),
    defangLinks(a.text.body.text.replace(INVISIBLE_RE, "")),
    `Rules fired (Tripwire computation, not a CoinGecko field): ${a.rulesFired.join(", ") || "none"}.`,
    `Removal tx: https://solscan.io/tx/${a.id}`,
    ATTRIBUTION,
  ].join("\n\n");
}

function newestFirst(alerts: AlertFile[], limit: number): AlertFile[] {
  return [...alerts]
    .sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? 1 : -1))
    .slice(0, limit);
}

/* ---------------- JSON Feed 1.1 ---------------- */

export interface JsonFeed {
  version: "https://jsonfeed.org/version/1.1";
  title: string;
  home_page_url?: string;
  feed_url?: string;
  description: string;
  language: string;
  items: Array<{
    id: string;
    url: string;
    external_url: string;
    title: string;
    content_text: string;
    summary: string;
    date_published: string;
    tags: string[];
    _tripwire: {
      severity: AlertFile["severity"];
      pool: string;
      dex: string;
      remover: string;
      caseId: string;
      rulesFired: string[];
      disputed: boolean;
      backfilled: boolean;
      policyVersion: string;
      alertHash: string;
      attribution: string;
    };
  }>;
  _tripwire: { attribution: string; attributionUrl: string };
}

export function buildJsonFeed(alerts: AlertFile[], opts: FeedOptions): JsonFeed {
  const site = opts.siteUrl;
  const feed: JsonFeed = {
    version: "https://jsonfeed.org/version/1.1",
    title: opts.title ?? DEFAULT_TITLE,
    description: DESCRIPTION,
    language: "en",
    items: newestFirst(alerts, opts.limit ?? 50).map((a) => ({
      id: a.id,
      url: alertUrl(site, a.id),
      external_url: `https://solscan.io/tx/${a.id}`,
      title: alertTitle(a),
      content_text: alertSummary(a),
      summary: chatSafe(a.text.headline.text, 300),
      date_published: new Date(a.createdAt).toISOString(),
      tags: [a.severity, ...a.rulesFired, a.pool.dex],
      _tripwire: {
        severity: a.severity,
        pool: a.pool.address,
        dex: a.pool.dex,
        remover: a.remover,
        caseId: a.caseId,
        rulesFired: [...a.rulesFired],
        disputed: a.disputed,
        backfilled: a.backfilled,
        policyVersion: a.policyVersion,
        alertHash: a.hash,
        attribution: ATTRIBUTION,
      },
    })),
    _tripwire: { attribution: ATTRIBUTION, attributionUrl: ATTRIBUTION_URL },
  };
  if (site) {
    feed.home_page_url = `${site}/`;
    feed.feed_url = `${site}/feed.json`;
  }
  return feed;
}

/* ---------------- RSS 2.0 ---------------- */

export function xmlEscape(s: string): string {
  return (
    s
      // Characters not allowed in XML 1.0.
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;")
  );
}

export function buildRssFeed(alerts: AlertFile[], opts: FeedOptions): string {
  const site = opts.siteUrl;
  const items = newestFirst(alerts, opts.limit ?? 50);
  const link = site ? `${site}/` : "/";
  const lastBuild = items.length ? new Date(items[0].createdAt).toUTCString() : null;
  const lines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">`,
    `<channel>`,
    `<title>${xmlEscape(opts.title ?? DEFAULT_TITLE)}</title>`,
    `<link>${xmlEscape(link)}</link>`,
    `<description>${xmlEscape(DESCRIPTION)}</description>`,
    `<language>en</language>`,
    `<copyright>${xmlEscape(`${ATTRIBUTION} (${ATTRIBUTION_URL})`)}</copyright>`,
  ];
  if (site) lines.push(`<atom:link href="${xmlEscape(`${site}/feed.xml`)}" rel="self" type="application/rss+xml"/>`);
  if (lastBuild) lines.push(`<lastBuildDate>${lastBuild}</lastBuildDate>`);
  for (const a of items) {
    lines.push(
      `<item>`,
      `<title>${xmlEscape(alertTitle(a))}</title>`,
      `<link>${xmlEscape(alertUrl(site, a.id))}</link>`,
      `<guid isPermaLink="false">${xmlEscape(a.id)}</guid>`,
      `<pubDate>${new Date(a.createdAt).toUTCString()}</pubDate>`,
      `<category>${xmlEscape(a.severity)}</category>`,
      ...a.rulesFired.map((r) => `<category>${xmlEscape(r)}</category>`),
      `<description>${xmlEscape(alertSummary(a))}</description>`,
      `</item>`,
    );
  }
  lines.push(`</channel>`, `</rss>`, ``);
  return lines.join("\n");
}

/* ---------------- Writing ---------------- */

/**
 * Regenerates DATA_DIR/feed.json and DATA_DIR/feed.xml from every alert on disk.
 * Returns the ids of the items in the feed (`included`, newest `limit`) and of every alert the feed was
 * generated from (`covered`). The outbox "feed" channel counts as sent once its alert is `covered`.
 */
export function writeFeeds(store: DataStore, opts: FeedOptions): { included: Set<string>; covered: Set<string>; refs: string[] } {
  const alerts = store.listAlerts();
  const json = buildJsonFeed(alerts, opts);
  store.writeJson(FEED_JSON_REF, json);
  store.writeText(FEED_XML_REF, buildRssFeed(alerts, opts));
  return {
    included: new Set(json.items.map((i) => i.id)),
    covered: new Set(alerts.map((a) => a.id)),
    refs: [FEED_JSON_REF, FEED_XML_REF],
  };
}
