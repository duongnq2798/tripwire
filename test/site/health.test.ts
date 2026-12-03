import { describe, expect, it } from "vitest";
import type { RunIndexEntry } from "../../agent/act/index";
import { buildHeartbeat } from "../../src/lib/heartbeat";
import { runHealth } from "../../src/lib/health";
import { plainReason } from "../../src/lib/run-reasons";

/** A run index entry with only the fields the heartbeat and health read. */
function run(slot: string, trigger: RunIndexEntry["trigger"], status: RunIndexEntry["status"], reasons: string[] = [], skipped = 0): RunIndexEntry {
  const at = `${slot}:00.000Z`;
  return {
    slot,
    ref: `runs/${slot.slice(0, 10)}/${slot.slice(11).replace(":", "")}.json`,
    status,
    statusReasons: reasons,
    trigger,
    scheduledAt: at,
    startedAt: new Date(Date.parse(at) + 20_000).toISOString(),
    finishedAt: new Date(Date.parse(at) + 60_000).toISOString(),
    durationMs: 40_000,
    attempt: 1,
    archivedAttempts: [],
    alerts: 0,
    findings: 0,
    unverified: 0,
    pending: 0,
    poolsScanned: 120,
    poolsSkipped: skipped,
    universeSize: 120 + skipped,
    hash: "0".repeat(64),
    prevHash: null,
    memoSig: null,
    anchorStatus: "pending",
    policyVersion: "v1",
    latencySeconds: [],
  };
}

// The live shape of 3 Dec: two runs started by hand (04:52, 07:37), then the schedule from 08:07, the newest
// runs all DEGRADED on the CoinGecko call budget.
const budget = "45 pools skipped: 45 budget cap";
const runs: RunIndexEntry[] = [
  run("2026-12-03T04:52", "dispatch", "OK"),
  run("2026-12-03T07:37", "dispatch", "DEGRADED", ["1 verifications PENDING on a Solana RPC error"]),
  run("2026-12-03T08:07", "schedule", "OK"),
];
for (let h = 8, m = 22; h < 11 || (h === 11 && m <= 7); m += 15) {
  if (m >= 60) {
    h++;
    m -= 60;
  }
  if (h > 11 || (h === 11 && m > 7)) break;
  const slot = `2026-12-03T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  runs.push(run(slot, "schedule", "DEGRADED", [budget], 45));
}
const NOW = Date.parse("2026-12-03T11:15:00Z");

describe("heartbeat: slots before the automatic schedule are not 'missed'", () => {
  const hb = buildHeartbeat(runs, NOW);
  it("marks the empty slots between the hand-started runs and the schedule as before-schedule", () => {
    const states = new Map(hb.days.flatMap((d) => d.slots).map((s) => [s.slot, s.state]));
    expect(states.get("2026-12-03T05:07")).toBe("before-schedule");
    expect(states.get("2026-12-03T07:52")).toBe("before-schedule");
    expect(states.get("2026-12-03T04:37")).toBe("before-launch");
    expect(hb.counts.missed).toBe(0);
    expect(hb.scheduleStart).toBe("2026-12-03T08:07");
    expect(hb.byHand.map((r) => r.slot)).toEqual(["2026-12-03T04:52", "2026-12-03T07:37"]);
  });
  it("counts one window (since the schedule started), the same on every page", () => {
    const h = runHealth(runs, hb, NOW);
    expect(h.due.value).toBe(runs.length - 2);
    expect(h.ran.value).toBe(runs.length - 2);
    expect(h.complete.value).toBe(1);
    expect(h.leftWork.value).toBe(runs.length - 3);
    expect(h.byHand?.value).toBe(2);
  });
  it("names the watchdog's reason: a DEGRADED streak on the call budget", () => {
    const h = runHealth(runs, hb, NOW);
    expect(h.degradedStreak).toBe(runs.length - 3);
    expect(h.budgetInStreak).toBe(runs.length - 3);
    expect(h.watchdog).toMatchObject({ stale: true, why: "degraded-streak" });
    expect(h.lastBudgetSkipped?.value).toBe(45);
    expect(h.lastBudgetSkipped?.jsonPointer).toBe("/pools/skipped");
  });
  it("shows the slot due now (no record yet) as next, not the one after it", () => {
    const later = Date.parse("2026-12-03T11:25:00Z");
    const h = runHealth(runs, buildHeartbeat(runs, later), later);
    expect(h.inFlight).toBe("2026-12-03T11:22");
    expect(h.next.value).toBe("2026-12-03T11:22:00Z");
    expect(h.waitingR).toBeNull();
  });
  it("lists every slot still due when GitHub is late, not only the newest", () => {
    const later = Date.parse("2026-12-03T11:45:00Z");
    const h = runHealth(runs, buildHeartbeat(runs, later), later);
    expect(h.waiting).toEqual(["2026-12-03T11:22", "2026-12-03T11:37"]);
    expect(h.waitingR?.value).toBe("2026-12-03T11:22:00Z, 2026-12-03T11:37:00Z");
  });
});

describe("plain status reasons", () => {
  it("says what a recorded reason means, keeping its numbers", () => {
    expect(plainReason(budget)).toBe("ran out of its CoinGecko call allowance: 45 pots moved to the next check");
    expect(plainReason("2 verifications PENDING on a Solana RPC error")).toMatch(/2 withdrawals not confirmed yet/);
    expect(plainReason("something new")).toBe("something new");
  });
});
