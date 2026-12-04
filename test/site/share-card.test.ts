/**
 * The home share card's model (src/lib/share-card.ts): the card prints a number only from a complete alert listing,
 * with the UTC day it was read; everything else is the number-free fallback.
 */
import { describe, expect, it } from "vitest";
import { cardCount, cardDate, homeCardModel, withTimeout } from "../../src/lib/share-card";

const READ = Date.parse("2026-12-04T13:40:00Z");

describe("cardCount / cardDate", () => {
  it("prints the exact count, grouped", () => {
    expect(cardCount(7)).toBe("7");
    expect(cardCount(370)).toBe("370");
    expect(cardCount(12_045)).toBe("12,045");
  });
  it("prints the UTC day, and null for an invalid time", () => {
    expect(cardDate(READ)).toBe("4 Dec 2026");
    expect(cardDate(Date.parse("2026-12-03T23:59:59Z"))).toBe("3 Dec 2026");
    expect(cardDate(Date.parse("2026-12-04T00:00:00+07:00"))).toBe("3 Dec 2026");
    expect(cardDate(NaN)).toBeNull();
  });
});

describe("homeCardModel", () => {
  it("is live for a complete listing with at least one alert", () => {
    expect(homeCardModel({ alerts: 370, source: "index", readAtMs: READ })).toEqual({ kind: "live", count: "370", noun: "withdrawals", asOf: "4 Dec 2026" });
    expect(homeCardModel({ alerts: 1, source: "local-listing", readAtMs: READ })).toEqual({ kind: "live", count: "1", noun: "withdrawal", asOf: "4 Dec 2026" });
  });
  it("falls back when the read failed or timed out", () => {
    expect(homeCardModel(null)).toEqual({ kind: "fallback" });
  });
  it("falls back for partial listings (they would under-count)", () => {
    expect(homeCardModel({ alerts: 20, source: "fallback-feed", readAtMs: READ })).toEqual({ kind: "fallback" });
    expect(homeCardModel({ alerts: 1, source: "fallback-head", readAtMs: READ })).toEqual({ kind: "fallback" });
    expect(homeCardModel({ alerts: 0, source: "empty", readAtMs: READ })).toEqual({ kind: "fallback" });
  });
  it("falls back for zero, non-integer counts and an invalid read time", () => {
    expect(homeCardModel({ alerts: 0, source: "index", readAtMs: READ })).toEqual({ kind: "fallback" });
    expect(homeCardModel({ alerts: 2.5, source: "index", readAtMs: READ })).toEqual({ kind: "fallback" });
    expect(homeCardModel({ alerts: 5, source: "index", readAtMs: NaN })).toEqual({ kind: "fallback" });
  });
});

describe("withTimeout", () => {
  it("passes a fast answer through", async () => {
    await expect(withTimeout(Promise.resolve(3), 50)).resolves.toBe(3);
  });
  it("rejects a slow one", async () => {
    await expect(withTimeout(new Promise((r) => setTimeout(() => r(1), 200)), 20)).rejects.toThrow(/no answer/);
  });
});
