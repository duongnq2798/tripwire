/**
 * Number lock over every template, rendered against packs built from the recorded fixtures (CI acceptance
 * test 8): passes on all templates, fails on a template with an injected literal number.
 */
import { describe, expect, it } from "vitest";
import { buildDigestPack, buildRunPack, rowByKey, withCaseRows, withFindingRows } from "../../agent/evidence";
import { checkAgainstValues, checkFilled, checkSource, fillSlots, NumberLockError, scanStatic } from "../../agent/render/numberlock";
import { formatValue } from "../../agent/render/format";
import { caseUpdate, dailyDigest, k, render, renderAlert, runSummary, s, slotValues, type AlertCtx, type TemplateDef } from "../../agent/render/templates";
import { ATTRIBUTION_TEXT, type Case, type EvidencePack, type Finding, type RunFile } from "../../agent/types";
import { allFixturePacks, buffetPack, SYNTHETIC_NA_ACTIVITY } from "./fixture-packs";

const val = (p: EvidencePack, key: string) => rowByKey(p, key)?.value;

/** synthetic finding: decide() is not under test; flags chosen to exercise every template branch. */
function synthFinding(p: EvidencePack, rules: Finding["rulesFired"], severity: Finding["severity"], disputed = false, backfilled = false): Finding {
  return {
    id: p.id, type: "removal", slot: "2026-12-03T03:22", pool: String(val(p, "pool.address")), remover: String(val(p, "event.txFrom")),
    caseId: "synthetic0000000", txSig: p.id, rulesFired: rules, hits: [], severity, disputed, backfilled, alert: true,
    suppressedReason: null, caseTransition: { from: null, to: "open" }, evidenceIds: [rowByKey(p, "sharePct")!.id], policyVersion: "v1",
  };
}

const base = allFixturePacks();
const withRules: Record<string, EvidencePack> = {
  buffet: withFindingRows(buffetPack({ removerActivity: SYNTHETIC_NA_ACTIVITY }), synthFinding(base.buffet, ["V", "R2"], "CRITICAL", false, true)),
  zoth1: withFindingRows(base.zoth1, synthFinding(base.zoth1, ["V"], null)),
  zoth2: withFindingRows(base.zoth2, synthFinding(base.zoth2, ["V", "R2", "R3"], "CRITICAL")),
  tit2: withFindingRows(base.tit2, synthFinding(base.tit2, ["V", "D0", "R2"], "CRITICAL", true)),
  dammv2: withFindingRows(base.dammv2, synthFinding(base.dammv2, ["V", "R2"], "CRITICAL")),
  canonical: withFindingRows(base.canonical, synthFinding(base.canonical, ["V"], null)),
};

const ctxs: AlertCtx[] = [
  { disputed: false, backfilled: false, removerStatus: null },
  { disputed: true, backfilled: true, removerStatus: "n/a" },
  { disputed: false, backfilled: false, removerStatus: "not_sold" },
];

/** Shared assertions for any rendered text. */
function assertLocked(t: { source: string; text: string; evidenceIds?: string[] }, pack: EvidencePack) {
  const values = slotValues(pack);
  expect(checkFilled(t.source, t.text, values).ok).toBe(true);
  expect(t.text.endsWith(ATTRIBUTION_TEXT)).toBe(true);
  const ids = new Set(pack.rows.map((r) => r.id));
  for (const id of t.evidenceIds ?? []) expect(ids.has(id)).toBe(true);
  // Independent check: strip the used slot values; nothing numeric may remain.
  const used = (t.evidenceIds ?? []).map((id) => values[id]);
  expect(checkAgainstValues(t.text, used).violations).toEqual([]);
  // Addresses only ever appear truncated.
  expect(t.text).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{32,}/);
  expect(t.text).not.toMatch(/\b(rug|scam|fraud)\b/i);
}

describe("templates pass the number lock on every fixture pack", () => {
  for (const [name, pack] of Object.entries(withRules)) {
    for (const [ci, ctx] of ctxs.entries()) {
      it(`${name} alert short+long, ctx ${ci}`, () => {
        const { headline, body } = renderAlert(pack, ctx);
        assertLocked(headline, pack);
        assertLocked(body, pack);
        expect(body.text).toMatch(/Liquidity removed/);
        expect(body.narrator).toBe("template");
      });
    }
  }

  it("BUFFET brief shows the chain numbers with receipts", () => {
    const p = withRules.buffet;
    const { headline, body } = renderAlert(p, { disputed: false, backfilled: true, removerStatus: "n/a" });
    expect(headline.text).toBe(
      "CRITICAL: liquidity removed from BUFFET / SOL, >99.9% of the pool's quote vault in a single transaction, checked on Solana. Backfilled on the pool's initial scan. · Data by CoinGecko API",
    );
    expect(body.text).toContain("withdrew 1,304.46 SOL");
    expect(body.text).toContain("(<-99.9%)");
    expect(body.text).toContain("0.000000006 SOL");
    expect(body.text).toContain("$88,109");
    expect(body.text).toContain("2mny…dJDE");
    expect(body.text).toContain("n/a, not counted");
    // every slot id used refers to a row whose value is shown exactly as formatted
    for (const id of body.evidenceIds!) expect(body.text).toContain(formatValue(p.rows.find((r) => r.id === id)!));
  });

  it("TIT disputed brief shows both values", () => {
    const { body } = renderAlert(withRules.tit2, { disputed: true, backfilled: false, removerStatus: null });
    expect(body.text).toContain("$53,762,665");
    expect(body.text).toContain("marked disputed");
  });

  it("case update (escalated, ZOTH) and refilled branch", () => {
    // synthetic case object: structure built here, numbers copied from the ZOTH fixture packs
    const z1 = base.zoth1;
    const z2 = withFindingRows(base.zoth2, { ...synthFinding(base.zoth2, ["V", "R2", "R3"], "CRITICAL"), caseTransition: { from: "open", to: "escalated" } });
    const c: Case = {
      id: "synthetic0000000", pool: String(val(z2, "pool.address")), remover: String(val(z2, "event.txFrom")), state: "escalated", severity: "CRITICAL",
      openedAt: "2026-12-02T16:53:55Z", updatedAt: "2026-12-02T19:27:46Z", lastAlertAt: null, lastAlertSeverity: null, cooldownUntil: null, watchUntil: "2026-12-05T19:27:46Z",
      removals: [z1, z2].map((p) => ({
        txSig: p.id, at: String(val(p, "event.blockTimestamp")), quoteRemoved: val(p, "quoteRemoved") as number,
        quoteRemovedUsd: val(p, "quoteRemovedUsd") as number, sharePct: val(p, "sharePct") as number, quoteVaultPre: val(p, "quoteVault.pre") as number,
      })),
      refills: [], history: [],
    };
    const pack = withCaseRows(z2, c, { now: "2026-12-02T19:30:00Z", windowHours: 24 });
    const t = render(caseUpdate, pack, { to: "escalated" });
    assertLocked(t, pack);
    expect(val(pack, "case.removalCount24h")).toBe(2);
    expect(t.text).toContain("state escalated");
    expect(val(pack, "case.cumulativeSharePct") as number).toBeGreaterThan(99.99); // compounded: 23.5% then ~100%

    // synthetic refill (no recorded add is large enough for R5)
    const refilled = withCaseRows(withFindingRows(base.zoth2, { ...synthFinding(base.zoth2, ["V", "R5"], "WARNING"), caseTransition: { from: "escalated", to: "refilled" } }), { ...c, refills: [{ txSig: "synthetic", at: "2026-12-02T20:00:00Z", quoteAdded: 700 }] }, { now: "2026-12-02T20:00:00Z", windowHours: 24 });
    const t2 = render(caseUpdate, refilled, { to: "refilled" });
    assertLocked(t2, refilled);
    expect(t2.text).toContain("Liquidity added back: 700 SOL");
  });

  it("daily digest over the fixture alerts", () => {
    const pack = buildDigestPack({
      id: "digest-2026-12-02", createdAt: "2026-12-03T00:05:00Z", windowStart: "2026-12-02T00:00:00Z", windowEnd: "2026-12-03T00:00:00Z",
      alerts: ["buffet", "zoth2", "tit2", "dammv2"].map((n) => ({ id: withRules[n].id, severity: "CRITICAL", disputed: n === "tit2", evidence: withRules[n] })),
      runs: [{ slot: "2026-12-02T23:52", status: "OK" }], // synthetic run list
    });
    const t = render(dailyDigest, pack, {});
    assertLocked(t, pack);
    expect(t.text.split("\n").filter((l) => l.startsWith("- ")).length).toBe(4);
    // copied rows keep their original receipts
    const copied = pack.rows.find((r) => r.key === "alerts.0.sharePct")!;
    expect(copied.derivedFrom![0]).toMatch(/#e\d+$/);
  });

  it("run summary", () => {
    // synthetic run file (the runner is not under test)
    const run = {
      slot: "2026-12-03T03:22", finishedAt: "2026-12-03T03:24:10Z", status: "OK", durationMs: 130_000,
      pools: { universeSize: 97, scanned: 95, skipped: [{ pool: "x", reason: "429" }, { pool: "y", reason: "429" }], rollover: [] },
      findings: [], alerts: ["a"], unverified: [], pending: [], errors: [],
      calls: { coingecko: { total: 121, byEndpoint: {}, capped: false }, rpc: { total: 40, byMethod: {} } },
      hash: "ab".repeat(32), memoSig: null, anchor: { status: "not-configured", memo: null, attempts: 0, lastError: null },
    } as unknown as RunFile;
    const pack = buildRunPack(run, "runs/2026-12-03/0322.json");
    const t = render(runSummary, pack, {});
    assertLocked(t, pack);
    expect(t.text).toContain("Pools scanned: 95 of 97, skipped: 2.");
  });
});

describe("the number lock rejects text that did not come from a slot", () => {
  const pack = withRules.buffet;
  const injected: TemplateDef<AlertCtx> = { id: "injected", layout: "inline", segments: [{ alts: [s`Liquidity removed: 50% of ${k("pool.address")}.`] }] };

  it("render throws on a template with an injected literal number", () => {
    expect(() => render(injected, pack, ctxs[0])).toThrow(NumberLockError);
    try {
      render(injected, pack, ctxs[0]);
    } catch (e) {
      const kinds = (e as NumberLockError).violations.map((v) => v.kind);
      expect(kinds).toContain("digit");
      expect(kinds).toContain("percent");
    }
  });

  it.each([
    ["digit", "Removed 1304 SOL from {{e1}}."],
    ["percent", "Removed most% of {{e1}}."],
    ["currency", "Worth about $ {{e1}}."],
    ["currency", "Worth about € {{e1}}."],
    ["number-word", "Removed half of {{e1}}."],
    ["number-word", "Removed three hundred SOL from {{e1}}."],
    ["digit", "Removed ١٢ SOL from {{e1}}."],
    ["base58", "Remover 28o6bRSrhTeXz1oHBw1bUfgm4YC1tukmxv6PYmYsu5tR pulled {{e1}}."],
    ["base58", "Remover abcd…wxyz removed {{e1}}."],
    ["intent-word", "This looks like a rug of {{e1}}."],
    ["intent-word", "A scam on {{e1}}."],
    ["link", "See https://example.org for {{e1}}."],
    ["placeholder", "Removed {{price}} from {{e1}}."],
  ])("%s: %s", (kind, src) => {
    const r = checkSource(src, ["e1"]);
    expect(r.ok).toBe(false);
    expect(r.violations.map((v) => v.kind)).toContain(kind);
  });

  it("flags unknown slots and post-fill tampering", () => {
    expect(checkSource("Removed {{e999}}.", ["e1"]).violations.map((v) => v.kind)).toContain("unknown-slot");
    const values = slotValues(pack);
    const src = `Share {{${rowByKey(pack, "sharePct")!.id}}}.`;
    const good = fillSlots(src, values);
    expect(checkFilled(src, good, values).ok).toBe(true);
    expect(checkFilled(src, good.replace(">99.9%", "100%"), values).ok).toBe(false);
  });

  it("allows plain words that are not numbers", () => {
    expect(scanStatic("Liquidity removed from the pool by someone; Data by CoinGecko API")).toEqual([]);
  });
});
