/**
 * act/index: the listing index the site reads (raw.githubusercontent has no directory listing).
 * Runs and alerts are SYNTHETIC (helpers.ts).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildAlertsIndex, buildRunsIndex, INDEX_ALERTS_REF, INDEX_RUNS_REF, writeIndex } from "../../agent/act/index";
import { DataStore } from "../../agent/act/store";
import { BUFFET_SIG, syntheticAlert, syntheticRun, tempDataDir } from "./helpers";

function seeded(): DataStore {
  const store = new DataStore(tempDataDir());
  const r1 = syntheticRun("2026-12-03T03:52", null);
  store.writeRun(r1, "2026-12-03T04:00:00.000Z");
  const r2a = syntheticRun("2026-12-03T04:07", r1.hash, { attempt: 1 });
  store.writeRun(r2a, "2026-12-03T04:10:00.000Z");
  store.archiveRunAttempt(r2a);
  const r2b = syntheticRun("2026-12-03T04:07", r1.hash, { attempt: 2, status: "DEGRADED", alerts: [BUFFET_SIG] });
  store.writeRun(r2b, "2026-12-03T04:20:00.000Z");
  store.writeAlert(syntheticAlert());
  store.writeAlert(syntheticAlert({ id: "4".repeat(87), createdAt: "2026-12-03T04:20:00.000Z", severity: "NOTICE" }));
  return store;
}

describe("index", () => {
  it("lists every run slot ascending with its archived attempts and status", () => {
    const idx = buildRunsIndex(seeded());
    expect(idx.runs.map((r) => r.slot)).toEqual(["2026-12-03T03:52", "2026-12-03T04:07"]);
    const r = idx.runs[1];
    expect(r.ref).toBe("runs/2026-12-03/0407.json");
    expect(r.status).toBe("DEGRADED");
    expect(r.attempt).toBe(2);
    expect(r.archivedAttempts).toEqual(["runs/2026-12-03/0407.r1.json"]);
    expect(r.alerts).toBe(1);
    expect(r.prevHash).toBe(idx.runs[0].hash);
    expect(r.anchorStatus).toBe("not-configured");
    expect(idx.attribution).toBe("Data by CoinGecko API");
  });

  it("lists alerts newest first, like the feeds", () => {
    const idx = buildAlertsIndex(seeded());
    expect(idx.alerts.map((a) => a.id)).toEqual(["4".repeat(87), BUFFET_SIG]);
    expect(idx.alerts[1]).toMatchObject({ ref: `alerts/${BUFFET_SIG}.json`, severity: "CRITICAL", backfilled: true, sharePct: null });
  });

  it("writes byte-identical files on a rebuild (deterministic, no clock)", () => {
    const store = seeded();
    const w = writeIndex(store);
    expect(w).toEqual({ refs: [INDEX_RUNS_REF, INDEX_ALERTS_REF], runs: 2, alerts: 2 });
    const a1 = readFileSync(path.join(store.dir, INDEX_RUNS_REF), "utf8") + readFileSync(path.join(store.dir, INDEX_ALERTS_REF), "utf8");
    writeIndex(store);
    const a2 = readFileSync(path.join(store.dir, INDEX_RUNS_REF), "utf8") + readFileSync(path.join(store.dir, INDEX_ALERTS_REF), "utf8");
    expect(a2).toBe(a1);
  });

  it("is empty, not failing, on an empty data dir", () => {
    const store = new DataStore(tempDataDir());
    expect(buildRunsIndex(store).runs).toEqual([]);
    expect(buildAlertsIndex(store).alerts).toEqual([]);
  });
});
