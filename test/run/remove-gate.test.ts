/**
 * The quiet gate (agent/remove-gate.ts): which kept-on-watch pools get a CoinGecko removal scan. A skip must only
 * ever mean "both vaults hold exactly what they held at the last complete scan"; whenever the gate cannot tell,
 * or the scan is owed or old, it scans.
 */
import { describe, expect, it } from "vitest";
import { INDEX_LAG_MINUTES, QUIET_RESCAN_HOURS, baselineAfterScan, quietNote, removeGateDecision, type RemoveGateInput } from "../../agent/remove-gate";
import { GAP_MS, cursorAfterRemoveScan, removeScanPlan } from "../../agent/run";
import type { PoolCursor, RemoveGateCheck } from "../../agent/types";

const NOW = "2026-12-03T15:22:00.000Z";
const Q = "QVault11111111111111111111111111111111111111";
const B = "BVault11111111111111111111111111111111111111";
const input: RemoveGateInput = {
  pool: "Pool1111111111111111111111111111111111111111",
  quoteVault: Q,
  baseVault: B,
  baseline: { quote: { account: Q, amountRaw: "1159" }, base: { account: B, amountRaw: "9007199254740993" }, at: "2026-12-03T14:52:00.000Z", confirmedAt: "2026-12-03T15:07:00.000Z" },
  quoteNowRaw: "1159",
  baseNowRaw: "9007199254740993",
  owed: false,
  lastScannedAt: "2026-12-03T15:07:00.000Z",
};

describe("removeGateDecision", () => {
  it("skips only when both vaults exactly equal a confirmed baseline", () => {
    expect(removeGateDecision(input, NOW)).toEqual({ decision: "skip", reasons: ["unchanged"] });
  });
  it("scans while the baseline is unconfirmed: a removal just before the reading may not be indexed yet", () => {
    const { confirmedAt: _c, ...unconfirmed } = input.baseline!;
    void _c;
    expect(removeGateDecision({ ...input, baseline: unconfirmed }, NOW).reasons).toEqual(["unconfirmed"]);
    // A confirmation less than INDEX_LAG_MINUTES after the reading does not count.
    const early = new Date(Date.parse(input.baseline!.at) + (INDEX_LAG_MINUTES - 1) * 60_000).toISOString();
    expect(removeGateDecision({ ...input, baseline: { ...input.baseline!, confirmedAt: early } }, NOW).reasons).toEqual(["unconfirmed"]);
  });
  it("scans on any change in either vault, compared exactly (beyond 2^53 too)", () => {
    expect(removeGateDecision({ ...input, quoteNowRaw: "1158" }, NOW).reasons).toEqual(["changed"]);
    expect(removeGateDecision({ ...input, quoteNowRaw: "1160" }, NOW).reasons).toEqual(["changed"]);
    expect(removeGateDecision({ ...input, baseNowRaw: "9007199254740994" }, NOW).reasons).toEqual(["changed"]);
  });
  it("scans when it cannot tell: no vault, a missing reading, no baseline or a different account", () => {
    expect(removeGateDecision({ ...input, quoteVault: null }, NOW).reasons).toEqual(["no-vault"]);
    expect(removeGateDecision({ ...input, quoteNowRaw: null }, NOW).reasons).toEqual(["no-reading"]);
    expect(removeGateDecision({ ...input, baseNowRaw: null }, NOW).reasons).toEqual(["no-reading"]);
    expect(removeGateDecision({ ...input, baseline: null }, NOW).reasons).toEqual(["no-baseline"]);
    expect(removeGateDecision({ ...input, quoteVault: B }, NOW).reasons).toEqual(["no-baseline"]);
    expect(removeGateDecision({ ...input, baseline: { ...input.baseline!, base: null } }, NOW).reasons).toEqual(["no-baseline"]);
  });
  it("never skips on the quote vault alone (a removal can take one side only)", () => {
    const q = { ...input, baseVault: null, baseNowRaw: null, baseline: { ...input.baseline!, base: null } };
    expect(removeGateDecision(q, NOW).reasons).toEqual(["no-vault"]);
  });
  it("scans a pool whose scan is owed (rolled over or held), even when unchanged", () => {
    expect(removeGateDecision({ ...input, owed: true }, NOW).reasons).toEqual(["owed"]);
  });
  it("scans a quiet pool once its last real scan is QUIET_RESCAN_HOURS old, or was never made", () => {
    const old = new Date(Date.parse(NOW) - QUIET_RESCAN_HOURS * 3600_000).toISOString();
    expect(removeGateDecision({ ...input, lastScannedAt: old }, NOW).reasons).toEqual(["stale"]);
    const recent = new Date(Date.parse(NOW) - QUIET_RESCAN_HOURS * 3600_000 + 60_000).toISOString();
    expect(removeGateDecision({ ...input, lastScannedAt: recent }, NOW).decision).toBe("skip");
    expect(removeGateDecision({ ...input, lastScannedAt: null }, NOW).reasons).toEqual(["stale"]);
  });
});

describe("baselineAfterScan", () => {
  const T0 = "2026-12-03T15:07:00.000Z";
  const T1 = "2026-12-03T15:22:00.000Z";
  const fresh = { ...input, baseline: null };
  it("a first reading starts an unconfirmed baseline; nothing when a reading is missing", () => {
    expect(baselineAfterScan(fresh, T0)).toEqual({ quote: { account: Q, amountRaw: "1159" }, base: { account: B, amountRaw: "9007199254740993" }, at: T0 });
    expect(baselineAfterScan({ ...fresh, baseNowRaw: null }, T0)).toBeNull();
    expect(baselineAfterScan({ ...fresh, baseVault: null, baseNowRaw: null }, T0)).toBeNull();
  });
  it("the same amounts at a later scan keep the reading time and confirm it once INDEX_LAG_MINUTES have passed", () => {
    const b0 = baselineAfterScan(fresh, T0)!;
    const b1 = baselineAfterScan({ ...input, baseline: b0 }, T1)!;
    expect(b1).toEqual({ ...b0, confirmedAt: T1 });
    expect(removeGateDecision({ ...input, baseline: b1, lastScannedAt: T1 }, "2026-12-03T15:37:00.000Z").decision).toBe("skip");
    // Too soon after the reading: kept, not confirmed.
    const soon = new Date(Date.parse(T0) + 60_000).toISOString();
    expect(baselineAfterScan({ ...input, baseline: b0 }, soon)).toEqual(b0);
  });
  it("new amounts start a new, unconfirmed baseline", () => {
    const b0 = { ...baselineAfterScan(fresh, T0)!, confirmedAt: T1 };
    expect(baselineAfterScan({ ...input, baseline: b0, quoteNowRaw: "1000" }, T1)).toEqual({ quote: { account: Q, amountRaw: "1000" }, base: { account: B, amountRaw: "9007199254740993" }, at: T1 });
  });
});

describe("gap rule with quiet checks", () => {
  const cursor: PoolCursor = { lastRemoveTxSig: "sig1", lastRemoveAt: "2026-12-03T09:00:00.000Z", lastAddTxSig: null, lastAddAt: null, firstScannedAt: "2026-12-03T08:07:00.000Z", lastScannedAt: "2026-12-03T12:07:00.000Z" };
  const o = { inPrevUniverse: true, rolledOver: false, nowMs: Date.parse(NOW), backfillSince: "2026-12-02T15:22:00.000Z", backfillHours: 24 };
  it("a pool last scanned long ago is a gap, unless a quiet check since covers it", () => {
    expect(Date.parse(NOW) - Date.parse(cursor.lastScannedAt!)).toBeGreaterThan(GAP_MS);
    expect(removeScanPlan(cursor, o).gap).toBe(true);
    expect(removeScanPlan({ ...cursor, lastQuietAt: "2026-12-03T15:07:00.000Z" }, o).gap).toBe(false);
    expect(removeScanPlan({ ...cursor, lastQuietAt: "2026-12-03T13:07:00.000Z" }, o).gap).toBe(true);
  });
  it("a pool out of the previous universe is a gap whatever its quiet checks", () => {
    expect(removeScanPlan({ ...cursor, lastQuietAt: "2026-12-03T15:07:00.000Z" }, { ...o, inPrevUniverse: false }).gap).toBe(true);
  });
});

describe("cursorAfterRemoveScan keeps the add gate's state", () => {
  it("a complete removal scan no longer drops addGate and lastAddScannedAt", () => {
    const cursor: PoolCursor = {
      lastRemoveTxSig: null,
      lastRemoveAt: null,
      lastAddTxSig: null,
      lastAddAt: null,
      firstScannedAt: "2026-12-03T08:07:00.000Z",
      lastAddCheckedAt: "2026-12-03T15:07:00.000Z",
      lastAddScannedAt: "2026-12-03T14:07:00.000Z",
      addGate: { account: Q, amountRaw: "5", at: "2026-12-03T15:07:00.000Z" },
    };
    const next = cursorAfterRemoveScan(cursor, { complete: true, events: [] }, NOW)!;
    expect(next.addGate).toEqual(cursor.addGate);
    expect(next.lastAddScannedAt).toBe(cursor.lastAddScannedAt);
    expect(next.lastScannedAt).toBe(NOW);
  });
});

describe("quietNote", () => {
  it("counts quiet pools; null when nothing was gated", () => {
    const ch = (decision: "scan" | "skip"): RemoveGateCheck => ({ pool: "p", quoteVault: Q, baseVault: B, baselineQuoteRaw: "1", baselineBaseRaw: "1", baselineAt: NOW, quoteNowRaw: "1", baseNowRaw: "1", lastScannedAt: NOW, decision, reasons: decision === "skip" ? ["unchanged"] : ["changed"] });
    expect(quietNote([], 0)).toBeNull();
    expect(quietNote([ch("skip"), ch("skip"), ch("scan")], 1)).toBe("quiet gate: 3 kept-on-watch pools checked on Solana (1 RPC call), 2 with both vaults unchanged since a confirmed reading (no CoinGecko call), 1 scanned or queued");
  });
});
