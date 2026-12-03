/**
 * act/outbox: idempotency by (channel, alert id), write-ahead persistence, attribution and alert link in every
 * payload, secret-free errors. Alerts are SYNTHETIC (helpers.ts); no network: fetch is a local fake.
 */
import { describe, expect, it } from "vitest";
import {
  buildPayload,
  discordSender,
  enabledChannels,
  enqueueAlert,
  feedSender,
  flushOutbox,
  makeSenders,
  outboxSummary,
  telegramSender,
  type Sender,
} from "../../agent/act/outbox";
import { ATTRIBUTION } from "../../agent/constants";
import type { OutboxChannel, OutboxItem } from "../../agent/types";
import { BUFFET_SIG, syntheticAlert } from "./helpers";

const SITE = "https://tripwire.example";
const NOW = "2026-12-05T18:10:00.000Z";
// SYNTHETIC secrets: fake values for tests only.
const FAKE_HOOK = "https://discord.com/api/webhooks/123456/FAKE-hook-token-abcdef";
const FAKE_BOT = "000000:FAKE-bot-token";
const FAKE_CHAT = "-100000000";

describe("channels", () => {
  it("feed always; discord and telegram only when configured", () => {
    expect(enabledChannels({ discordWebhookUrl: null, telegram: { botToken: null, chatId: null } })).toEqual(["feed"]);
    expect(enabledChannels({ discordWebhookUrl: FAKE_HOOK, telegram: { botToken: FAKE_BOT, chatId: null } })).toEqual(["feed", "discord"]);
    expect(enabledChannels({ discordWebhookUrl: FAKE_HOOK, telegram: { botToken: FAKE_BOT, chatId: FAKE_CHAT } })).toEqual(["feed", "discord", "telegram"]);
  });
});

describe("summary line", () => {
  it("counts per channel and names the push channels that are not configured", () => {
    const off = { discordWebhookUrl: null, telegram: { botToken: null, chatId: null } };
    const r = { sent: ["feed:a", "feed:b"], retrying: [], failed: [] };
    expect(outboxSummary(r, off)).toBe("outbox delivered 2 (feed 2), retrying 0, failed 0; not configured: discord, telegram");
    const on = { discordWebhookUrl: FAKE_HOOK, telegram: { botToken: FAKE_BOT, chatId: FAKE_CHAT } };
    const line = outboxSummary({ sent: ["feed:a", "discord:a"], retrying: ["telegram:a"], failed: [] }, on);
    expect(line).toBe("outbox delivered 2 (feed 1, discord 1), retrying 1, failed 0");
    expect(line).not.toContain(FAKE_HOOK);
    expect(outboxSummary({ sent: [], retrying: [], failed: [] }, off)).toBe("outbox delivered 0, retrying 0, failed 0; not configured: discord, telegram");
  });
});

describe("payloads", () => {
  const alert = syntheticAlert({ pool: { ...syntheticAlert().pool, name: "**@everyone** <b>X</b>\nY" } });
  it.each(["feed", "discord", "telegram"] as OutboxChannel[])("%s payload carries attribution and the alert link", (ch) => {
    const p = JSON.stringify(buildPayload(ch, alert, SITE));
    expect(p).toContain(ATTRIBUTION);
    expect(p).toContain(`${SITE}/alert/${BUFFET_SIG}`);
  });

  it("discord payload disables mentions and escapes untrusted markdown", () => {
    const p = buildPayload("discord", alert, SITE);
    expect(p.allowed_mentions).toEqual({ parse: [] });
    expect(p.content).not.toContain("**@everyone**");
    expect(p.content.split("\n").length).toBeGreaterThan(3);
    expect(p.content.endsWith(ATTRIBUTION)).toBe(true);
  });

  it("telegram payload never stores the chat id", () => {
    expect(JSON.stringify(buildPayload("telegram", alert, SITE))).not.toContain("chat_id");
  });
});

describe("enqueue + flush", () => {
  const channels: OutboxChannel[] = ["feed", "discord", "telegram"];

  it("is idempotent by (channel, alert id), including after sending", async () => {
    const alert = syntheticAlert();
    const first = enqueueAlert([], alert, channels, { now: NOW, siteUrl: SITE });
    const added = first.added;
    let outbox = first.outbox;
    expect(added.map((i) => i.id)).toEqual([`feed:${BUFFET_SIG}`, `discord:${BUFFET_SIG}`, `telegram:${BUFFET_SIG}`]);
    const again = enqueueAlert(outbox, alert, channels, { now: NOW, siteUrl: SITE });
    expect(again.added).toEqual([]);
    expect(again.outbox).toHaveLength(3);

    const calls: string[] = [];
    const senders: Partial<Record<OutboxChannel, Sender>> = {
      feed: async (i) => void calls.push(i.id),
      discord: async (i) => void calls.push(i.id),
      telegram: async (i) => void calls.push(i.id),
    };
    const r1 = await flushOutbox(outbox, senders, { now: () => NOW });
    expect(r1.sent).toHaveLength(3);
    outbox = r1.outbox;
    expect(outbox.every((i) => i.state === "sent" && i.sentAt === NOW && i.attempts === 1)).toBe(true);

    // A re-run of the slot: enqueue again and flush again → nothing new is posted.
    const r2 = await flushOutbox(enqueueAlert(outbox, alert, channels, { now: NOW, siteUrl: SITE }).outbox, senders);
    expect(r2.sent).toEqual([]);
    expect(calls).toHaveLength(3);
  });

  it("persists before each send (write-ahead) and after each result", async () => {
    const { outbox } = enqueueAlert([], syntheticAlert(), ["feed"], { now: NOW, siteUrl: SITE });
    const snapshots: OutboxItem[][] = [];
    const persist = (o: OutboxItem[]) => snapshots.push(JSON.parse(JSON.stringify(o)));
    let sawPersistedAttempt = false;
    await flushOutbox(outbox, { feed: async () => void (sawPersistedAttempt = snapshots.length === 1 && snapshots[0][0].attempts === 1) }, { persist });
    expect(sawPersistedAttempt).toBe(true);
    expect(snapshots).toHaveLength(2);
    expect(snapshots[0][0].state).toBe("pending");
    expect(snapshots[1][0].state).toBe("sent");
  });

  it("retries failures, then marks them failed; items without a sender stay pending", async () => {
    let { outbox } = enqueueAlert([], syntheticAlert(), ["feed", "discord"], { now: NOW, siteUrl: SITE });
    const failing: Partial<Record<OutboxChannel, Sender>> = { discord: async () => { throw new Error("discord: HTTP 500"); } };
    for (let i = 1; i <= 3; i++) {
      const r = await flushOutbox(outbox, failing, { maxAttempts: 3 });
      outbox = r.outbox;
      expect(r.skipped).toEqual([`feed:${BUFFET_SIG}`]);
      if (i < 3) expect(r.retrying).toEqual([`discord:${BUFFET_SIG}`]);
      else expect(r.failed).toEqual([`discord:${BUFFET_SIG}`]);
    }
    const d = outbox.find((i) => i.channel === "discord")!;
    expect(d.state).toBe("failed");
    expect(d.attempts).toBe(3);
    expect(d.lastError).toBe("discord: HTTP 500");
    const r = await flushOutbox(outbox, failing, { maxAttempts: 3 });
    expect(r.retrying).toEqual([]);
    expect(outbox.find((i) => i.channel === "feed")!.state).toBe("pending");
  });

  it("feed channel is sent once the alert is covered by a regenerated feed", async () => {
    const { outbox } = enqueueAlert([], syntheticAlert(), ["feed"], { now: NOW, siteUrl: SITE });
    expect((await flushOutbox(outbox, { feed: feedSender(new Set()) })).retrying).toHaveLength(1);
    expect((await flushOutbox(outbox, { feed: feedSender(new Set([BUFFET_SIG])) })).sent).toHaveLength(1);
  });
});

describe("senders (fake fetch, no network)", () => {
  type Req = { url: string; body: unknown };
  const fakeFetch = (reqs: Req[], status = 200, text = "{}") =>
    (async (url: string, init: { body: string }) => {
      reqs.push({ url, body: JSON.parse(init.body) });
      return { ok: status < 300, status, text: async () => text };
    }) as never;

  it("discord posts the stored payload with wait=true", async () => {
    const reqs: Req[] = [];
    const { outbox } = enqueueAlert([], syntheticAlert(), ["discord"], { now: NOW, siteUrl: SITE });
    const r = await flushOutbox(outbox, { discord: discordSender(FAKE_HOOK, fakeFetch(reqs)) });
    expect(r.sent).toHaveLength(1);
    expect(reqs[0].url).toBe(`${FAKE_HOOK}?wait=true`);
    expect(JSON.stringify(reqs[0].body)).toContain(ATTRIBUTION);
  });

  it("telegram adds chat_id at send time and treats ok:false as an error", async () => {
    const reqs: Req[] = [];
    const { outbox } = enqueueAlert([], syntheticAlert(), ["telegram"], { now: NOW, siteUrl: SITE });
    const ok = await flushOutbox(outbox, { telegram: telegramSender(FAKE_BOT, FAKE_CHAT, fakeFetch(reqs, 200, '{"ok":true}')) });
    expect(ok.sent).toHaveLength(1);
    expect((reqs[0].body as { chat_id: string }).chat_id).toBe(FAKE_CHAT);
    expect(JSON.stringify(ok.outbox)).not.toContain(FAKE_CHAT);
    const bad = await flushOutbox(outbox, { telegram: telegramSender(FAKE_BOT, FAKE_CHAT, fakeFetch([], 200, `{"ok":false,"description":"chat ${FAKE_CHAT} not found"}`)) });
    expect(bad.retrying).toHaveLength(1);
    expect(bad.outbox[0].lastError).toMatch(/^telegram:/);
    expect(bad.outbox[0].lastError).not.toContain(FAKE_CHAT);
  });

  it("errors never contain the webhook URL or bot token", async () => {
    const throwing = (async (url: string) => {
      throw new Error(`connect failed to ${url}`);
    }) as never;
    const { outbox } = enqueueAlert([], syntheticAlert(), ["discord", "telegram"], { now: NOW, siteUrl: SITE });
    const r = await flushOutbox(outbox, makeSenders({ discordWebhookUrl: FAKE_HOOK, telegram: { botToken: FAKE_BOT, chatId: FAKE_CHAT } }, { feedCovered: new Set(), fetchImpl: throwing }));
    const dump = JSON.stringify(r.outbox);
    expect(r.retrying).toHaveLength(2);
    expect(dump).not.toContain("FAKE-hook-token");
    expect(dump).not.toContain(FAKE_BOT);
    expect(r.outbox.map((i) => i.lastError)).toEqual(["discord: network error (Error)", "telegram: network error (Error)"]);
  });
});
