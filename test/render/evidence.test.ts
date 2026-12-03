/**
 * Evidence packs built from the recorded fixtures: every observed row must be reproducible from its receipt
 * (stored body + JSON pointer + sha256), and computed rows must cite rows of the same pack.
 */
import { describe, expect, it } from "vitest";
import { resolvePointer, rowByKey, withFindingRows } from "../../agent/evidence";
import { DAMM_V2_POOL_AUTHORITY, PROGRAMS } from "../../agent/constants";
import type { EvidencePack, Finding } from "../../agent/types";
import { allFixturePacks, buffetPack, loadFixture } from "./fixture-packs";

const packs = allFixturePacks();
const val = (p: EvidencePack, key: string) => rowByKey(p, key)?.value;

describe("evidence packs from fixtures", () => {
  it.each(Object.entries(packs))("%s: every observed row resolves in its stored body, sha256 matches", (_, pack) => {
    expect(pack.rows.length).toBeGreaterThan(15);
    pack.rows.forEach((r, i) => expect(r.id).toBe(`e${i + 1}`));
    for (const r of pack.rows) {
      if (r.kind !== "observed") continue;
      expect(r.bodyRef).toBeTruthy();
      expect(pack.bodies).toContain(r.bodyRef);
      const sb = loadFixture(r.bodyRef!.replace(/^fixtures\//, ""));
      expect(r.bodySha256).toBe(sb.bodySha256);
      expect(r.fetchedAt).toBe(sb.fetchedAt);
      expect(r.request).toEqual(sb.request);
      expect(JSON.stringify(r.request)).not.toMatch(/key|CG-/i);
      if (r.jsonPointer === null) continue;
      const got = resolvePointer(sb.body, r.jsonPointer);
      expect(got.found).toBe(true);
      if (typeof r.value === "number") expect(Number(got.value)).toBe(r.value);
      else if (r.value !== null) expect(String(got.value)).toBe(String(r.value));
    }
  });

  it.each(Object.entries(packs))("%s: computed rows are Tripwire computations citing rows of the pack", (_, pack) => {
    const ids = new Set(pack.rows.map((r) => r.id));
    for (const r of pack.rows.filter((x) => x.kind === "computed")) {
      expect(r.source).toBe("tripwire");
      expect(r.formula).toBeTruthy();
      for (const d of r.derivedFrom ?? []) if (/^e\d+$/.test(d)) expect(ids.has(d)).toBe(true);
    }
  });

  it("BUFFET: exact vault rows from the tx meta, share ~100%, reported vs onchain now", () => {
    const p = packs.buffet;
    expect(val(p, "quoteVault.pre")).toBe(1304.458186962);
    expect(val(p, "quoteVault.post")).toBe(0.000000006);
    expect(val(p, "quoteRemoved")).toBeCloseTo(1304.458186956, 9);
    expect(val(p, "sharePct") as number).toBeGreaterThan(99.9999);
    expect(val(p, "sharePct") as number).toBeLessThan(100);
    expect(val(p, "tx.signer")).toBe(val(p, "event.txFrom"));
    expect(val(p, "tx.program")).toBe(PROGRAMS.pumpswap);
    expect(val(p, "quoteRemovedUsd") as number).toBeCloseTo(1304.458186956 * 72.365121025642419, 2);
    expect(val(p, "pool.reportedReserveUsd")).toBe(88108.6121);
    expect(val(p, "quoteVault.now")).toBe(0.000020001);
    expect(val(p, "baseVault.now")).toBe(94.531101);
    expect(val(p, "tx.blockTimeDeltaSec")).toBe(0);
    expect(val(p, "price.beforeAt")).toBe(1796191500); // 06:05 candle: last one ending before 06:12:01
    expect(val(p, "price.afterAt")).toBe(1796199000); // 08:10: next candle with trades
    expect(val(p, "price.changePct") as number).toBeLessThan(-99);
    expect(val(p, "lp.burned")).toBe(24494.897427731);
    expect(val(p, "verification.status")).toBe("VERIFIED");
    // D0 does not apply to BUFFET: CoinGecko's figure is about twice the quote side.
    expect(val(p, "disputeRatio") as number).toBeCloseTo(1, 1);
  });

  it("TIT 18:34: dispute ratio > 3 (D0 input), decided on chain amounts", () => {
    expect(val(packs.tit2, "disputeRatio") as number).toBeGreaterThan(3);
    expect(val(packs.tit2, "quoteRemoved")).toBeCloseTo(186.891498603, 9);
    expect(val(packs.tit1, "sharePct") as number).toBeCloseTo(50, 6);
  });

  it("ZOTH first pull 23.5%, second ~100%", () => {
    expect(val(packs.zoth1, "sharePct") as number).toBeCloseTo(23.5, 1);
    expect(val(packs.zoth2, "sharePct") as number).toBeGreaterThan(99.9999);
  });

  it("DAMM v2: program and vault owner (pool authority), position NFT", () => {
    expect(val(packs.dammv2, "tx.program")).toBe(PROGRAMS["meteora-damm-v2"]);
    expect(val(packs.dammv2, "quoteVault.owner")).toBe(DAMM_V2_POOL_AUTHORITY);
    expect(val(packs.dammv2, "lp.kind")).toBe("position NFT closed");
  });

  it("canonical pump.fun pool: routine exit well under 1%", () => {
    expect(val(packs.canonical, "sharePct") as number).toBeLessThan(1);
  });

  it("is deterministic (same inputs → identical pack)", () => {
    expect(JSON.stringify(buffetPack())).toBe(JSON.stringify(buffetPack()));
  });

  it("withFindingRows appends severity and rules as computed rows citing the hit evidence", () => {
    const p = packs.buffet;
    const share = rowByKey(p, "sharePct")!.id;
    // synthetic finding (decide() is not under test here)
    const f: Finding = {
      id: p.id, type: "removal", slot: "2026-12-03T03:22", pool: "7ubHeKYycMAPennvz9HQwjrNxzcQr8Khz3SxHdih5G1X",
      remover: String(val(p, "event.txFrom")), caseId: "synthetic", txSig: p.id, rulesFired: ["V", "R2"],
      hits: [], severity: "CRITICAL", disputed: false, backfilled: true, alert: true, suppressedReason: null,
      caseTransition: { from: null, to: "open" }, evidenceIds: [share], policyVersion: "v1",
    };
    const q = withFindingRows(p, f);
    expect(q.rows.slice(0, p.rows.length)).toEqual(p.rows);
    expect(val(q, "finding.severity")).toBe("CRITICAL");
    expect(val(q, "finding.rules")).toBe("R2 DRAIN");
    expect(rowByKey(q, "finding.severity")!.derivedFrom).toEqual([share]);
  });
});
