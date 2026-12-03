/**
 * Dead-man check (spec section 7, watchdog.yml): is the last HEALTHY run older than 45 minutes, or have the
 * last runs all been DEGRADED? Reads the data branch checkout only; no network. The workflow opens the issue
 * "Tripwire watchdog: <reason>" when stale (titled by its reason, not by a missed-run count that can be 0) and
 * closes it when runs resume.
 *
 * A run counts as healthy only when it actually watched something: status OK or DEGRADED, at least one pool
 * scanned (when the universe is not empty) and no CoinGecko circuit-breaker trip. A run that exits 0 while
 * scanning nothing (revoked key, dead API) is not a success. A streak of DEGRADED runs (default 8, two hours)
 * also makes the check stale, so a degraded pipeline (for example a dead Solana RPC) is surfaced too.
 */
import { DataStore } from "./act/store";
import { slotsBetween } from "./schedule";
import type { RunFile, RunStatus, SlotId } from "./types";

export const STALE_AFTER_MIN = 45;
export const DEGRADED_STREAK_LIMIT = 8;

export interface WatchdogResult {
  stale: boolean;
  /** Why it is stale (null when fresh). */
  reason: string | null;
  /** Last healthy run (see isHealthyRun). */
  lastSuccessSlot: SlotId | null;
  lastSuccessFinishedAt: string | null;
  lastRunSlot: SlotId | null;
  lastRunStatus: RunStatus | null;
  ageMin: number | null;
  /** Scheduled slots after the last healthy run that are already past (with a 15-min grace each). */
  missedRuns: number;
  /** Consecutive DEGRADED runs ending at the last run. */
  degradedStreak: number;
  checkedAt: string;
}

/** OK or DEGRADED, scanned at least one pool (unless the universe is empty), circuit breaker not tripped. */
export function isHealthyRun(r: Pick<RunFile, "status" | "pools" | "statusReasons">): boolean {
  if (r.status === "FAILED") return false;
  if ((r.pools?.universeSize ?? 0) > 0 && (r.pools?.scanned ?? 0) === 0) return false;
  if ((r.statusReasons ?? []).some((s) => s.startsWith("circuit breaker"))) return false;
  return true;
}

/** The likely cause of a DEGRADED streak, from the newest run's reasons, for the issue title (" (CoinGecko call budget)"). */
function streakCause(r: RunFile | null): string {
  const reasons = r?.statusReasons ?? [];
  if (reasons.some((x) => /budget cap|CoinGecko call cap/.test(x))) return " (CoinGecko call budget: pools left for the next run)";
  if (reasons.some((x) => /Solana RPC|PENDING/.test(x))) return " (Solana RPC errors)";
  return reasons[0] ? ` (${reasons[0].slice(0, 80)})` : "";
}

export function checkWatchdog(dir: string, now: Date = new Date(), staleAfterMin = STALE_AFTER_MIN, degradedStreakLimit = DEGRADED_STREAK_LIMIT): WatchdogResult {
  const store = new DataStore(dir);
  const slots = store.listRunSlots();
  let lastRun: RunFile | null = null;
  let lastOk: RunFile | null = null;
  let degradedStreak = 0;
  let streakOpen = true;
  for (let i = slots.length - 1; i >= 0; i--) {
    const r = store.readRun(slots[i]);
    if (!r) continue;
    lastRun ??= r;
    if (streakOpen) {
      if (r.status === "DEGRADED") degradedStreak++;
      else streakOpen = false;
    }
    if (!lastOk && isHealthyRun(r)) lastOk = r;
    if (lastOk && !streakOpen) break;
  }
  const ageMin = lastOk ? Math.floor((now.getTime() - Date.parse(lastOk.finishedAt)) / 60_000) : null;
  // A slot counts as missed once it is 15 minutes past (cron jitter grace).
  const missed = lastOk ? slotsBetween(lastOk.slot, new Date(now.getTime() - 15 * 60_000)).length : 0;
  const reason =
    ageMin === null
      ? "no healthy run on record"
      : ageMin > staleAfterMin
        ? `last healthy run ${ageMin} min ago`
        : degradedStreak >= degradedStreakLimit
          ? `${degradedStreak} runs in a row DEGRADED${streakCause(lastRun)}`
          : null;
  return {
    stale: reason !== null,
    reason,
    lastSuccessSlot: lastOk?.slot ?? null,
    lastSuccessFinishedAt: lastOk?.finishedAt ?? null,
    lastRunSlot: lastRun?.slot ?? null,
    lastRunStatus: lastRun?.status ?? null,
    ageMin,
    missedRuns: missed,
    degradedStreak,
    checkedAt: now.toISOString(),
  };
}
