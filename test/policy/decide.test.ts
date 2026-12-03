/**
 * decide() on the recorded BUFFET, ZOTH, TIT, GROKLET (DAMM v2) and ANSEM (canonical) fixtures.
 * Inputs built by hand are labelled SYNTHETIC in the test name and in their signatures.
 */
import { describe, expect, it } from "vitest";
import { caseId, decide } from "../../agent/policy/decide";
import { loadPolicyV1, parsePolicy } from "../../agent/policy/policy";
import { lower, raise } from "../../agent/policy/severity";
import type { DecideState, Finding, Policy, RemovalObservation } from "../../agent/types";
import {
  POOLS,
  ansem,
  buffet,
  grok,
  observations,
  syntheticActivity,
  syntheticAdd,
  syntheticShift,
  syntheticUnverified,
  tit1,
  tit2,
  zoth1,
  zoth2,
  zothAdd,
} from "./build";

const policy = loadPolicyV1();
const EMPTY: DecideState = { cases: {} };

function only(fs: Finding[]): Finding {
  expect(fs).toHaveLength(1);
  return fs[0];
}

/** Every evidence id a finding cites resolves to a row of its pack or of its computedEvidence. */
function expectEvidenceResolves(f: Finding, ro: RemovalObservation | null) {
  const ids = new Set([...(ro?.evidence?.rows ?? []).map((r) => r.id), ...(f.computedEvidence ?? []).map((r) => r.id)]);
  for (const h of f.hits) for (const id of h.evidenceIds) expect(ids.has(id), `${h.rule} cites ${id}`).toBe(true);
  for (const id of f.evidenceIds) expect(ids.has(id)).toBe(true);
}

function hit(f: Finding, rule: string) {
  return f.hits.find((h) => h.rule === rule);
}

describe("policy.v1.json", () => {
  it("validates, has no exclusions (Day 1 finding) and documents why", () => {
    expect(policy.version).toBe("v1");
    expect(policy.exclusions).toEqual([]);
    expect(policy.rationale?.exclusions).toMatch(/DAY1_FINDINGS/);
    expect(policy.rules.R2.severity).toBe("CRITICAL");
    expect(policy.rules.R1.severity).toBe("NOTICE");
  });

  it("rejects an exclusion that matches everything", () => {
    const bad = JSON.parse(JSON.stringify(policy)) as Policy;
    bad.exclusions = [{ id: "all", description: "x", match: {} }];
    expect(() => parsePolicy(bad)).toThrow();
  });

  it("severity ladder: one-level raises cap at CRITICAL, lowers floor at NOTICE", () => {
    expect(raise("NOTICE", 1)).toBe("WARNING");
    expect(raise("WARNING", 1)).toBe("CRITICAL");
    expect(raise("CRITICAL", 1)).toBe("CRITICAL");
    expect(lower("CRITICAL", 1)).toBe("WARNING");
    expect(lower("NOTICE", 1)).toBe("NOTICE");
  });
});

describe("BUFFET drain (real fixture)", () => {
  const ro = buffet({ backfilled: true });
  const r = decide(EMPTY, observations("2026-12-02T06:22:00Z", [ro]), policy);
  const f = only(r.findings);

  it("fires R2 DRAIN single-tx → CRITICAL alert", () => {
    expect(f.type).toBe("removal");
    expect(f.id).toBe(ro.event.txSig);
    expect(f.severity).toBe("CRITICAL");
    expect(f.alert).toBe(true);
    expect(f.rulesFired).toEqual(["V", "R1", "R2"]);
    const r2 = hit(f, "R2")!;
    expect(r2.inputs.branch).toBe("single-tx");
    expect(r2.inputs.sharePct as number).toBeGreaterThan(99.99);
    expect(r2.inputs.singleTxSharePct).toBe(90);
    expect(f.disputed).toBe(false);
    expect(f.backfilled).toBe(true);
  });

  it("R1 inputs are the chain quote side (1304.458 SOL × event SOL price)", () => {
    const r1 = hit(f, "R1")!;
    expect(r1.inputs.quoteRemovedUsd as number).toBeCloseTo(1304.458186956 * 72.365, -2);
    expect(r1.inputs.minQuoteUsd).toBe(5000);
  });

  it("cites evidence ids that resolve, including the pack's sharePct row", () => {
    const shareRow = ro.evidence!.rows.find((x) => x.key === "sharePct")!;
    expect(hit(f, "R2")!.evidenceIds).toContain(shareRow.id);
    expect(hit(f, "V")!.evidenceIds.length).toBeGreaterThan(4);
    expectEvidenceResolves(f, ro);
  });

  it("opens a case keyed by hash(pool, remover) with a 12h cooldown", () => {
    const id = caseId(POOLS.buffet, ro.event.from);
    expect(f.caseId).toBe(id);
    const c = r.stateNext.cases[id];
    expect(c.state).toBe("open");
    expect(c.severity).toBe("CRITICAL");
    expect(c.cooldownUntil).toBe("2026-12-02T18:22:00.000Z");
    expect(f.caseTransition).toEqual({ from: null, to: "open" });
    expect(c.history[0].from).toBeNull();
    expect(c.removals[0].evidenceRefs?.sharePct).toBe(`${ro.event.txSig}#${ro.evidence!.rows.find((x) => x.key === "sharePct")!.id}`);
  });
});

describe("ZOTH repeat remover (real fixtures)", () => {
  it("first pull (23.5%) fires nothing but is tracked; the later drain fires R2 + R3", () => {
    const a = zoth1();
    const b = zoth2();
    const r1 = decide(EMPTY, observations("2026-12-02T17:07:00Z", [a]), policy);
    const f1 = only(r1.findings);
    expect(hit(f1, "R1")).toBeUndefined();
    expect(f1.severity).toBeNull();
    expect(f1.alert).toBe(false);
    expect(f1.suppressedReason).toBe("below thresholds");
    const cid = caseId(POOLS.zoth, a.event.from);
    expect(r1.stateNext.cases[cid].state).toBe("closed");
    expect(r1.stateNext.cases[cid].severity).toBeNull();

    const r2 = decide(r1.stateNext, observations("2026-12-02T19:37:00Z", [b]), policy);
    const f2 = only(r2.findings);
    expect(f2.rulesFired).toEqual(["V", "R1", "R2", "R3"]);
    expect(f2.severity).toBe("CRITICAL");
    expect(f2.alert).toBe(true);
    expect(f2.caseTransition).toEqual({ from: "closed", to: "open" });
    const r3 = hit(f2, "R3")!;
    expect(r3.inputs.removalsInWindow).toBe(2);
    expect(r3.inputs.totalQuoteRemovedUsd as number).toBeGreaterThan(10_000);
    expect(r3.inputs.priorTxSigs).toBe(a.event.txSig);
    expect(r3.inputs.appliedLevels).toBe(1); // applied, capped at CRITICAL
    // R3's computed rows cite the earlier removal's pack row.
    const total = f2.computedEvidence!.find((x) => x.key === "case.totalQuoteRemovedUsd24h")!;
    expect(total.derivedFrom!.some((d) => d.startsWith(`${a.event.txSig}#`))).toBe(true);
    expectEvidenceResolves(f2, b);
    const c = r2.stateNext.cases[cid];
    expect(c.removals.map((x) => x.txSig)).toEqual([a.event.txSig, b.event.txSig]);
    expect(c.episodeStartAt).toBe("2026-12-02T16:53:55.000Z");
  });

  it("the same two removals in one backfill run give the same decisions", () => {
    const r = decide(EMPTY, observations("2026-12-02T19:37:00Z", [zoth2({ backfilled: true }), zoth1({ backfilled: true })]), policy);
    expect(r.findings.map((f) => [f.severity, f.alert])).toEqual([[null, false], ["CRITICAL", true]]);
  });

  it("SYNTHETIC: a second pull of 30% (R1 NOTICE) is raised one level by R3 to WARNING", () => {
    const b = zoth2();
    b.verification.sharePct = 30; // synthetic share
    b.evidence!.rows.find((x) => x.key === "sharePct")!.value = 30;
    const r = decide(EMPTY, observations("2026-12-02T19:37:00Z", [zoth1(), b]), policy);
    const f = r.findings[1];
    expect(f.rulesFired).toEqual(["V", "R1", "R3"]);
    expect(f.severity).toBe("WARNING");
  });
});

describe("TIT disputed (real fixtures)", () => {
  it("D0 flags the CoinGecko USD value and the decision uses chain values", () => {
    const b = tit2();
    const r = decide(EMPTY, observations("2026-12-02T18:52:00Z", [b]), policy);
    const f = only(r.findings);
    expect(f.disputed).toBe(true);
    const d0 = hit(f, "D0")!;
    expect(d0.effect).toBe("flag");
    expect(d0.inputs.cgVolumeUsd as number).toBeGreaterThan(53_000_000);
    expect(d0.inputs.disputeRatio as number).toBeGreaterThan(3);
    expect(d0.inputs.decidedOn).toBe("chain");
    const r1 = hit(f, "R1")!;
    expect(r1.inputs.quoteRemovedUsd as number).toBeCloseTo(186.891498603 * 71.923, -1); // ≈ $13.4k, not $53.7M
    expect(f.severity).toBe("CRITICAL");
    expectEvidenceResolves(f, b);
    // The disputeRatio row is a Tripwire computation over the CoinGecko and chain rows.
    const ratioRow = f.computedEvidence!.find((x) => x.key === "disputeRatio")!;
    expect(ratioRow.source).toBe("tripwire");
    expect(ratioRow.derivedFrom!.length).toBe(2);
  });

  it("SYNTHETIC: removing CoinGecko's USD value changes nothing but the D0 flag", () => {
    const b = tit2();
    b.verification.cgVolumeUsd = null;
    b.event.volumeUsd = null;
    const f = only(decide(EMPTY, observations("2026-12-02T18:52:00Z", [b]), policy).findings);
    const g = only(decide(EMPTY, observations("2026-12-02T18:52:00Z", [tit2()]), policy).findings);
    expect(f.disputed).toBe(false);
    expect(f.rulesFired).toEqual(g.rulesFired.filter((x) => x !== "D0"));
    expect(f.severity).toBe(g.severity);
    expect(f.notEvaluated).toContainEqual({ rule: "D0", reason: "CoinGecko volume_in_usd missing" });
  });

  it("the 50% pull alerts NOTICE; the drain 30 min later escalates through the cooldown", () => {
    const r1 = decide(EMPTY, observations("2026-12-02T18:22:00Z", [tit1()]), policy);
    const f1 = only(r1.findings);
    expect(f1.rulesFired).toEqual(["V", "R1"]);
    expect(f1.severity).toBe("NOTICE");
    expect(f1.alert).toBe(true);
    const r2 = decide(r1.stateNext, observations("2026-12-02T18:52:00Z", [tit2()]), policy);
    const f2 = only(r2.findings);
    expect(f2.rulesFired).toEqual(["V", "D0", "R1", "R2", "R3"]);
    expect(f2.severity).toBe("CRITICAL");
    expect(f2.alert).toBe(true);
    expect(f2.caseTransition).toEqual({ from: "open", to: "escalated" });
    const c = r2.stateNext.cases[f2.caseId];
    expect(c.state).toBe("escalated");
    expect(c.lastAlertSeverity).toBe("CRITICAL");
  });
});

describe("DAMM v2 and canonical pools (real fixtures)", () => {
  it("GROKLET DAMM v2 100% removal → R2 CRITICAL", () => {
    const ro = grok();
    const f = only(decide(EMPTY, observations("2026-12-03T02:22:00Z", [ro]), policy).findings);
    expect(ro.verification.dex).toBe("meteora-damm-v2");
    expect(f.severity).toBe("CRITICAL");
    expect(hit(f, "R2")!.inputs.branch).toBe("single-tx");
  });

  it("canonical pump.fun pool third-party exit (0.47%) fires no rule", () => {
    const ro = ansem();
    const f = only(decide(EMPTY, observations("2026-08-04T10:37:00Z", [ro]), policy).findings);
    expect(ro.verification.sharePct!).toBeLessThan(1);
    expect(f.rulesFired).toEqual(["V"]);
    expect(f.severity).toBeNull();
    expect(f.alert).toBe(false);
  });
});

describe("R5 refill", () => {
  it("the real ZOTH ~0.01 SOL add is recorded but is no refill", () => {
    const s1 = decide(EMPTY, observations("2026-12-02T19:37:00Z", [zoth1(), zoth2()]), policy).stateNext;
    const r = decide(s1, observations("2026-12-02T19:52:00Z", [], [zothAdd()]), policy);
    expect(r.findings).toEqual([]);
    const c = Object.values(r.stateNext.cases)[0];
    expect(c.refills).toHaveLength(1);
    expect(c.refills[0].quoteAdded).toBeCloseTo(0.009993315, 9);
    expect(c.state).toBe("open");
  });

  it("SYNTHETIC: adds restoring ≥ 50% of the removed quote side lower CRITICAL → WARNING and mark the case refilled", () => {
    const ro = buffet();
    const s1 = decide(EMPTY, observations("2026-12-02T06:22:00Z", [ro]), policy).stateNext;
    const add = syntheticAdd(POOLS.buffet, "SYNTHETICadder", 700, "2026-12-02T07:00:00Z", "r5");
    const r = decide(s1, observations("2026-12-02T07:07:00Z", [], [add]), policy);
    const f = only(r.findings);
    expect(f.type).toBe("refill");
    expect(f.id).toBe(`${f.caseId}:refill:${add.txSig}`);
    expect(f.rulesFired).toEqual(["R5"]);
    expect(f.severity).toBe("WARNING");
    expect(f.alert).toBe(true);
    expect(f.caseTransition).toEqual({ from: "open", to: "refilled" });
    const r5 = hit(f, "R5")!;
    expect(r5.inputs.refillPct as number).toBeCloseTo((100 * 700) / 1304.458186956, 3);
    expect(r5.inputs.severityBefore).toBe("CRITICAL");
    expect(r5.inputs.severityAfter).toBe("WARNING");
    // The add amount is cited as an observed CoinGecko row with a JSON pointer.
    const addRow = f.computedEvidence!.find((x) => x.key === "add.quoteAmount")!;
    expect(addRow.kind).toBe("observed");
    expect(addRow.jsonPointer).toBe("/data/0/attributes/quote_token_amount");
    expectEvidenceResolves(f, null);
    const c = r.stateNext.cases[f.caseId];
    expect(c.state).toBe("refilled");
    expect(c.severity).toBe("WARNING");

    // Re-observing the add: nothing new.
    const again = decide(r.stateNext, observations("2026-12-02T07:22:00Z", [], [add]), policy);
    expect(again.findings).toEqual([]);

    // SYNTHETIC: a second drain after the refill escalates WARNING → CRITICAL and alerts inside the cooldown.
    const redrain = syntheticShift(ro, "redrain", "2026-12-02T08:00:00Z");
    const r3 = decide(r.stateNext, observations("2026-12-02T08:07:00Z", [redrain]), policy);
    const f3 = only(r3.findings);
    expect(f3.severity).toBe("CRITICAL");
    expect(f3.alert).toBe(true);
    expect(f3.caseTransition).toEqual({ from: "refilled", to: "escalated" });
  });

  it("SYNTHETIC: ZOTH refill counts adds after the episode's first removal, including the real tiny add", () => {
    const s1 = decide(EMPTY, observations("2026-12-02T19:37:00Z", [zoth1(), zoth2()]), policy).stateNext;
    const add = syntheticAdd(POOLS.zoth, "SYNTHETICadder", 640, "2026-12-02T20:00:00Z", "z5");
    const r = decide(s1, observations("2026-12-02T20:07:00Z", [], [zothAdd(), add]), policy);
    const f = only(r.findings);
    const removed = 250.435496103 + 1012.271244918;
    expect(hit(f, "R5")!.inputs.addsCounted).toBe(2);
    expect(hit(f, "R5")!.inputs.refillPct as number).toBeCloseTo((100 * (640 + 0.009993315)) / removed, 2);
  });
});

describe("idempotency and cooldown", () => {
  const all = () => [buffet(), zoth1(), zoth2(), tit1(), tit2(), grok(), ansem(), syntheticUnverified(syntheticShift(buffet(), "unv", "2026-12-02T06:30:00Z"))];

  it("the same observations twice produce no second finding and the same state", () => {
    const obs = observations("2026-12-03T02:30:00Z", all(), [zothAdd()]);
    const r1 = decide(EMPTY, obs, policy);
    expect(r1.findings.length).toBe(8);
    const r2 = decide(r1.stateNext, obs, policy);
    expect(r2.findings).toEqual([]);
    expect(r2.stateNext).toEqual(r1.stateNext);
  });

  it("the same tx twice in one run gives one finding", () => {
    const r = decide(EMPTY, observations("2026-12-02T06:22:00Z", [buffet(), buffet()]), policy);
    expect(r.findings).toHaveLength(1);
  });

  it("SYNTHETIC: a second drain at the same severity within 12h is suppressed; after 12h it alerts again", () => {
    const s1 = decide(EMPTY, observations("2026-12-02T06:22:00Z", [buffet()]), policy).stateNext;
    const second = syntheticShift(buffet(), "two", "2026-12-02T08:00:00Z");
    const r2 = decide(s1, observations("2026-12-02T08:07:00Z", [second]), policy);
    const f2 = only(r2.findings);
    expect(f2.severity).toBe("CRITICAL");
    expect(f2.rulesFired).toContain("R3");
    expect(f2.alert).toBe(false);
    expect(f2.suppressedReason).toBe("cooldown");
    expect(f2.caseTransition).toBeNull();
    const third = syntheticShift(buffet(), "three", "2026-12-02T19:00:00Z");
    const f3 = only(decide(r2.stateNext, observations("2026-12-02T19:07:00Z", [third]), policy).findings);
    expect(f3.alert).toBe(true);
    expect(f3.suppressedReason).toBeNull();
  });

  it("a case with no activity for closeAfterHours closes, and a new drain reopens it", () => {
    const s1 = decide(EMPTY, observations("2026-12-02T06:22:00Z", [buffet()]), policy).stateNext;
    const r = decide(s1, observations("2026-12-05T06:13:00Z", []), policy);
    expect(r.findings).toEqual([]);
    const c = Object.values(r.stateNext.cases)[0];
    expect(c.state).toBe("closed");
    expect(c.history.at(-1)!.to).toBe("closed");
    const again = syntheticShift(buffet(), "reopen", "2026-12-05T07:00:00Z");
    const f = only(decide(r.stateNext, observations("2026-12-05T07:07:00Z", [again]), policy).findings);
    expect(f.caseTransition).toEqual({ from: "closed", to: "open" });
    expect(f.alert).toBe(true);
  });
});

describe("R4 remover activity", () => {
  const now = "2026-12-02T18:22:00Z";
  const one = (ro: RemovalObservation) => only(decide(EMPTY, observations(now, [ro]), policy).findings);

  it("n/a is not counted as not sold and is reported as not evaluated", () => {
    const f = one(tit1({ removerActivity: syntheticActivity("n/a") }));
    expect(hit(f, "R4")).toBeUndefined();
    expect(f.severity).toBe("NOTICE");
    expect(f.notEvaluated).toContainEqual({ rule: "R4", reason: "window too short: oldest trade is after the event" });
  });

  it("no activity check at all is also n/a", () => {
    const f = one(tit1());
    expect(f.notEvaluated?.some((n) => n.rule === "R4")).toBe(true);
  });

  it("SYNTHETIC: not_sold leaves NOTICE with nothing marked n/a", () => {
    const f = one(tit1({ removerActivity: syntheticActivity("not_sold") }));
    expect(f.severity).toBe("NOTICE");
    expect(f.notEvaluated?.some((n) => n.rule === "R4") ?? false).toBe(false);
  });

  it("SYNTHETIC: a sell 10 min after the removal raises NOTICE → WARNING", () => {
    const f = one(tit1({ removerActivity: syntheticActivity("sold", "2026-12-02T18:16:36Z") }));
    expect(hit(f, "R4")!.inputs.minutesAfterRemoval).toBe(10);
    expect(f.severity).toBe("WARNING");
  });

  it("SYNTHETIC: a sell 90 min after the removal is outside the 60 min window", () => {
    const f = one(tit1({ removerActivity: syntheticActivity("sold", "2026-12-02T19:36:36Z") }));
    expect(hit(f, "R4")).toBeUndefined();
    expect(f.severity).toBe("NOTICE");
  });
});

describe("gate and exclusions", () => {
  it("SYNTHETIC: UNVERIFIED (signer mismatch) is logged, never alerted, and never repeated", () => {
    const ro = syntheticUnverified(buffet());
    const r = decide(EMPTY, observations("2026-12-02T06:22:00Z", [ro]), policy);
    const f = only(r.findings);
    expect(f.type).toBe("unverified");
    expect(f.alert).toBe(false);
    expect(f.suppressedReason).toBe("UNVERIFIED");
    expect(f.hits[0].inputs.failedChecks).toBe("signer-matches-tx-from");
    expect(r.stateNext.cases).toEqual({});
    expect(r.stateNext.seen![ro.event.txSig].outcome).toBe("unverified");
    expect(decide(r.stateNext, observations("2026-12-02T06:37:00Z", [ro]), policy).findings).toEqual([]);
  });

  it("SYNTHETIC: PENDING makes no finding and no state, and is decided when it later verifies", () => {
    const p = buffet();
    p.verification.status = "PENDING";
    const r = decide(EMPTY, observations("2026-12-02T06:22:00Z", [p]), policy);
    expect(r.findings).toEqual([]);
    expect(r.stateNext).toEqual({ cases: {}, seen: {} });
    expect(only(decide(r.stateNext, observations("2026-12-02T06:37:00Z", [buffet()]), policy).findings).severity).toBe("CRITICAL");
  });

  it("SYNTHETIC policy: an exclusion suppresses the alert and keeps the removal out of cases", () => {
    const p = JSON.parse(JSON.stringify(policy)) as Policy;
    p.exclusions = [{ id: "canonical", description: "synthetic test exclusion", match: { poolOrigin: "pumpfun-canonical" } }];
    const ro = buffet();
    ro.context = { poolOrigin: "pumpfun-canonical", poolCreator: null, removerIsPoolCreator: false };
    const r = decide(EMPTY, observations("2026-12-02T06:22:00Z", [ro]), parsePolicy(p));
    const f = only(r.findings);
    expect(f.alert).toBe(false);
    expect(f.suppressedReason).toBe("exclusion:canonical");
    expect(r.stateNext.cases).toEqual({});
    // Without context the exclusion cannot match.
    const r2 = decide(EMPTY, observations("2026-12-02T06:22:00Z", [buffet()]), parsePolicy(p));
    expect(only(r2.findings).alert).toBe(true);
  });
});
