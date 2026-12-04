/**
 * The checks strip at the top of the home page: the most recent scheduled 15-minute slots, newest first, each
 * with what its run file says (or that there is no run file), and the next scheduled slot. Pure, and safe for
 * client bundles (no node:fs, no server-only imports): the server renders the strip from index/runs.json, and
 * the page refreshes it in the browser from the same public data branch (chain/head.json, then the run file).
 *
 * States use the heartbeat's definitions (src/lib/heartbeat.ts, docs/DESIGN.md 2.4). One addition keeps the
 * strip honest when the page itself is old: a slot without a run file is "missed" only when the data was read
 * at least MISSED_AFTER_MIN after the slot; until then it is "due" (no record yet), never assumed missed.
 */
import type { AnchorStatus, RunFile, RunStatus, SlotId } from "../../agent/types";
import type { RunIndexEntry } from "../../agent/act/index";
import { SCHEDULE_MINUTES } from "../../agent/schedule";
import { LATE_AFTER_MIN, MISSED_AFTER_MIN } from "./heartbeat";

/** The fields of one run that the strip shows (copied from the run file or its index entry, never computed). */
export interface StripRun {
  slot: SlotId;
  /** Data-branch path of the run file. */
  ref: string;
  hash: string;
  status: RunStatus;
  startedAt: string;
  attempt: number;
  /** /pools/scanned: pots read from CoinGecko. */
  scanned: number;
  /** length of /pools/quiet: kept-on-watch pots whose Solana balances matched a confirmed earlier reading. */
  quiet: number;
  /** /pools/universeSize: pots watched. */
  universe: number;
  /** length of /alerts. */
  alerts: number;
  anchor: AnchorStatus;
  memoSig: string | null;
}

export type CheckState = "ok" | "degraded" | "failed" | "due" | "missed";

export interface CheckTile {
  slot: SlotId;
  /** Scheduled time of the slot (ms). */
  atMs: number;
  state: CheckState;
  run: StripRun | null;
  /** Started more than LATE_AFTER_MIN after its slot. */
  late: boolean;
}

const SLOT_MS = 15 * 60_000;
const pad = (n: number) => String(n).padStart(2, "0");

export const slotMs = (slot: SlotId) => Date.parse(`${slot}:00.000Z`);
export const slotOfMs = (ms: number): SlotId => new Date(ms).toISOString().slice(0, 16);

/** "2026-12-04T14:37" → "runs/2026-12-04/1437.json" (the agent's run file path). */
export function runRefOf(slot: SlotId): string {
  return `runs/${slot.slice(0, 10)}/${slot.slice(11, 13)}${slot.slice(14, 16)}.json`;
}

export function stripRun(e: RunIndexEntry): StripRun {
  return {
    slot: e.slot,
    ref: e.ref,
    hash: e.hash,
    status: e.status,
    startedAt: e.startedAt,
    attempt: e.attempt,
    scanned: e.poolsScanned,
    quiet: e.poolsQuiet ?? 0,
    universe: e.universeSize,
    alerts: e.alerts,
    anchor: e.anchorStatus,
    memoSig: e.memoSig,
  };
}

/** The same fields read from a run file fetched in the browser (mirrors runIndexEntry in agent/act/index.ts). */
export function stripRunFromFile(run: RunFile): StripRun {
  return {
    slot: run.slot,
    ref: runRefOf(run.slot),
    hash: run.hash,
    status: run.status,
    startedAt: run.startedAt,
    attempt: run.attempt ?? 1,
    scanned: run.pools.scanned,
    quiet: run.pools.quiet?.length ?? 0,
    universe: run.pools.universeSize,
    alerts: run.alerts.length,
    anchor: run.anchor?.status ?? "pending",
    memoSig: run.memoSig,
  };
}

/** The latest scheduled slot at or before `ms` (UTC). */
export function slotAtOrBefore(ms: number): SlotId {
  const d = new Date(ms);
  const m = d.getUTCMinutes();
  const prior = [...SCHEDULE_MINUTES].reverse().find((x) => x <= m);
  const base = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours());
  const t = prior === undefined ? base - 3_600_000 + SCHEDULE_MINUTES[SCHEDULE_MINUTES.length - 1] * 60_000 : base + prior * 60_000;
  return slotOfMs(t);
}

/** The next scheduled slot strictly after `ms`, and its time. */
export function nextSlotAfter(ms: number): { slot: SlotId; atMs: number } {
  const atMs = slotMs(slotAtOrBefore(ms)) + SLOT_MS;
  return { slot: slotOfMs(atMs), atMs };
}

/** Time left to the next scheduled slot, "mm:ss" (rounded up, so it reads 00:01 until the slot, never 00:00 early). */
export function countdown(msLeft: number): string {
  const s = Math.max(0, Math.ceil(msLeft / 1000));
  return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
}

/**
 * The `n` most recent scheduled slots at or before `nowMs`, newest first.
 *  - `runs`: every run the caller knows of in that stretch (by slot);
 *  - `dataAsOfMs`: when those runs were read (server render time, or the browser's last refresh);
 *  - `since`: the first slot that was due (the automatic schedule's start); earlier slots are not shown.
 */
export function recentChecks(runs: StripRun[], nowMs: number, dataAsOfMs: number, since: SlotId | null, n = 6): CheckTile[] {
  const bySlot = new Map(runs.map((r) => [r.slot, r]));
  const out: CheckTile[] = [];
  if (!since) return out;
  for (let t = slotMs(slotAtOrBefore(nowMs)); out.length < n && t >= slotMs(since); t -= SLOT_MS) {
    const slot = slotOfMs(t);
    const run = bySlot.get(slot) ?? null;
    let state: CheckState;
    if (run) state = run.status === "OK" ? "ok" : run.status === "DEGRADED" ? "degraded" : "failed";
    else state = dataAsOfMs - t >= MISSED_AFTER_MIN * 60_000 ? "missed" : "due";
    const late = !!run && Date.parse(run.startedAt) - t > LATE_AFTER_MIN * 60_000;
    out.push({ slot, atMs: t, state, run, late });
  }
  return out;
}

/**
 * The second line of a due tile: "may start late" while the slot is recent enough that a late start is the likely
 * story (up to LATE_AFTER_MIN after it); after that the page only knows it has no record, so it says just that.
 */
export function dueNote(atMs: number, nowMs: number): "may start late" | "not on this page yet" {
  return nowMs - atMs <= LATE_AFTER_MIN * 60_000 ? "may start late" : "not on this page yet";
}

/** The newest slot with a run among `runs`, or null. */
export function newestRunSlot(runs: StripRun[]): SlotId | null {
  let best: SlotId | null = null;
  for (const r of runs) if (!best || r.slot > best) best = r.slot;
  return best;
}

/**
 * Whether the browser should look for a newer run now: only when a scheduled slot has passed that has no run on
 * the page yet, the tab is visible, and the last look was at least `minGapMs` ago (at most once a minute).
 */
export function shouldLook(runs: StripRun[], nowMs: number, lastLookMs: number | null, visible: boolean, minGapMs = 60_000): boolean {
  if (!visible) return false;
  if (lastLookMs !== null && nowMs - lastLookMs < minGapMs) return false;
  const newest = newestRunSlot(runs);
  return newest === null || slotAtOrBefore(nowMs) > newest;
}

/**
 * What to fetch once chain/head.json names `headSlot`: nothing (nothing newer), only that run's file (it is the
 * slot right after the newest run on the page), or the run index first (more than one slot may be new; reading
 * only the head's run would leave the slots in between unknown, and they must not be shown as missed).
 */
export function lookPlan(runs: StripRun[], headSlot: SlotId): "none" | "run" | "index" {
  const newest = newestRunSlot(runs);
  if (newest && headSlot <= newest) return "none";
  if (newest && slotMs(headSlot) - slotMs(newest) === SLOT_MS) return "run";
  return "index";
}

/** `runs` plus `more`, one per slot (a newer attempt of a slot replaces the older), sorted by slot. */
export function mergeRuns(runs: StripRun[], more: StripRun[]): StripRun[] {
  const bySlot = new Map(runs.map((r) => [r.slot, r]));
  for (const r of more) {
    const had = bySlot.get(r.slot);
    if (!had || r.attempt >= had.attempt) bySlot.set(r.slot, r);
  }
  return [...bySlot.values()].sort((a, b) => (a.slot < b.slot ? -1 : 1));
}

/** The runs the page needs to draw the strip at `nowMs` and for a while after (the last `keep` slots' worth). */
export function runsForStrip(runs: StripRun[], nowMs: number, keep = 12): StripRun[] {
  const from = slotMs(slotAtOrBefore(nowMs)) - keep * SLOT_MS;
  return runs.filter((r) => slotMs(r.slot) >= from);
}
