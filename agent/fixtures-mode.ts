/**
 * Offline mode (`pnpm agent:once --fixtures`): every CoinGecko and RPC request is answered from the recorded
 * bodies in test/fixtures (real responses, see its README), with no network and no keys.
 */
import { FixtureStore } from "./sources/fixtures";
import type { PinnedEntry } from "./universe";

/** Logical time of the offline run: the scheduled slot just after the fixtures were recorded (03:29 UTC). */
export const FIXTURES_NOW = "2026-12-03T03:37:00.000Z";

/** The recorded pools/multi request lists the five fixture pools: they are the offline universe (pinned). */
export function fixturePinned(fs: FixtureStore): PinnedEntry[] {
  const multi = fs.bodies.find((b) => b.request.path?.includes("/pools/multi/"));
  if (!multi?.request.path) return [];
  return multi.request.path
    .split("/pools/multi/")[1]
    .split(",")
    .map((address) => ({ address, note: "recorded fixture pool" }));
}
