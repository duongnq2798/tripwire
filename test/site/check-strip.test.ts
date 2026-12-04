/**
 * The checks strip on the home page: which slots it shows and in which state, when the browser looks for a newer
 * run and what it fetches, and that a run file read in the browser gives the same tile as its index entry.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { RunIndexEntry } from "../../agent/act/index";
import { runIndexEntry } from "../../agent/act/index";
import type { RunFile } from "../../agent/types";
import { buildHeartbeat } from "../../src/lib/heartbeat";
import {
  countdown,
  dueNote,
  lookPlan,
  mergeRuns,
  nextSlotAfter,
  recentChecks,
  runRefOf,
  runsForStrip,
  shouldLook,
  slotAtOrBefore,
  stripRun,
  stripRunFromFile,
  type StripRun,
} from "../../src/lib/check-strip";

const realRun = JSON.parse(readFileSync(new URL("./fixtures/run-2026-12-03-0407.json", import.meta.url), "utf8")) as RunFile;

const MIN = 60_000;
const at = (iso: string) => Date.parse(iso);

/** An index entry as the agent writes it (runIndexEntry over a run file), moved to `slot` with `status`. */
function entry(slot: string, status: RunIndexEntry["status"] = "OK", trigger: RunIndexEntry["trigger"] = "schedule", delaySec = 20): RunIndexEntry {
  const t = Date.parse(`${slot}:00.000Z`);
  const file: RunFile = {
    ...realRun,
    slot,
    status,
    trigger,
    scheduledAt: new Date(t).toISOString(),
    startedAt: new Date(t + delaySec * 1000).toISOString(),
  };
  return runIndexEntry(file, []);
}

describe("slots and the countdown", () => {
  it("finds the scheduled slot at or before a time and the next one strictly after (cron 7,22,37,52)", () => {
    expect(slotAtOrBefore(at("2026-12-04T14:36:59Z"))).toBe("2026-12-04T14:22");
    expect(slotAtOrBefore(at("2026-12-04T14:37:00Z"))).toBe("2026-12-04T14:37");
    expect(slotAtOrBefore(at("2026-12-04T00:03:00Z"))).toBe("2026-12-03T23:52");
    expect(nextSlotAfter(at("2026-12-04T14:36:10Z")).slot).toBe("2026-12-04T14:37");
    expect(nextSlotAfter(at("2026-12-04T14:37:00Z")).slot).toBe("2026-12-04T14:52");
    expect(nextSlotAfter(at("2026-12-04T23:55:00Z")).slot).toBe("2026-12-05T00:07");
  });

  it("agrees with the heartbeat's next slot", () => {
    for (const iso of ["2026-12-04T14:36:10Z", "2026-12-04T14:37:00Z", "2026-12-04T23:55:00Z", "2026-12-04T00:00:00Z"]) {
      const hb = buildHeartbeat([entry("2026-12-03T04:07")], at(iso));
      expect(nextSlotAfter(at(iso)).slot).toBe(hb.nextSlot);
    }
  });

  it("counts down in mm:ss, rounding up so it never reads 00:00 before the slot", () => {
    expect(countdown(252_000)).toBe("04:12");
    expect(countdown(15 * MIN)).toBe("15:00");
    expect(countdown(400)).toBe("00:01");
    expect(countdown(-5)).toBe("00:00");
  });

  it("says a due slot may start late only while it is recent; later, only that the page has no record", () => {
    const slot = at("2026-12-04T15:22:00Z");
    expect(dueNote(slot, slot + 30_000)).toBe("may start late");
    expect(dueNote(slot, slot + 15 * MIN)).toBe("may start late");
    expect(dueNote(slot, slot + 15 * MIN + 1000)).toBe("not on this page yet");
  });
});

describe("recentChecks", () => {
  const since = "2026-12-04T13:07";

  it("lists the last slots newest first and shows a slot without a run file as missed", () => {
    const runs = ["2026-12-04T13:07", "2026-12-04T13:22", "2026-12-04T13:52", "2026-12-04T14:07"].map((s) => stripRun(entry(s)));
    runs[1] = stripRun(entry("2026-12-04T13:22", "DEGRADED"));
    const now = at("2026-12-04T14:30:00Z");
    const tiles = recentChecks(runs, now, now, since, 6);
    expect(tiles.map((t) => [t.slot.slice(11), t.state])).toEqual([
      ["14:22", "due"], // 8 min ago, no run file yet
      ["14:07", "ok"],
      ["13:52", "ok"],
      ["13:37", "missed"], // 53 min ago, no run file
      ["13:22", "degraded"],
      ["13:07", "ok"],
    ]);
  });

  it("calls a slot missed only when the data was read at least 30 minutes after it", () => {
    const runs = [stripRun(entry("2026-12-04T13:52"))];
    const now = at("2026-12-04T14:40:00Z");
    // Data read at 14:20 (an old page): 14:07 had been due for only 13 minutes then, so it is not called missed.
    const old = recentChecks(runs, now, at("2026-12-04T14:20:00Z"), since, 4);
    expect(old.map((t) => [t.slot.slice(11), t.state])).toEqual([
      ["14:37", "due"],
      ["14:22", "due"],
      ["14:07", "due"],
      ["13:52", "ok"],
    ]);
    // Data read now: 14:07 is 33 minutes past with no run file.
    const fresh = recentChecks(runs, now, now, since, 4);
    expect(fresh.map((t) => t.state)).toEqual(["due", "due", "missed", "ok"]);
  });

  it("matches the heartbeat's state for every slot it shows", () => {
    const entries = [entry("2026-12-04T13:07"), entry("2026-12-04T13:22", "FAILED"), entry("2026-12-04T13:52", "DEGRADED", "schedule", 17 * 60)];
    const now = at("2026-12-04T14:31:00Z");
    const hb = buildHeartbeat(entries, now);
    const hbState = new Map(hb.days.flatMap((d) => d.slots).map((s) => [s.slot, s]));
    const tiles = recentChecks(entries.map(stripRun), now, now, hb.scheduleStart, 6);
    expect(tiles.length).toBe(6);
    for (const t of tiles) {
      expect(t.state).toBe(hbState.get(t.slot)!.state);
      expect(t.late).toBe(hbState.get(t.slot)!.late);
    }
    expect(tiles.find((t) => t.slot === "2026-12-04T13:52")!.late).toBe(true);
  });

  it("shows nothing before the automatic schedule started", () => {
    const runs = [stripRun(entry("2026-12-04T14:07"))];
    const tiles = recentChecks(runs, at("2026-12-04T14:10:00Z"), at("2026-12-04T14:10:00Z"), "2026-12-04T13:52", 6);
    expect(tiles.map((t) => t.slot.slice(11))).toEqual(["14:07", "13:52"]);
    expect(recentChecks(runs, at("2026-12-04T14:10:00Z"), at("2026-12-04T14:10:00Z"), null, 6)).toEqual([]);
  });
});

describe("a run read in the browser", () => {
  it("gives the same tile fields as its index entry (the real 3 Dec 04:07 run file)", () => {
    const fromIndex = stripRun(runIndexEntry(realRun, []));
    const fromFile = stripRunFromFile(realRun);
    expect(fromFile).toEqual(fromIndex);
    expect(fromFile.ref).toBe("runs/2026-12-03/0407.json");
    expect(runRefOf("2026-12-04T14:37")).toBe("runs/2026-12-04/1437.json");
    expect(fromFile.scanned).toBe(realRun.pools.scanned);
    expect(fromFile.alerts).toBe(realRun.alerts.length);
    expect(fromFile.anchor).toBe(realRun.anchor.status);
  });
});

describe("looking for a newer run", () => {
  const runs: StripRun[] = [stripRun(entry("2026-12-04T14:07")), stripRun(entry("2026-12-04T14:22"))];

  it("looks only after a slot has passed without a run on the page, at most once a minute, only when visible", () => {
    expect(shouldLook(runs, at("2026-12-04T14:30:00Z"), null, true)).toBe(false); // 14:22 is on the page
    expect(shouldLook(runs, at("2026-12-04T14:37:05Z"), null, true)).toBe(true); // 14:37 passed
    expect(shouldLook(runs, at("2026-12-04T14:37:05Z"), at("2026-12-04T14:36:30Z"), true)).toBe(false); // looked 35 s ago
    expect(shouldLook(runs, at("2026-12-04T14:38:00Z"), at("2026-12-04T14:37:00Z"), true)).toBe(true);
    expect(shouldLook(runs, at("2026-12-04T14:38:00Z"), null, false)).toBe(false); // hidden tab
  });

  it("reads one run file for the next slot, the index when more than one slot may be new", () => {
    expect(lookPlan(runs, "2026-12-04T14:22")).toBe("none");
    expect(lookPlan(runs, "2026-12-04T14:37")).toBe("run");
    expect(lookPlan(runs, "2026-12-04T14:52")).toBe("index");
    expect(lookPlan([], "2026-12-04T14:52")).toBe("index");
  });

  it("merges a newer run and keeps the newer attempt of a slot", () => {
    const rerun = { ...stripRun(entry("2026-12-04T14:22", "OK")), attempt: 2, alerts: 3 };
    const merged = mergeRuns(runs, [stripRun(entry("2026-12-04T14:37")), rerun]);
    expect(merged.map((r) => r.slot.slice(11))).toEqual(["14:07", "14:22", "14:37"]);
    expect(merged[1].alerts).toBe(3);
    const now = at("2026-12-04T14:40:00Z");
    expect(recentChecks(merged, now, now, "2026-12-04T14:07", 6)[0]).toMatchObject({ slot: "2026-12-04T14:37", state: "ok" });
  });

  it("keeps enough runs on the page for the strip", () => {
    const many = Array.from({ length: 30 }, (_, i) => stripRun(entry(new Date(at("2026-12-04T07:07:00Z") + i * 15 * MIN).toISOString().slice(0, 16))));
    const kept = runsForStrip(many, at("2026-12-04T14:30:00Z"));
    expect(kept[0].slot).toBe("2026-12-04T11:22");
    expect(kept.length).toBe(13);
  });
});
