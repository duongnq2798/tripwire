/**
 * Plain facts (src/lib/facts.ts) on live alert records copied from the public data branch (test/site/fixtures/facts):
 *  - pqc-alert.json: PQC / SOL, the creator removed >99.9% 35 min after creating the pool; no candle after it.
 *  - pqc-aftermath-1h.json: its 1-hour aftermath record.
 *  - beast-refill-alert.json: BEAST / SOL, with a candle after the removal and a refill earlier in its case episode.
 *  - remover-<sig prefix>-alert.json / -aftermath-1h.json (9 Dec 2026): four alerts whose 1-hour record carries the
 *    remover's CoinGecko wallet PnL: 35z9 (bought 2, sold 0), 5Arf (bought 3, sold 1), 56it (wallet swapped 5
 *    tokens, not this one), 251A (no swaps at all).
 * Every fact is a receipt over stored evidence; a fact the evidence does not support is null.
 */
import { describe, expect, it } from "vitest";
import type { AftermathFile, AlertFile } from "../../agent/types";
import { alertFacts, REMOVER_NO_SWAP_REASON, changeWords, factChips, plainDuration, pricePair, shareWord, shortAmount, shortUsd, SHARE_WORD_THRESHOLDS, unitUsd } from "../../src/lib/facts";
import { display } from "../../src/lib/receipts";
import pqcJson from "./fixtures/facts/pqc-alert.json";
import pqcAfJson from "./fixtures/facts/pqc-aftermath-1h.json";
import beastJson from "./fixtures/facts/beast-refill-alert.json";
import r35Alert from "./fixtures/facts/remover-35z9jV5WFVfD-alert.json";
import r35Af from "./fixtures/facts/remover-35z9jV5WFVfD-aftermath-1h.json";
import r5aAlert from "./fixtures/facts/remover-5Arf9V6trbkk-alert.json";
import r5aAf from "./fixtures/facts/remover-5Arf9V6trbkk-aftermath-1h.json";
import r56Alert from "./fixtures/facts/remover-56itRbfitBDm-alert.json";
import r56Af from "./fixtures/facts/remover-56itRbfitBDm-aftermath-1h.json";
import r25Alert from "./fixtures/facts/remover-251ArofmnHxG-alert.json";
import r25Af from "./fixtures/facts/remover-251ArofmnHxG-aftermath-1h.json";

const pqc = pqcJson as unknown as AlertFile;
const pqcAf = pqcAfJson as unknown as AftermathFile;
const beast = beastJson as unknown as AlertFile;
const REMOVER = {
  "35z9jV5WFVfD": [r35Alert, r35Af],
  "5Arf9V6trbkk": [r5aAlert, r5aAf],
  "56itRbfitBDm": [r56Alert, r56Af],
  "251ArofmnHxG": [r25Alert, r25Af],
} as const;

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
  it("rounds SOL amounts like the evidence rows, and never lets a dollar total cross a line it did not reach", () => {
    expect(shortAmount(253.322825877, "SOL")).toBe("253.32 SOL");
    expect(shortAmount(1572.7293, "SOL")).toBe("1,572.73 SOL");
    expect(shortAmount(777.498, "SOL")).toBe("777.5 SOL");
    expect(shortAmount(3.3e-8, "SOL")).toBe("0.000000033 SOL");
    expect(shortAmount(0, "SOL")).toBe("0 SOL");
    expect(shortUsd(16982.508)).toBe("$16,982");
    expect(shortUsd(4999.6)).toBe("$4,999");
    expect(shortUsd(67.0389)).toBe("$67");
    expect(shortUsd(4.567)).toBe("$4.56");
    expect(shortUsd(0.0000455)).toBe("$0.000045");
    expect(unitUsd(63.867)).toBe("$63.86");
    expect(unitUsd(67)).toBe("$67.00");
    expect(changeWords(-99.9994)).toBe("fell >99.9%");
    expect(changeWords(-42.7)).toBe("fell 42%");
    expect(changeWords(7.09)).toBe("rose 7%");
    expect(changeWords(-3.25)).toBe("fell 3.2%");
    expect(changeWords(0.04)).toBe("rose <0.1%");
  });
  it("never prints two different prices the same (live 5xr3…: $0.0002 → $0.0002 beside 'rose 4.3%')", () => {
    expect(pricePair(0.00020015, 0.00020889)).toEqual(["$0.000200", "$0.000208"]);
    expect(pricePair(0.00017578, 0.00017754)).toEqual(["$0.000175", "$0.000177"]);
    const [a, b] = pricePair(0.0000050001, 0.0000050002);
    expect(a).not.toBe(b);
    expect(pricePair(1.5, 1.5)).toEqual(["$1.50", "$1.50"]);
    expect(pricePair(0.0000455, 2.7e-10)).toEqual(["$0.0000455", "$0.000000000270"]);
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
  it("says why a level was raised (R3), on the alert record's own rule inputs", () => {
    const hits = [
      ...pqc.hits,
      { rule: "R3", effect: "raise", evidenceIds: [], inputs: { appliedLevels: 1, minRemovals: 2, removalsInWindow: 2, windowHours: 24, raiseLevels: 1 } },
    ] as AlertFile["hits"];
    const f = alertFacts({ ...pqc, hits });
    expect(f.raises.map((r) => r.text)).toEqual(["Same wallet: 2 removals in 24 h"]);
    expect(f.raises[0].r.jsonPointer).toBe(`/hits/${hits.length - 1}/inputs/removalsInWindow`);
    expect(f.raises[0].r.recordKind).toBe("alert");
    expect(factChips(f)[0].kind).toBe("raised");
    // A raise that did not apply (appliedLevels 0) is not a reason.
    const none = alertFacts({ ...pqc, hits: [...pqc.hits, { ...hits[hits.length - 1], inputs: { ...hits[hits.length - 1].inputs, appliedLevels: 0 } }] as AlertFile["hits"] });
    expect(none.raises).toEqual([]);
  });
  it("dates the latest reading of the pot by its own receipt, not by the page clock", () => {
    const f = alertFacts(pqc, { aftermath: [pqcAf] });
    expect(f.moneyLeftAt?.origin).toBe("computation");
    expect(f.moneyLeftAt?.value).toBe(f.moneyLeft?.fetchedAt);
    expect(f.moneyLeftAt?.inputs[0]).toBe(f.moneyLeft);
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

describe("removerSwaps: the remover's CoinGecko swap record from the 1-hour record (live samples, 9 Dec 2026)", () => {
  const load = (p: keyof typeof REMOVER) => {
    const [a, af] = REMOVER[p] as unknown as [AlertFile, AftermathFile];
    return { a, af, f: alertFacts(a, { aftermath: [af] }) };
  };

  it("reads this coin's row and the wallet totals, each a receipt from the 1-hour record", () => {
    const { af, f } = load("35z9jV5WFVfD");
    const rs = f.removerSwaps!;
    expect(rs.coin).toBe("rows");
    expect([rs.buys?.value, rs.sells?.value, rs.tokens?.value]).toEqual([2, 0, 88]);
    expect(display(rs.boughtUsd!)).toBe("$3,060");
    expect(Math.round(rs.realizedUsd!.value as number)).toBe(250897);
    for (const r of [rs.tokens, rs.realizedUsd, rs.buys, rs.sells, rs.boughtUsd, rs.soldUsd, rs.coinRealizedUsd]) expect(r?.packId).toBe(af.evidence.id);
  });

  it("keeps a sell and its realized PnL on this coin", () => {
    const rs = load("5Arf9V6trbkk").f.removerSwaps!;
    expect([rs.buys?.value, rs.sells?.value]).toEqual([3, 1]);
    expect(rs.coinRealizedUsd?.value as number).toBeGreaterThan(0);
  });

  it("tells 'no swap of this coin' (every row returned) apart from 'not in the rows returned'", () => {
    const { af, f } = load("56itRbfitBDm");
    expect(af.reasons).toContain(REMOVER_NO_SWAP_REASON);
    expect(f.removerSwaps!.coin).toBe("none");
    expect(f.removerSwaps!.tokens?.value).toBe(5);
    const g = alertFacts(load("56itRbfitBDm").a, { aftermath: [{ ...af, reasons: ["remover.pnl.token: n/a, this token is not in the first 300 of 412 rows CoinGecko returned"] }] });
    expect(g.removerSwaps!.coin).toBe("unknown");
  });

  it("a wallet with no swaps at all", () => {
    const rs = load("251ArofmnHxG").f.removerSwaps!;
    expect(rs.tokens?.value).toBe(0);
    expect(rs.buys).toBeNull();
  });

  it("is null without a 1-hour record that read it", () => {
    expect(alertFacts(pqc, { aftermath: [pqcAf] }).removerSwaps).toBeNull();
    expect(load("35z9jV5WFVfD").a && alertFacts(load("35z9jV5WFVfD").a).removerSwaps).toBeNull();
  });
});
