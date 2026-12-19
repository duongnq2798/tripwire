/**
 * Which detail pages the static archive keeps. Every alert, run and pool page carries its receipts inline (about
 * 2 MB of HTML each), so all of them would be about 27 GB. The archive keeps the newest alerts and runs, the pools
 * those alerts name, and every page linked from the README, articles and the submission. Every record, kept here or
 * not, stays in the public data branch on GitHub. Server only (build time).
 */
import "server-only";
import { listAlerts, listRuns } from "./data";

export const KEEP_NEWEST_ALERTS = 100;
export const KEEP_NEWEST_RUNS = 96;

/** Pages linked from outside (README, articles, submission): kept whatever their age. */
const PINNED_ALERTS = [
  "4idAKX4r35Q6Zc1n4i2CjC2kFhV1VfzG3ZJJxkCUK5LZHzBNydGsepanba9zpPzxQ5gMwwpDccmegPrA56fVHLh7",
  "35z9jV5WFVfD3amzZ4sCL2TBZt2112es2CWpHUeQTdpV9LTzsp9KtqMSfH2suLu16FY7WaKNVY7nVjS4jcgwDni8",
  "2qb1nj3gtD8qmMA3kA1gZo9KhhJtv1bLYj44NYGoSL9BW1XCnuhZXffA6XMbqdWpqWkA7LwbE5YQ82feBkkMjypJ",
];
const PINNED_RUNS = ["2026-12-04T17:37"];

export async function keptAlerts(): Promise<Set<string>> {
  const { items } = await listAlerts();
  const newest = [...items].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  const ids = new Set(newest.slice(0, KEEP_NEWEST_ALERTS).map((a) => a.id));
  for (const id of PINNED_ALERTS) if (items.some((a) => a.id === id)) ids.add(id);
  return ids;
}

export async function keptPools(): Promise<Set<string>> {
  const { items } = await listAlerts();
  const ids = await keptAlerts();
  return new Set(items.filter((a) => ids.has(a.id)).map((a) => a.pool));
}

export async function keptRunSlots(): Promise<Set<string>> {
  const { items } = await listRuns();
  const slots = new Set(items.slice(-KEEP_NEWEST_RUNS).map((r) => r.slot as string));
  for (const s of PINNED_RUNS) if (items.some((r) => r.slot === s)) slots.add(s);
  return slots;
}
