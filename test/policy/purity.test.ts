/**
 * decide() is pure: it reads no clock, randomness, network or environment, never mutates its inputs, and its
 * output does not depend on the order of observations. Property-style checks over seeded permutations.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { decide } from "../../agent/policy/decide";
import { loadPolicyV1 } from "../../agent/policy/policy";
import type { DecideState, Observations } from "../../agent/types";
import { ansem, buffet, grok, observations, syntheticAdd, syntheticShift, tit1, tit2, zoth1, zoth2, zothAdd, POOLS } from "./build";

const policy = loadPolicyV1();

function deepFreeze<T>(x: T): T {
  if (x && typeof x === "object" && !Object.isFrozen(x)) {
    Object.freeze(x);
    for (const v of Object.values(x as Record<string, unknown>)) deepFreeze(v);
  }
  return x;
}

/** Mulberry32: seeded PRNG for reproducible permutations (test-side only). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(xs: T[], r: () => number): T[] {
  const a = xs.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function scenario(): { prev: DecideState; obs: Observations } {
  const first = decide({ cases: {} }, observations("2026-12-02T18:22:00Z", [tit1(), zoth1()]), policy);
  const obs = observations(
    "2026-12-03T02:30:00Z",
    [buffet(), zoth2(), tit2(), grok(), ansem(), syntheticShift(buffet(), "p2", "2026-12-02T09:00:00Z")],
    [zothAdd(), syntheticAdd(POOLS.zoth, "SYNTHETICadder", 640, "2026-12-02T20:00:00Z", "p"), syntheticAdd(POOLS.buffet, "SYNTHETICadder", 900, "2026-12-02T10:00:00Z", "q")],
  );
  return { prev: first.stateNext, obs };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("decide() purity", () => {
  it("reads no clock, randomness, network or env (they throw) and does not mutate frozen inputs", () => {
    const { prev, obs } = scenario();
    const expected = JSON.stringify(decide(prev, obs, policy));
    deepFreeze(prev);
    deepFreeze(obs);
    const frozenPolicy = deepFreeze(JSON.parse(JSON.stringify(policy)));
    const boom = (what: string) => () => {
      throw new Error(`decide read ${what}`);
    };
    vi.spyOn(Date, "now").mockImplementation(boom("Date.now"));
    vi.spyOn(Math, "random").mockImplementation(boom("Math.random"));
    vi.spyOn(performance, "now").mockImplementation(boom("performance.now"));
    vi.stubGlobal("fetch", boom("fetch"));
    const realEnv = process.env;
    process.env = new Proxy({} as NodeJS.ProcessEnv, { get: boom("process.env"), has: boom("process.env") });
    let out: string;
    try {
      out = JSON.stringify(decide(prev, obs, frozenPolicy));
    } finally {
      process.env = realEnv;
    }
    expect(out).toBe(expected);
  });

  it("output is identical under different system clocks", () => {
    const { prev, obs } = scenario();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2001-01-01T00:00:00Z"));
    const a = JSON.stringify(decide(prev, obs, policy));
    vi.setSystemTime(new Date("2039-06-30T12:00:00Z"));
    const b = JSON.stringify(decide(prev, obs, policy));
    expect(a).toBe(b);
  });

  it("property: any order of removals and adds gives byte-identical output (64 seeded permutations)", () => {
    const { prev, obs } = scenario();
    const expected = JSON.stringify(decide(prev, obs, policy));
    for (let seed = 1; seed <= 64; seed++) {
      const r = rng(seed);
      const o: Observations = { ...obs, removals: shuffle(obs.removals, r), adds: shuffle(obs.adds, r) };
      expect(JSON.stringify(decide(prev, o, policy)), `seed ${seed}`).toBe(expected);
    }
  });

  it("property: for random subsets, re-deciding on the produced state yields no findings and the same state", () => {
    const { prev, obs } = scenario();
    for (let seed = 1; seed <= 32; seed++) {
      const r = rng(1000 + seed);
      const o: Observations = { ...obs, removals: obs.removals.filter(() => r() < 0.6), adds: obs.adds.filter(() => r() < 0.6) };
      const first = decide(prev, o, policy);
      const second = decide(first.stateNext, o, policy);
      expect(second.findings, `seed ${seed}`).toEqual([]);
      expect(second.stateNext).toEqual(first.stateNext);
    }
  });
});
