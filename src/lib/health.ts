/**
 * "Is it running?" in one shape for every page (home, /runs): one window (since the automatic schedule started),
 * one set of words, and the watchdog's view computed the way agent/watchdog.ts computes it. Every number is a
 * Receipt ("Tripwire computation" over the run index, with its formula and, where short, its inputs). Pure.
 */
import type { RunIndexEntry } from "../../agent/act/index";
import type { SlotId } from "../../agent/types";
import { DEGRADED_STREAK_LIMIT, isHealthyRun, STALE_AFTER_MIN } from "../../agent/watchdog";
import type { Heartbeat } from "./heartbeat";
import { computed, fromRecord, type Receipt } from "./receipts";
import { isBudgetReason } from "./run-reasons";
import { utcDateTime } from "./time";

export interface Health {
  /** The first run started by the schedule (the counting window starts here), or null. */
  scheduleStart: SlotId | null;
  /** Checks due in the window (up to now, a slot still due not counted). */
  due: Receipt;
  /** Of those: with a run record (OK, degraded or failed). */
  ran: Receipt;
  /** OK: finished with nothing left over. */
  complete: Receipt;
  /** DEGRADED: finished, with some work left for the next check. */
  leftWork: Receipt;
  failed: Receipt;
  missed: Receipt;
  late: Receipt;
  /** Runs started by hand before the schedule started (null when there were none). */
  byHand: Receipt | null;
  /** Consecutive DEGRADED runs ending at the newest run. */
  degradedStreak: number;
  degradedStreakR: Receipt | null;
  /** Of that streak, how many ran out of the CoinGecko call budget (pots moved to the next check). */
  budgetInStreak: number;
  budgetInStreakR: Receipt | null;
  /** Pots the newest run moved to the next check for the call budget (null when none). */
  lastBudgetSkipped: Receipt | null;
  /** The watchdog's verdict now (agent/watchdog.ts rules), and why. */
  watchdog: { stale: boolean; why: "no-healthy-run" | "too-old" | "degraded-streak" | null; streakLimit: number; staleAfterMin: number };
  /** A slot whose check is due right now (no record yet, under 30 min old), else null. */
  inFlight: SlotId | null;
  /** Every slot still due (no record yet, under 30 min old), oldest first: more than one when GitHub starts runs late. */
  waiting: SlotId[];
  /** Receipt for those slots, when there is more than one. */
  waitingR: Receipt | null;
  /** The next check to show: the one due now, else the next scheduled slot. */
  next: Receipt;
}

const MAX_INPUTS = 24;

export function runHealth(runs: RunIndexEntry[], hb: Heartbeat, nowMs: number): Health {
  const at = utcDateTime(nowMs);
  const windowText = hb.scheduleStart ? `from ${hb.scheduleStart} (the first run started by the schedule)` : `from the first run (${hb.firstSlot ?? "n/a"})`;
  const c = (id: string, label: string, value: number, what: string) =>
    computed({ id, label, value, unit: "count", formula: `scheduled 15-minute slots ${windowText} to ${at}, ${what}; from index/runs.json and the clock`, inputs: [] });
  const ranN = hb.counts.ok + hb.counts.degraded + hb.counts.failed;

  const newest = [...runs].sort((a, b) => (a.slot < b.slot ? 1 : -1));
  let degradedStreak = 0;
  for (const r of newest) {
    if (r.status !== "DEGRADED") break;
    degradedStreak++;
  }
  const streakRuns = newest.slice(0, degradedStreak);
  const budgetRuns = streakRuns.filter((r) => r.statusReasons.some(isBudgetReason));
  const reasonInputs = (list: RunIndexEntry[]) =>
    list.slice(0, MAX_INPUTS).map((r) => fromRecord({ ref: r.ref, pointer: "/statusReasons", label: `Status reasons, run ${r.slot}`, value: r.statusReasons.join("; "), unit: "text", recordHash: r.hash }));
  const listed = (n: number) => (n > MAX_INPUTS ? ` (newest ${MAX_INPUTS} of ${n} listed)` : "");

  const healthy = newest.find((r) => isHealthyRun({ status: r.status, statusReasons: r.statusReasons, pools: { universeSize: r.universeSize, scanned: r.poolsScanned, skipped: [], rollover: [] } }));
  const ageMin = healthy ? Math.floor((nowMs - Date.parse(healthy.finishedAt)) / 60_000) : null;
  const why: Health["watchdog"]["why"] =
    ageMin === null ? "no-healthy-run" : ageMin > STALE_AFTER_MIN ? "too-old" : degradedStreak >= DEGRADED_STREAK_LIMIT ? "degraded-streak" : null;

  const last = newest[0] ?? null;
  const lastBudget = last && last.poolsSkipped > 0 && last.statusReasons.some(isBudgetReason) ? last : null;

  // A check due now: the newest past slot with no record yet that is still inside its grace period.
  const waiting: SlotId[] = [];
  for (const day of hb.days) for (const s of day.slots) if (s.state === "due") waiting.push(s.slot);
  const inFlight: SlotId | null = waiting.at(-1) ?? null;
  const nextSlot = inFlight ?? hb.nextSlot;

  return {
    scheduleStart: hb.scheduleStart,
    due: c("health-due", "Checks due since the automatic schedule started", hb.expected, "not counting a slot still due"),
    ran: c("health-ran", "Of those, checks that ran (OK, degraded or failed)", ranN, "with a run record"),
    complete: c("health-ok", "Checks that finished with nothing left over (OK)", hb.counts.ok, 'with a run record of status "OK"'),
    leftWork: c("health-degraded", "Checks that finished but left some work for the next check (degraded)", hb.counts.degraded, 'with a run record of status "DEGRADED"'),
    failed: c("health-failed", "Checks that failed", hb.counts.failed, 'with a run record of status "FAILED"'),
    missed: c("health-missed", "Checks with no run record (missed)", hb.counts.missed, "with no run record 30 min after the slot"),
    late: c("health-late", "Checks that started more than 15 min after their slot", hb.counts.late, "whose run started more than 15 min after the slot"),
    byHand: hb.byHand.length
      ? computed({
          id: "health-by-hand",
          label: "Runs started by hand before the automatic schedule started",
          value: hb.byHand.length,
          unit: "count",
          formula: `runs in index/runs.json before ${hb.scheduleStart} (the first run with trigger "schedule")`,
          inputs: hb.byHand.map((r) => fromRecord({ ref: r.ref, pointer: "/trigger", label: `What started run ${r.slot}`, value: r.trigger, unit: "text", recordHash: r.hash })),
        })
      : null,
    degradedStreak,
    degradedStreakR: degradedStreak
      ? computed({ id: "health-streak", label: "Checks in a row, ending with the newest, that left work for the next check (degraded)", value: degradedStreak, unit: "count", formula: `consecutive runs with status "DEGRADED", newest first, in index/runs.json${listed(degradedStreak)}`, inputs: reasonInputs(streakRuns) })
      : null,
    budgetInStreak: budgetRuns.length,
    budgetInStreakR: budgetRuns.length
      ? computed({ id: "health-budget-streak", label: "Of those, checks that ran out of their CoinGecko call allowance", value: budgetRuns.length, unit: "count", formula: `runs in that streak whose statusReasons name the call budget ("budget cap")${listed(budgetRuns.length)}`, inputs: reasonInputs(budgetRuns) })
      : null,
    lastBudgetSkipped: lastBudget
      ? fromRecord({ ref: lastBudget.ref, pointer: "/pools/skipped", label: "Pots the newest check moved to the next one (call budget); count of this list", value: lastBudget.poolsSkipped, unit: "count", recordHash: lastBudget.hash })
      : null,
    watchdog: { stale: why !== null, why, streakLimit: DEGRADED_STREAK_LIMIT, staleAfterMin: STALE_AFTER_MIN },
    inFlight,
    waiting,
    waitingR:
      waiting.length > 1
        ? computed({
            id: "health-waiting",
            label: "Checks due with no record yet (all still within 30 min of their slot)",
            value: waiting.map((w) => `${w}:00Z`).join(", "),
            unit: "text",
            formula: `schedule slots (:07 :22 :37 :52 UTC) before ${at} with no run record yet, each within 30 min of its slot`,
            inputs: [],
          })
        : null,
    next: computed({
      id: "health-next",
      label: inFlight ? "Check due now (no record yet)" : "Next scheduled check",
      value: `${nextSlot}:00Z`,
      unit: "iso",
      formula: inFlight ? `the newest schedule slot (:07 :22 :37 :52 UTC) before ${at} with no run record yet, still within 30 min` : `first schedule slot (:07 :22 :37 :52 UTC) after ${at}`,
      inputs: [],
    }),
  };
}
