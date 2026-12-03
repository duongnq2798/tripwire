/**
 * The runner end to end, offline: a full cycle over the RECORDED fixtures (real responses, no network, no keys),
 * then the same slot again (re-run), publish, replay, verify-chain and the watchdog. Nothing here is synthetic
 * except the clock values passed in (labelled) and the FAILED run's error.
 */
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DataStore, verifyChain } from "../../agent/act/store";
import { loadPolicyV1 } from "../../agent/policy/policy";
import { CoinGeckoSource } from "../../agent/sources/coingecko";
import { SolanaRpcSource } from "../../agent/sources/rpc";
import { FixtureStore, fixtureCgTransport, fixtureRpcTransport } from "../../agent/sources/fixtures";
import { FIXTURES_NOW, fixturePinned } from "../../agent/fixtures-mode";
import { publish, runCycle, writeFailedRun, type RunCycleOptions } from "../../agent/run";
import { scheduledSlot, slotsBetween } from "../../agent/schedule";
import { replaySlot } from "../../agent/replay";
import { checkWatchdog } from "../../agent/watchdog";
import { checkFilled } from "../../agent/render/numberlock";
import { slotValues } from "../../agent/render/templates";
import type { AlertFile, OutboxItem } from "../../agent/types";

const TMP = path.join(__dirname, "..", "..", ".data", "test-tmp", `run-${process.pid}`);
const fixtures = FixtureStore.load();
const policy = loadPolicyV1();

function options(store: DataStore, startedAt = new Date()): RunCycleOptions {
  const { slot, scheduledAt } = scheduledSlot(new Date(FIXTURES_NOW));
  return {
    store,
    deps: {
      cg: new CoinGeckoSource({ transport: fixtureCgTransport(fixtures), maxCalls: 150 }),
      rpc: new SolanaRpcSource({ transport: fixtureRpcTransport(fixtures), retries: 0 }),
      fixtureStore: fixtures,
    },
    policy,
    startedAt,
    slot,
    scheduledAt,
    now: FIXTURES_NOW,
    trigger: "fixtures",
    fixtures: true,
    pinned: fixturePinned(fixtures),
    universePages: 0,
    narrator: { apiKey: null, maxAlertsPerRun: 0 },
    outbox: { discordWebhookUrl: null, telegram: { botToken: null, chatId: null } },
    siteUrl: null,
  };
}

describe("schedule", () => {
  it("maps a start time to the latest 7/22/37/52 slot", () => {
    expect(scheduledSlot(new Date("2026-12-03T04:06:15Z")).slot).toBe("2026-12-03T03:52");
    expect(scheduledSlot(new Date("2026-12-03T04:07:00Z")).slot).toBe("2026-12-03T04:07");
    expect(scheduledSlot(new Date("2026-12-03T04:59:59Z")).slot).toBe("2026-12-03T04:52");
    expect(scheduledSlot(new Date("2026-12-04T00:03:00Z"))).toEqual({ slot: "2026-12-03T23:52", scheduledAt: "2026-12-03T23:52:00.000Z" });
  });
  it("lists the scheduled slots after a slot", () => {
    expect(slotsBetween("2026-12-03T03:52", new Date("2026-12-03T04:40:00Z"))).toEqual(["2026-12-03T04:07", "2026-12-03T04:22", "2026-12-03T04:37"]);
    expect(slotsBetween("2026-12-03T03:52", new Date("2026-12-03T04:00:00Z"))).toEqual([]);
  });
});

describe("runCycle over the recorded fixtures", () => {
  let store: DataStore;
  let firstAlerts: string[];

  beforeAll(() => {
    rmSync(TMP, { recursive: true, force: true });
    mkdirSync(TMP, { recursive: true });
    store = new DataStore(TMP);
  });
  afterAll(() => rmSync(TMP, { recursive: true, force: true }));

  it("runs one cycle: verifies, decides and writes alerts, run file and state", async () => {
    const res = await runCycle(options(store));
    const run = res.run;
    expect(run.status).toBe("OK");
    expect(run.slot).toBe("2026-12-03T03:37");
    expect(run.pools.universeSize).toBe(5);
    expect(run.stats).toMatchObject({ verified: 6, unverified: 0, pending: 0, findings: 6, alerts: 5 });
    const bySig = Object.fromEntries(run.findings.map((f) => [f.txSig.slice(0, 8), f]));
    expect(bySig["2mnybb1M"]).toMatchObject({ severity: "CRITICAL", alert: true, backfilled: true }); // BUFFET drain
    expect(bySig["3tFSu3WV"]).toMatchObject({ severity: null, alert: false }); // ZOTH 23.5%: tracked only
    expect(bySig["gXZD1Rqj"].rulesFired).toEqual(expect.arrayContaining(["R1", "R2", "R3"])); // ZOTH repeat remover
    expect(bySig["4NM4QXgR"]).toMatchObject({ disputed: true, severity: "CRITICAL" }); // TIT D0
    expect(bySig["2D5ddaVe"]).toMatchObject({ severity: "CRITICAL" }); // DAMM v2
    firstAlerts = [...run.alerts].sort();
    expect(firstAlerts).toHaveLength(5);
    expect(verifyChain(TMP).ok).toBe(true);
    // The cursors moved only now, with the state written after the run file.
    expect(Object.keys(store.loadState().cursors)).toHaveLength(5);
  });

  it("writes alerts whose every number is an evidence slot and whose stored bodies match their receipts", () => {
    const a = store.readAlert(firstAlerts.find((s) => s.startsWith("2mnybb1M"))!) as AlertFile;
    expect(a.text.body.text).toContain("Data by CoinGecko API");
    const values = slotValues(a.evidence);
    expect(checkFilled(a.text.body.source, a.text.body.text, values).ok).toBe(true);
    expect(checkFilled(a.text.headline.source, a.text.headline.text, values).ok).toBe(true);
    for (const r of a.evidence.rows.filter((x) => x.kind === "observed" && x.bodyRef?.startsWith("evidence/"))) {
      const body = store.readJson<{ bodySha256: string; fetchedAt: string }>(r.bodyRef!);
      expect(body, r.bodyRef!).not.toBeNull();
      expect(body!.bodySha256).toBe(r.bodySha256);
      expect(body!.fetchedAt).toBe(r.fetchedAt);
    }
    const share = a.evidence.rows.find((r) => r.key === "sharePct")!;
    expect(share.value as number).toBeGreaterThan(99.9999);
  });

  it("replays the slot with 0 diffs", () => {
    const res = replaySlot(store, "2026-12-03T03:37");
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ findings: 6, reproduced: 6, diffs: [], stateNextChecked: true });
  });

  it("publishes once: feed, outbox sent, anchor not configured", async () => {
    const p = await publish({ store, outbox: { discordWebhookUrl: null, telegram: { botToken: null, chatId: null } }, siteUrl: null, agentKeypair: null, anchorRpc: null });
    expect(p.feedItems).toBe(5);
    expect(p.outbox.sent).toHaveLength(5);
    expect(p.anchor).toEqual([{ slot: "2026-12-03T03:37", status: "not-configured", sig: null, lastError: null }]);
    expect(verifyChain(TMP).ok).toBe(true);
  });

  it("a re-run of the same slot creates no duplicate alert or outbox item and keeps the first attempt", async () => {
    const before = store.loadState().outbox as OutboxItem[];
    const res = await runCycle(options(store));
    expect(res.run.attempt).toBe(2);
    expect(res.run.findings).toEqual([]);
    expect(res.alertsWritten).toEqual([]);
    expect(res.run.rerunOf?.[0]).toMatchObject({ attempt: 1, ref: "runs/2026-12-03/0337.r1.json" });
    expect([...res.run.rerunOf![0].alerts].sort()).toEqual(firstAlerts);
    const after = store.loadState().outbox;
    expect(after.map((i) => i.id).sort()).toEqual(before.map((i) => i.id).sort());
    expect(new Set(after.map((i) => i.id)).size).toBe(after.length);
    const p = await publish({ store, outbox: { discordWebhookUrl: null, telegram: { botToken: null, chatId: null } }, siteUrl: null, agentKeypair: null, anchorRpc: null });
    expect(p.outbox.sent).toEqual([]);
    expect(store.listAlerts()).toHaveLength(5);
    // Both attempts replay.
    const rp = replaySlot(store, "2026-12-03T03:37");
    expect(rp.map((r) => [r.attempt, r.reproduced, r.diffs.length])).toEqual([
      [1, 6, 0],
      [2, 0, 0],
    ]);
    expect(verifyChain(TMP).ok).toBe(true);
  });

  it("a crashed run still leaves a FAILED record that keeps the chain valid", () => {
    const run = writeFailedRun({
      store,
      slot: "2026-12-03T03:52",
      scheduledAt: "2026-12-03T03:52:00.000Z",
      startedAt: new Date("2026-12-03T03:53:00Z"), // synthetic clock
      now: "2026-12-03T03:53:00.000Z",
      trigger: "fixtures",
      policy,
      error: new Error("synthetic failure"),
    });
    expect(run.status).toBe("FAILED");
    expect(verifyChain(TMP).ok).toBe(true);
    expect(replaySlot(store, "2026-12-03T03:52")[0].diffs).toEqual([]);
  });

  it("watchdog: fresh after a run, stale 46 minutes after the last successful one", () => {
    const last = store.readRun("2026-12-03T03:37")!;
    const fin = Date.parse(last.finishedAt);
    expect(checkWatchdog(TMP, new Date(fin + 10 * 60_000)).stale).toBe(false);
    const w = checkWatchdog(TMP, new Date(fin + 46 * 60_000)); // synthetic clock
    expect(w.stale).toBe(true);
    expect(w.lastSuccessSlot).toBe("2026-12-03T03:37");
    expect(w.lastRunStatus).toBe("FAILED");
  });
  it("a FAILED run replays with 0 diffs even when decide() closes idle cases and prunes old seen entries (R4)", () => {
    // SYNTHETIC clock 8 days after the fixtures run: every case is idle > 72h and every seen entry > 168h old.
    const run = writeFailedRun({
      store,
      slot: "2026-12-11T03:52",
      scheduledAt: "2026-12-11T03:52:00.000Z",
      startedAt: new Date("2026-12-11T03:53:00Z"),
      now: "2026-12-11T03:53:00.000Z",
      trigger: "fixtures",
      policy,
      error: new Error("synthetic failure"),
    });
    expect(run.status).toBe("FAILED");
    const res = replaySlot(store, "2026-12-11T03:52");
    expect(res[res.length - 1]).toMatchObject({ stateNextChecked: true, diffs: [] });
    expect(verifyChain(TMP).ok).toBe(true);
  });
});

