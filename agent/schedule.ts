/** The 15-minute schedule of agent.yml: run ids are scheduled UTC slots. */
import type { Iso, SlotId } from "./types";

/** Cron minutes of agent.yml ("7,22,37,52 * * * *"). */
export const SCHEDULE_MINUTES = [7, 22, 37, 52] as const;

/** The latest scheduled slot at or before `d` (UTC): run id + scheduled time. */
export function scheduledSlot(d: Date): { slot: SlotId; scheduledAt: Iso } {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), 0, 0, 0));
  const m = d.getUTCMinutes();
  const prior = [...SCHEDULE_MINUTES].reverse().find((x) => x <= m);
  if (prior === undefined) {
    t.setUTCHours(t.getUTCHours() - 1);
    t.setUTCMinutes(SCHEDULE_MINUTES[SCHEDULE_MINUTES.length - 1]);
  } else t.setUTCMinutes(prior);
  const iso = t.toISOString();
  return { slot: iso.slice(0, 16), scheduledAt: iso };
}

/** Scheduled slots strictly after `afterSlot` and at or before `now` (for missed-run counts). */
export function slotsBetween(afterSlot: SlotId, now: Date): SlotId[] {
  const out: SlotId[] = [];
  let t = Date.parse(`${afterSlot}:00.000Z`) + 60_000;
  const end = now.getTime();
  // Walk minute by minute in 15-min steps once aligned (bounded: at most a few thousand iterations).
  while (t <= end && out.length < 10_000) {
    const d = new Date(t);
    if ((SCHEDULE_MINUTES as readonly number[]).includes(d.getUTCMinutes())) {
      out.push(d.toISOString().slice(0, 16));
      t += 15 * 60_000;
    } else t += 60_000;
  }
  return out;
}

