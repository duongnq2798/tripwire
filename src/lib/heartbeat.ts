/**
 * The heartbeat: every scheduled 15-minute slot since launch, with what happened in it. Pure.
 * Slot states and their drawing are specified in docs/DESIGN.md section 2.4.
 */
import type { AnchorStatus, SlotId } from "../../agent/types";
import type { RunIndexEntry } from "../../agent/act/index";
import { SCHEDULE_MINUTES } from "../../agent/schedule";

/**
 * "before-schedule": a slot after the first run but before the first run started by the schedule (the agent was
 * started by hand then); it has no run file and is not counted as missed, since nothing was due yet.
 */
export type SlotState = "ok" | "degraded" | "failed" | "missed" | "due" | "before-launch" | "before-schedule" | "future";

export interface HeartbeatSlot {
  slot: SlotId;
  state: SlotState;
  /** Minutes between the scheduled time and the actual start (null without a run). */
  startDelayMin: number | null;
  late: boolean;
  anchor: AnchorStatus | null;
  memoSig: string | null;
  attempt: number;
  run: RunIndexEntry | null;
}

export interface HeartbeatDay {
  /** "2026-12-03" */
  day: string;
  slots: HeartbeatSlot[];
}

export interface Heartbeat {
  days: HeartbeatDay[];
  /**
   * Slot counts since the automatic schedule started (the first run with trigger "schedule"); when no run was ever
   * started by the schedule, since the first run. Runs started by hand before that are in `byHand`.
   */
  counts: Record<"ok" | "degraded" | "failed" | "missed" | "due" | "late" | "anchored", number>;
  /** Slots that should have run in that window (up to now, excluding "due"). */
  expected: number;
  firstSlot: SlotId | null;
  /** The first run started by the schedule (the window's start), or null when none was. */
  scheduleStart: SlotId | null;
  /** Runs started by hand before the schedule started (not counted in `counts`). */
  byHand: RunIndexEntry[];
  lastRun: RunIndexEntry | null;
  /** The next scheduled slot after now. */
  nextSlot: SlotId;
}

/** A run that starts more than this many minutes after its slot is "late". */
export const LATE_AFTER_MIN = 15;
/** A slot with no run file this many minutes after its time is "missed" (before that: "due"). */
export const MISSED_AFTER_MIN = 30;

const pad = (n: number) => String(n).padStart(2, "0");
const slotOf = (dayIso: string, h: number, m: number): SlotId => `${dayIso}T${pad(h)}:${pad(m)}`;
const slotMs = (slot: SlotId) => Date.parse(`${slot}:00.000Z`);

export function buildHeartbeat(runs: RunIndexEntry[], nowMs: number, maxDays = 14): Heartbeat {
  const bySlot = new Map(runs.map((r) => [r.slot, r]));
  const sorted = [...runs].sort((a, b) => (a.slot < b.slot ? -1 : 1));
  const firstSlot = sorted[0]?.slot ?? null;
  const scheduleStart = sorted.find((r) => r.trigger === "schedule")?.slot ?? null;
  const windowStart = scheduleStart ?? firstSlot;
  const byHand = scheduleStart ? sorted.filter((r) => r.slot < scheduleStart) : [];
  const lastRun = sorted[sorted.length - 1] ?? null;
  const counts: Heartbeat["counts"] = { ok: 0, degraded: 0, failed: 0, missed: 0, due: 0, late: 0, anchored: 0 };
  let expected = 0;

  const days: HeartbeatDay[] = [];
  if (firstSlot) {
    const startDay = Date.parse(`${firstSlot.slice(0, 10)}T00:00:00.000Z`);
    const endDay = Date.parse(new Date(nowMs).toISOString().slice(0, 10) + "T00:00:00.000Z");
    const firstDay = Math.max(startDay, endDay - (maxDays - 1) * 86_400_000);
    for (let d = firstDay; d <= endDay; d += 86_400_000) {
      const dayIso = new Date(d).toISOString().slice(0, 10);
      const slots: HeartbeatSlot[] = [];
      for (let h = 0; h < 24; h++) {
        for (const m of SCHEDULE_MINUTES) {
          const slot = slotOf(dayIso, h, m);
          const t = slotMs(slot);
          const run = bySlot.get(slot) ?? null;
          let state: SlotState;
          if (run) state = run.status === "OK" ? "ok" : run.status === "DEGRADED" ? "degraded" : "failed";
          else if (slot < firstSlot) state = "before-launch";
          else if (scheduleStart && slot < scheduleStart) state = "before-schedule";
          else if (t > nowMs) state = "future";
          else if (nowMs - t < MISSED_AFTER_MIN * 60_000) state = "due";
          else state = "missed";
          const startDelayMin = run ? Math.max(0, Math.round((Date.parse(run.startedAt) - t) / 60_000)) : null;
          const late = startDelayMin !== null && startDelayMin > LATE_AFTER_MIN;
          const inWindow = windowStart !== null && slot >= windowStart;
          if (inWindow && (state === "ok" || state === "degraded" || state === "failed" || state === "missed")) {
            counts[state]++;
            expected++;
          }
          if (state === "due") counts.due++;
          if (inWindow && late) counts.late++;
          if (run?.anchorStatus === "anchored") counts.anchored++;
          slots.push({ slot, state, startDelayMin, late, anchor: run?.anchorStatus ?? null, memoSig: run?.memoSig ?? null, attempt: run?.attempt ?? 0, run });
        }
      }
      days.push({ day: dayIso, slots });
    }
  }

  // Next scheduled slot strictly after now.
  const now = new Date(nowMs);
  let next: SlotId | null = null;
  for (let add = 0; add < 2 && !next; add++) {
    for (let h = add ? 0 : now.getUTCHours(); h < 24 && !next; h++) {
      for (const m of SCHEDULE_MINUTES) {
        const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + add)).toISOString().slice(0, 10);
        const s = slotOf(day, h, m);
        if (slotMs(s) > nowMs) {
          next = s;
          break;
        }
      }
    }
  }
  return { days, counts, expected, firstSlot, scheduleStart, byHand, lastRun, nextSlot: next ?? slotOf(now.toISOString().slice(0, 10), 0, SCHEDULE_MINUTES[0]) };
}

/** Median and 90th percentile (nearest-rank) of a sample; null when empty. */
export function quantiles(xs: number[]): { median: number; p90: number; n: number } | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const rank = (p: number) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))];
  const median = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  return { median, p90: rank(0.9), n: s.length };
}
