/**
 * Dead-man check (spec section 7, watchdog.yml): is the last successful run (status OK or DEGRADED) older than
 * 45 minutes? Reads the data branch checkout only; no network. The workflow opens the issue
 * "Tripwire missed N runs" when stale and closes it when runs resume.
 */
import { DataStore } from "./act/store";
import { slotsBetween } from "./schedule";
import type { RunStatus, SlotId } from "./types";

export const STALE_AFTER_MIN = 45;

export interface WatchdogResult {
  stale: boolean;
  /** Last run with status OK or DEGRADED. */
  lastSuccessSlot: SlotId | null;
  lastSuccessFinishedAt: string | null;
  lastRunSlot: SlotId | null;
  lastRunStatus: RunStatus | null;
  ageMin: number | null;
  /** Scheduled slots after the last successful run that are already past (with a 15-min grace each). */
  missedRuns: number;
  checkedAt: string;
}

export function checkWatchdog(dir: string, now: Date = new Date(), staleAfterMin = STALE_AFTER_MIN): WatchdogResult {
  const store = new DataStore(dir);
  const slots = store.listRunSlots();
  let lastRun = null;
  let lastOk = null;
  for (let i = slots.length - 1; i >= 0; i--) {
    const r = store.readRun(slots[i]);
    if (!r) continue;
    lastRun ??= r;
    if (r.status !== "FAILED") {
      lastOk = r;
      break;
    }
  }
  const ageMin = lastOk ? Math.floor((now.getTime() - Date.parse(lastOk.finishedAt)) / 60_000) : null;
  // A slot counts as missed once it is 15 minutes past (cron jitter grace).
  const missed = lastOk ? slotsBetween(lastOk.slot, new Date(now.getTime() - 15 * 60_000)).length : 0;
  return {
    stale: ageMin === null || ageMin > staleAfterMin,
    lastSuccessSlot: lastOk?.slot ?? null,
    lastSuccessFinishedAt: lastOk?.finishedAt ?? null,
    lastRunSlot: lastRun?.slot ?? null,
    lastRunStatus: lastRun?.status ?? null,
    ageMin,
    missedRuns: missed,
    checkedAt: now.toISOString(),
  };
}
