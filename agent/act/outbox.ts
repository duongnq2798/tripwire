/**
 * Write-ahead outbox: one item per (channel, alert id), `pending → sent` (or `failed` after maxAttempts).
 *
 *  - Idempotent: enqueueing an alert twice adds nothing; a `sent` item is never sent again. A re-run of a slot
 *    therefore never double-posts.
 *  - Write-ahead: `flushOutbox` persists the outbox (via `persist`) before each send (attempt recorded) and
 *    after it (sent / error). A crash in the window between a successful POST and the second persist can
 *    re-send that one item on the next run (at-least-once); nothing else can.
 *  - Channels: feed (always), discord (DISCORD_WEBHOOK_URL), telegram (TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID).
 *  - Every payload carries "Data by CoinGecko API" and a link to the alert page (SITE_URL).
 *  - Webhook URLs, bot tokens and chat ids are never stored in payloads, errors or logs.
 */
import { ATTRIBUTION } from "../constants";
import type { AlertFile, Iso, OutboxChannel, OutboxItem } from "../types";
import { alertUrl, chatSafe, poolLabel, safeText } from "./feeds";

export interface OutboxConfig {
  discordWebhookUrl: string | null;
  telegram: { botToken: string | null; chatId: string | null };
}

export const DEFAULT_MAX_ATTEMPTS = 5;
const COMPUTATION_NOTE = "Severity and rules are Tripwire computations, not CoinGecko fields.";

export function enabledChannels(cfg: OutboxConfig): OutboxChannel[] {
  const ch: OutboxChannel[] = ["feed"];
  if (cfg.discordWebhookUrl) ch.push("discord");
  if (cfg.telegram.botToken && cfg.telegram.chatId) ch.push("telegram");
  return ch;
}

export function outboxId(channel: OutboxChannel, alertId: string): string {
  return `${channel}:${alertId}`;
}

/* ======================================================================
 * Payloads
 * ==================================================================== */

export interface FeedPayload {
  alertId: string;
  url: string;
  attribution: typeof ATTRIBUTION;
}
export interface DiscordPayload {
  content: string;
  allowed_mentions: { parse: never[] };
  username: string;
}
/** chat_id is added at send time so it is never stored. */
export interface TelegramPayload {
  text: string;
  disable_web_page_preview: boolean;
}

/**
 * Escapes Discord markdown in untrusted text, including masked links ([text](url)), <autolinks> and @
 * (mentions are also disabled by allowed_mentions). Links are defanged before this (chatSafe / poolLabel).
 */
export function escapeDiscordMarkdown(s: string): string {
  return s.replace(/([\\*_~`|>#[\]()<@])/g, "\\$1");
}

/** Plain-text lines shared by Discord and Telegram. Numbers appear only via the alert's rendered (slot-filled) text. */
function messageLines(alert: AlertFile, siteUrl: string | null, poolName: string): string[] {
  const tags = [alert.backfilled ? "backfilled" : null, alert.disputed ? "disputed" : null].filter(Boolean);
  return [
    `[${alert.severity}] ${poolName}${tags.length ? ` (${tags.join(", ")})` : ""}`,
    chatSafe(alert.text.headline.text, 400),
    `Alert and receipts: ${alertUrl(siteUrl, alert.id)}`,
    COMPUTATION_NOTE,
    ATTRIBUTION,
  ];
}

export function buildPayload(channel: "feed", alert: AlertFile, siteUrl: string | null): FeedPayload;
export function buildPayload(channel: "discord", alert: AlertFile, siteUrl: string | null): DiscordPayload;
export function buildPayload(channel: "telegram", alert: AlertFile, siteUrl: string | null): TelegramPayload;
export function buildPayload(channel: OutboxChannel, alert: AlertFile, siteUrl: string | null): FeedPayload | DiscordPayload | TelegramPayload;
export function buildPayload(channel: OutboxChannel, alert: AlertFile, siteUrl: string | null): FeedPayload | DiscordPayload | TelegramPayload {
  // The pool label traces to the pack's pool.name row, else it is the truncated address; links are defanged.
  const name = poolLabel(alert);
  switch (channel) {
    case "feed":
      return { alertId: alert.id, url: alertUrl(siteUrl, alert.id), attribution: ATTRIBUTION };
    case "discord": {
      const lines = messageLines(alert, siteUrl, escapeDiscordMarkdown(name));
      lines[0] = `**${lines[0]}**`;
      lines[1] = escapeDiscordMarkdown(lines[1]);
      return { content: clip(lines.join("\n"), 2000), allowed_mentions: { parse: [] }, username: "Tripwire" };
    }
    case "telegram":
      return { text: clip(messageLines(alert, siteUrl, name).join("\n"), 4096), disable_web_page_preview: true };
  }
}

/** Keeps the last line (attribution) when clipping. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const tail = "\n" + ATTRIBUTION;
  return text.slice(0, max - tail.length - 1) + "…" + tail;
}

/* ======================================================================
 * Enqueue
 * ==================================================================== */

/**
 * Adds one pending item per channel for the alert, unless an item with the same (channel, alert id) already
 * exists in any state. Returns a new array; the input is not mutated.
 */
export function enqueueAlert(
  outbox: OutboxItem[],
  alert: AlertFile,
  channels: OutboxChannel[],
  opts: { now: Iso; siteUrl: string | null },
): { outbox: OutboxItem[]; added: OutboxItem[] } {
  const next = outbox.map((i) => ({ ...i }));
  const ids = new Set(next.map((i) => i.id));
  const added: OutboxItem[] = [];
  for (const channel of channels) {
    const id = outboxId(channel, alert.id);
    if (ids.has(id)) continue;
    const item: OutboxItem = {
      id,
      channel,
      alertId: alert.id,
      slot: alert.slot,
      state: "pending",
      attempts: 0,
      createdAt: opts.now,
      sentAt: null,
      lastError: null,
      payload: buildPayload(channel, alert, opts.siteUrl),
    };
    next.push(item);
    ids.add(id);
    added.push(item);
  }
  return { outbox: next, added };
}

/* ======================================================================
 * Senders
 * ==================================================================== */

export type Sender = (item: OutboxItem) => Promise<void>;
type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** Removes every occurrence of each secret from a message. */
export function scrub(message: string, secrets: Array<string | null | undefined>): string {
  let m = message;
  for (const s of secrets) if (s && s.length >= 4) m = m.split(s).join("[redacted]");
  return m.replace(/https?:\/\/\S+/g, "[url]");
}

async function postJson(fetchImpl: FetchLike, url: string, body: unknown, label: string, secrets: string[]): Promise<string> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text().catch(() => "");
    if (!res.ok) throw new Error(`${label}: HTTP ${res.status}`);
    return text;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.startsWith(`${label}:`)) throw new Error(scrub(msg, secrets));
    throw new Error(scrub(`${label}: network error (${e instanceof Error ? e.name : "unknown"})`, secrets));
  } finally {
    clearTimeout(t);
  }
}

export function discordSender(webhookUrl: string, fetchImpl: FetchLike = fetch as unknown as FetchLike): Sender {
  return async (item) => {
    const u = new URL(webhookUrl);
    u.searchParams.set("wait", "true");
    await postJson(fetchImpl, u.toString(), item.payload, "discord", [webhookUrl, u.pathname]);
  };
}

export function telegramSender(botToken: string, chatId: string, fetchImpl: FetchLike = fetch as unknown as FetchLike): Sender {
  return async (item) => {
    const body = { ...(item.payload as TelegramPayload), chat_id: chatId };
    const text = await postJson(fetchImpl, `https://api.telegram.org/bot${botToken}/sendMessage`, body, "telegram", [botToken, chatId]);
    try {
      const j = JSON.parse(text) as { ok?: boolean; description?: string };
      if (j.ok === false) throw new Error(scrub(`telegram: ${safeText(j.description ?? "not ok", 200)}`, [botToken, chatId]));
    } catch (e) {
      if (e instanceof SyntaxError) return; // non-JSON 2xx: treat as sent
      throw e;
    }
  };
}

/** The feed channel is "sent" once the alert is in a regenerated feed (see feeds.writeFeeds().covered). */
export function feedSender(covered: Set<string>): Sender {
  return async (item) => {
    if (!covered.has(item.alertId)) throw new Error("feed: alert not in the regenerated feed yet");
  };
}

export function makeSenders(cfg: OutboxConfig, opts: { feedCovered: Set<string>; fetchImpl?: FetchLike }): Partial<Record<OutboxChannel, Sender>> {
  const s: Partial<Record<OutboxChannel, Sender>> = { feed: feedSender(opts.feedCovered) };
  if (cfg.discordWebhookUrl) s.discord = discordSender(cfg.discordWebhookUrl, opts.fetchImpl);
  if (cfg.telegram.botToken && cfg.telegram.chatId) s.telegram = telegramSender(cfg.telegram.botToken, cfg.telegram.chatId, opts.fetchImpl);
  return s;
}

/**
 * One log line for a flush, counted per channel. The feed channel counts as delivered once the alert is in
 * feed.json/feed.xml, so the line names it and says which push channels are not configured: "delivered 5
 * (feed 5)" must not read as five posts to Discord or Telegram.
 */
export function outboxSummary(r: Pick<FlushResult, "sent" | "retrying" | "failed">, cfg: OutboxConfig): string {
  const by = new Map<string, number>();
  for (const id of r.sent) {
    const ch = id.slice(0, id.indexOf(":"));
    by.set(ch, (by.get(ch) ?? 0) + 1);
  }
  const perChannel = [...by].map(([ch, n]) => `${ch} ${n}`).join(", ");
  const off = [cfg.discordWebhookUrl ? null : "discord", cfg.telegram.botToken && cfg.telegram.chatId ? null : "telegram"].filter((c): c is string => c !== null);
  return (
    `outbox delivered ${r.sent.length}${perChannel ? ` (${perChannel})` : ""}, retrying ${r.retrying.length}, failed ${r.failed.length}` +
    (off.length ? `; not configured: ${off.join(", ")}` : "")
  );
}

/* ======================================================================
 * Flush
 * ==================================================================== */

export interface FlushResult {
  outbox: OutboxItem[];
  sent: string[];
  failed: string[];
  /** Pending items whose channel has no sender this run (left pending). */
  skipped: string[];
  /** Items that errored and stay pending for the next run. */
  retrying: string[];
}

/**
 * Sends every `pending` item once, in order. `sent` and `failed` items are never touched.
 * `persist` is called with the whole outbox before each send and after each result (write-ahead).
 */
export async function flushOutbox(
  outbox: OutboxItem[],
  senders: Partial<Record<OutboxChannel, Sender>>,
  opts: { now?: () => Iso; maxAttempts?: number; persist?: (outbox: OutboxItem[]) => void } = {},
): Promise<FlushResult> {
  const now = opts.now ?? (() => new Date().toISOString());
  const maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const persist = opts.persist ?? (() => {});
  const items = outbox.map((i) => ({ ...i }));
  const res: FlushResult = { outbox: items, sent: [], failed: [], skipped: [], retrying: [] };

  for (const item of items) {
    if (item.state !== "pending") continue;
    const send = senders[item.channel];
    if (!send) {
      res.skipped.push(item.id);
      continue;
    }
    item.attempts += 1;
    persist(items);
    try {
      await send(item);
      item.state = "sent";
      item.sentAt = now();
      item.lastError = null;
      res.sent.push(item.id);
    } catch (e) {
      item.lastError = e instanceof Error ? e.message : String(e);
      if (item.attempts >= maxAttempts) {
        item.state = "failed";
        res.failed.push(item.id);
      } else {
        res.retrying.push(item.id);
      }
    }
    persist(items);
  }
  return res;
}
