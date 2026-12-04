/**
 * The newest catch's line, drawn on first view: the pieces that move are the recorded step geometry cut apart
 * (same points), the trip lands on the level the transaction left, and the CSS plays the schedule in motion.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stepGeometry, tripDrawPlan, VB_W, type TripEvent } from "../../src/components/tripline-geometry";
import { DUR, TRIP_DONE_MS, TRIP_DRAW } from "../../src/lib/motion";

const H = 88;
const w = { fromMs: Date.parse("2026-12-04T11:59:00Z"), toMs: Date.parse("2026-12-04T14:36:00Z") };
const removal = (sharePct: number | null, atIso = "2026-12-04T14:02:00Z"): TripEvent => ({
  id: "sig",
  atMs: Date.parse(atIso),
  sharePct,
  kind: "remove",
  severity: "CRITICAL",
});

const points = (d: string) => [...d.matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) => [Number(m[1]), Number(m[2])]);

describe("tripDrawPlan", () => {
  for (const share of [99.95, 62.5, 12, 0.4]) {
    it(`is the recorded step cut where it moves (removal of ${share}%)`, () => {
      const ev = removal(share);
      const g = stepGeometry([ev], w, H);
      const p = tripDrawPlan([ev], w, H)!;
      // taut + kink + rest, joined, visit exactly the recorded path's points in order.
      const joined = [...points(p.taut), ...points(p.kink).slice(1), ...points(p.rest).slice(1)];
      expect(joined).toEqual(points(g.d));
      expect(points(p.rest).at(-1)![0]).toBe(VB_W);
    });
  }

  it("lands on the level the removal left, and is lifted to level 1 before the trip", () => {
    const ev = removal(62.5);
    const g = stepGeometry([ev], w, H);
    const p = tripDrawPlan([ev], w, H)!;
    expect(p.levelAfter).toBeCloseTo(1 - 0.625, 10);
    expect(p.levelAfter).toBe(g.endLevel);
    expect(p.endYPct).toBe(g.endYPct);
    expect(p.xPct).toBe(g.marks[0].xPct);
    // Before the trip the rest of the line sits at level 1: end + lift = start.
    expect(p.endYPct + p.liftPct).toBeCloseTo(p.startYPct, 10);
    // The drop is the share removed of the drawable height (pad 6 top and bottom).
    expect(((p.endYPct - p.startYPct) / 100) * H).toBeCloseTo(0.625 * (H - 12), 10);
  });

  it("draws nothing to trip when nothing was removed (a 0% or unknown share leaves the line taut)", () => {
    for (const share of [0, null]) {
      const p = tripDrawPlan([removal(share)], w, H)!;
      expect(p.liftPct).toBe(0);
      expect(p.levelAfter).toBe(1);
    }
  });

  it("leaves lines it cannot draw honestly static", () => {
    expect(tripDrawPlan([], w, H)).toBeNull();
    expect(tripDrawPlan([removal(50), { ...removal(20), id: "b" }], w, H)).toBeNull();
    expect(tripDrawPlan([{ ...removal(50), kind: "refill" }], w, H)).toBeNull();
    expect(tripDrawPlan([removal(50, "2026-12-04T15:00:00Z")], w, H)).toBeNull(); // after the window
  });

  it("leaves a disputed line static, so its ghost step (CoinGecko's implied depth) is never dropped", () => {
    const disputed = { ...removal(40), disputed: true, ghostSharePct: 90 };
    expect(stepGeometry([disputed], w, H).ghostD).not.toBeNull();
    expect(tripDrawPlan([disputed], w, H)).toBeNull();
    // Disputed without a ghost figure has nothing extra to draw: it still plays.
    expect(tripDrawPlan([{ ...removal(40), disputed: true, ghostSharePct: null }], w, H)).not.toBeNull();
  });

  it("names where the kink starts and ends, for the dash phase of the cut pieces", () => {
    const p = tripDrawPlan([removal(62.5)], w, H)!;
    expect(points(p.kink)[0][0]).toBe(p.x);
    expect(points(p.rest)[0][0]).toBe(p.x2);
  });
});

describe("the schedule", () => {
  const css = readFileSync(new URL("../../src/app/globals.css", import.meta.url), "utf8");
  const ms = (name: string) => Number(new RegExp(`--dur-${name}:\\s*(\\d+)ms`).exec(css)?.[1]);

  it("uses only motion tokens, and the CSS tokens are the ones in motion.ts", () => {
    for (const [k, v] of Object.entries(DUR)) expect(ms(k)).toBe(v);
    const tokens = new Set<number>(Object.values(DUR));
    for (const v of Object.values(TRIP_DRAW)) expect(tokens.has(v)).toBe(true);
  });

  it("trips the moment the line arrives and is over in two slow steps (840 ms)", () => {
    expect(TRIP_DRAW.tripAt).toBe(TRIP_DRAW.sweep);
    expect(TRIP_DONE_MS).toBe(DUR.slow * 2);
  });

  it("plays the trip pieces in the CSS with those timings", () => {
    const rule = (cls: string) => new RegExp(`\\[data-draw="play"\\] \\.${cls} \\{\\s*animation: ([^;]+);`).exec(css)?.[1];
    expect(rule("trip-reveal")).toBe("trip-reveal var(--dur-slow) var(--ease-in-out) both");
    expect(rule("trip-reveal-inner")).toBe("trip-reveal-inner var(--dur-slow) var(--ease-in-out) both");
    expect(rule("trip-fall")).toBe("trip-fall var(--dur-slow) var(--ease-out) var(--dur-slow) both");
    expect(rule("trip-kink")).toBe("trip-kink var(--dur-slow) var(--ease-out) var(--dur-slow) both");
    expect(rule("trip-tremble")).toBe("trip-tremble var(--dur-quick) var(--ease-in-out) var(--dur-slow) 1");
    expect(rule("trip-flag")).toBe("trip-flag var(--dur-base) var(--ease-out) var(--dur-slow) both");
    expect(rule("trip-cap")).toBe("trip-appear var(--dur-quick) var(--ease-out) var(--dur-slow) both");
  });

  it("never blanks the headline while it waits", () => {
    expect(css).toMatch(/\[data-draw="wait"\]\[data-draw-from="load"\] \.trip-settle \{\s*opacity: 0\.35;/);
    expect(css).toMatch(/@keyframes trip-settle \{\s*from \{\s*opacity: 0\.35;/);
  });
});
