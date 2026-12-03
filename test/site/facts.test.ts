/**
 * Plain facts (src/lib/facts.ts) on live alert records copied from the public data branch (test/site/fixtures/facts):
 *  - pqc-alert.json: PQC / SOL, the creator removed >99.9% 35 min after creating the pool; no candle after it.
 *  - pqc-aftermath-1h.json: its 1-hour aftermath record.
 *  - beast-refill-alert.json: BEAST / SOL, with a candle after the removal and a refill earlier in its case episode.
 * Every fact is a receipt over stored evidence; a fact the evidence does not support is null.
 */
import { describe, expect, it } from "vitest";
import type { AftermathFile, AlertFile } from "../../agent/types";
import { alertFacts, changeWords, factChips, plainDuration, shareWord, shortAmount, shortUsd, SHARE_WORD_THRESHOLDS } from "../../src/lib/facts";
import { display } from "../../src/lib/receipts";
import pqcJson from "./fixtures/facts/pqc-alert.json";
import pqcAfJson from "./fixtures/facts/pqc-aftermath-1h.json";
import beastJson from "./fixtures/facts/beast-refill-alert.json";

const pqc = pqcJson as unknown as AlertFile;
const pqcAf = pqcAfJson as unknown as AftermathFile;
const beast = beastJson as unknown as AlertFile;

describe("shareWord", () => {
  it("uses the policy's own thresholds", () => {
    expect(SHARE_WORD_THRESHOLDS.map((t) => t.minPct)).toEqual([90, 75, 25]);
    expect(shareWord(99.99)).toBe("basically all");
    expect(shareWord(90)).toBe("basically all");
    expect(shareWord(89.9)).toBe("most");
    expect(shareWord(75)).toBe("most");
    expect(shareWord(30)).toBe("a lot");
    expect(shareWord(10)).toBe("some");
  });
});

describe("plainDuration", () => {
  it("reads like a person would say it", () => {
    expect(plainDuration(2088)).toBe("35 min");
    expect(plainDuration(42)).toBe("42 s");
    expect(plainDuration(7300)).toBe("2 h 2 min");
    expect(plainDuration(3 * 86400 + 3600)).toBe("3 days 1 h");
    expect(plainDuration(-1)).toBe("n/a");
  });
});

describe("alertFacts on PQC (live sample)", () => {
  const f = alertFacts(pqc, { aftermath: [pqcAf] });

  it("states dollars first, with the SOL amount, the share and the SOL price used, each with its receipt", () => {
    expect(f.dollarsOut?.id).toBe("e31");
    expect(display(f.dollarsOut!)).toBe("$16,982");
    expect(f.dollarsOut?.inputs.map((i) => i.id)).toEqual(["e21", "e9"]);
    expect(display(f.amountOut!)).toBe("253.3228 SOL");
    expect(display(f.share!)).toBe(">99.9%");
    expect(f.shareWords?.value).toBe("basically all");
    expect(f.shareWords?.origin).toBe("computation");
    expect(f.shareWords?.inputs[0].id).toBe("e22");
    expect(f.solPrice?.id).toBe("e9");
    expect(f.potBefore?.id).toBe("e19");
    expect(Math.round(f.potBeforeUsd!.value as number)).toBe(16983);
    expect(f.potBeforeUsd?.inputs.map((i) => i.id)).toEqual(["e19", "e9"]);
  });

  it("says who created the pool and that the same wallet removed, from the alert record and the context row", () => {
    expect(f.poolCreatedAt?.value).toBe("2026-12-03T07:16:16Z");
    expect(f.poolCreatedAt?.origin).toBe("record");
    expect(f.poolCreatedAt?.recordKind).toBe("alert");
    expect(f.poolCreatedAt?.jsonPointer).toBe("/pool/poolCreatedAt");
    expect(f.poolCreator?.value).toBe("FQbsgYP7RGdVmpU1c2u8T4aTswxsK7qNA9p7dxwih617");
    expect(f.creatorIsRemover?.id).toBe("e51");
    expect(f.creatorIsRemover?.value).toBe(true);
    expect(f.remover?.value).toBe(f.poolCreator?.value);
  });

  it("computes the pot's lifetime from creation to removal, with both inputs", () => {
    expect(f.potLifetime?.value).toBe(2088);
    expect(plainDuration(f.potLifetime!.value as number)).toBe("35 min");
    expect(f.potLifetime?.origin).toBe("computation");
    expect(f.potLifetime?.inputs.map((i) => i.id)).toEqual(["e6", f.poolCreatedAt!.id]);
  });

  it("uses the candle before and CoinGecko's price after the removal (no candle after: nobody traded)", () => {
    expect(f.priceBefore?.id).toBe("e45");
    expect(f.priceAfter?.id).toBe("e39");
    expect(f.priceAfterKind).toBe("reported");
    expect(f.priceChange?.origin).toBe("computation");
    expect(f.priceChange?.value as number).toBeLessThan(-99.99);
    expect(display(f.priceChange!)).toBe("<-99.9%");
  });

  it("reads the pot now from the newest record (the 1-hour aftermath) and what share is left", () => {
    expect(f.moneyLeftFrom).toBe("aftermath-1h");
    expect(f.moneyLeft?.packId).toBe(pqcAf.evidence.id);
    expect(f.moneyLeftUsd?.origin).toBe("computation");
    expect(f.moneyLeftUsd?.inputs.map((i) => i.id)).toEqual([pqcAf.values.quoteVaultNow, "e9"]);
    expect(f.leftShare?.value as number).toBeLessThan(0.001);
  });

  it("knows whether anything was put back, from the aftermath record", () => {
    expect(f.putBack?.packId).toBe(pqcAf.evidence.id);
    expect(f.anythingPutBack?.value).toBe(false);
  });

  it("without the aftermath, falls back to the alert's own reading", () => {
    const g = alertFacts(pqc);
    expect(g.moneyLeftFrom).toBe("alert");
    expect(g.moneyLeft?.id).toBe("e42");
    expect(g.moneyLeftUsd?.id).toBe("e43");
    expect(g.putBack).toBeNull();
    expect(g.anythingPutBack).toBeNull();
  });

  it("ignores aftermath records of another alert", () => {
    const g = alertFacts(pqc, { aftermath: [{ ...pqcAf, alertId: "other" }] });
    expect(g.moneyLeftFrom).toBe("alert");
  });
});

describe("alertFacts on BEAST (live sample with a candle after the removal)", () => {
  const f = alertFacts(beast);
  it("uses the stored price change row when there is a candle after", () => {
    expect(f.priceAfterKind).toBe("candle-after");
    expect(f.priceAfter?.key).toBe("price.after");
    expect(f.priceChange?.key).toBe("price.changePct");
    expect(display(f.priceChange!)).toBe("7%");
  });
  it("does not read the case's refill rows as 'put back since this removal' (they count from the episode start)", () => {
    expect(f.putBack).toBeNull();
    expect(f.anythingPutBack).toBeNull();
  });
});

describe("alertFacts omits what the evidence does not support", () => {
  it("drops creation, lifetime, prices and pot facts when their rows are absent", () => {
    const keep = new Set(["event.blockTimestamp", "event.txFrom", "quoteRemoved", "quoteRemovedUsd", "sharePct"]);
    const bare = {
      ...pqc,
      pool: { ...pqc.pool, poolCreatedAt: null, origin: null },
      poolNow: { reportedReserveUsdEvidenceId: null, quoteVaultNowEvidenceId: null, baseVaultNowEvidenceId: null },
      evidence: { ...pqc.evidence, rows: pqc.evidence.rows.filter((r) => keep.has(r.key)) },
    } as AlertFile;
    const f = alertFacts(bare);
    expect(f.dollarsOut).not.toBeNull();
    expect(f.shareWords?.value).toBe("basically all");
    for (const k of ["poolCreatedAt", "poolCreator", "creatorIsRemover", "potLifetime", "priceBefore", "priceAfter", "priceChange", "moneyLeft", "moneyLeftUsd", "leftShare", "solPrice", "potBefore", "potBeforeUsd", "putBack"] as const) {
      expect(f[k], k).toBeNull();
    }
  });
  it("never computes a lifetime when the creation time is after the removal", () => {
    const f = alertFacts({ ...pqc, pool: { ...pqc.pool, poolCreatedAt: "2026-12-03T08:00:00Z" } });
    expect(f.potLifetime).toBeNull();
  });
});

describe("short display strings", () => {
  it("never shows more than the value", () => {
    expect(shortAmount(253.322825877, "SOL")).toBe("253.32 SOL");
    expect(shortAmount(1140.22596066, "SOL")).toBe("1,140.22 SOL");
    expect(shortAmount(25000.9, "SOL")).toBe("25,000 SOL");
    expect(shortAmount(3.3e-8, "SOL")).toBe("0.000000033 SOL");
    expect(shortAmount(0, "SOL")).toBe("0 SOL");
    expect(shortUsd(16982.508)).toBe("$16,982");
    expect(shortUsd(67.0389)).toBe("$67");
    expect(shortUsd(4.567)).toBe("$4.56");
    expect(shortUsd(0.0000455)).toBe("$0.000045");
    expect(changeWords(-99.9994)).toBe("fell >99.9%");
    expect(changeWords(-42.7)).toBe("fell 42%");
    expect(changeWords(7.09)).toBe("rose 7%");
    expect(changeWords(-3.25)).toBe("fell 3.2%");
  });
});

describe("factChips", () => {
  it("gives PQC three chips, each on its receipt; an emptied pot names what is left, not a quoted price", () => {
    const f = alertFacts(pqc, { aftermath: [pqcAf] });
    const chips = factChips(f);
    expect(chips.map((c) => c.text)).toEqual(["Creator took it out", "Pot was 35 min old", "Almost nothing left"]);
    expect(chips.map((c) => c.kind)).toEqual(["creator-removed", "pot-age", "pot-empty"]);
    expect(chips[0].r.id).toBe("e51");
    expect(chips[2].r).toBe(f.leftShare);
  });
  it("shows the price chip when money is still in the pot (BEAST, 31% taken)", () => {
    const chips = factChips(alertFacts(beast));
    expect(chips.find((c) => c.kind === "pot-empty")).toBeUndefined();
    expect(chips.find((c) => c.kind === "price")?.text).toBe("Price rose 7%");
  });
});

describe("case window rows written before the fix (live PQC e60/e61)", () => {
  it("say which window they count, so '0 removals' never sits unexplained beside a case holding this removal", async () => {
    const { fromEvidence } = await import("../../src/lib/receipts");
    const e60 = fromEvidence(pqc.evidence, "case.removalCount24h")!;
    expect(e60.value).toBe(0);
    expect(e60.label).toMatch(/before this removal/);
    const fixed = { ...pqc.evidence, rows: pqc.evidence.rows.map((r) => (r.key === "case.removalCount24h" ? { ...r, value: 1, formula: "count of case.removals in window (ending at the later of the run start and the newest removal)" } : r)) };
    expect(fromEvidence(fixed, "case.removalCount24h")!.label).not.toMatch(/before this removal/);
  });
});
