/**
 * act/store: canonical JSON, the run hash chain (reproducible, tamper-detecting), immutable alerts/aftermath,
 * evidence freezing, state round trip. Run and alert files are SYNTHETIC (see helpers.ts).
 */
import { readFileSync, writeFileSync, readdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalJson, runHashPreimage, anchorMemo } from "../../agent/act/canonical";
import {
  ChainError,
  DataStore,
  ImmutableFileError,
  emptyState,
  runHash,
  runRef,
  sealAlert,
  sealRun,
  verifyChain,
} from "../../agent/act/store";
import { sha256Hex } from "../../agent/lib/http";
import type { AftermathFile, Observations, StoredBody } from "../../agent/types";
import { ATTRIBUTION_TEXT } from "../../agent/types";
import { BUFFET_SIG, syntheticAlert, syntheticRun, tempDataDir } from "./helpers";

const SLOTS = ["2026-12-05T18:07", "2026-12-05T18:22", "2026-12-05T18:37"];

function writeChain(store: DataStore, slots = SLOTS) {
  let prev: string | null = null;
  const runs = [];
  for (const s of slots) {
    const r = syntheticRun(s, prev, { alerts: s === slots[1] ? [BUFFET_SIG] : [] });
    store.writeRun(r, "2026-12-05T19:00:00.000Z");
    runs.push(r);
    prev = r.hash;
  }
  return runs;
}

describe("canonicalJson", () => {
  it("is independent of key order and has no whitespace", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: "x" } })).toBe('{"a":{"c":"x","d":[3,{"y":2,"z":1}]},"b":1}');
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
  });

  it("hashes an object and its JSON round trip identically (undefined, NaN, Date, nested)", () => {
    const v = { u: undefined, n: NaN, i: -Infinity, d: new Date("2026-12-02T06:12:01Z"), arr: [undefined, 1.5, -0], s: "é \"" };
    expect(canonicalJson(v)).toBe(canonicalJson(JSON.parse(JSON.stringify(v))));
  });

  it("throws on BigInt", () => {
    expect(() => canonicalJson({ x: BigInt(1) })).toThrow(TypeError);
  });
});

describe("run hash chain", () => {
  it("hash = sha256(canonical run without hash, memoSig, anchor)", () => {
    const r = syntheticRun(SLOTS[0], null);
    const rest: Record<string, unknown> = { ...r };
    delete rest.hash;
    delete rest.memoSig;
    delete rest.anchor;
    expect(r.hash).toBe(sha256Hex(canonicalJson(rest)));
    expect(runHashPreimage(r)).toBe(canonicalJson(rest));
    // memoSig / anchor do not affect the hash
    expect(runHash({ ...r, memoSig: "x", anchor: { status: "anchored", memo: "m", attempts: 3, lastError: null } })).toBe(r.hash);
  });

  it("is reproducible: same runs in two data dirs give the same hashes, and files re-hash to the stored hash", () => {
    const a = new DataStore(tempDataDir());
    const b = new DataStore(tempDataDir());
    const ra = writeChain(a);
    const rb = writeChain(b);
    expect(ra.map((r) => r.hash)).toEqual(rb.map((r) => r.hash));
    for (const s of SLOTS) {
      const fromDisk = JSON.parse(readFileSync(path.join(a.dir, runRef(s)), "utf8"));
      expect(runHash(fromDisk)).toBe(fromDisk.hash);
    }
    expect(ra[1].prevHash).toBe(ra[0].hash);
    expect(ra[2].prevHash).toBe(ra[1].hash);
    const v = verifyChain(a.dir);
    expect(v.ok).toBe(true);
    expect(v.runs).toBe(3);
    expect(v.headHash).toBe(ra[2].hash);
    expect(a.readChainHead()?.slot).toBe(SLOTS[2]);
    expect(runRef(SLOTS[0])).toBe("runs/2026-12-05/1807.json");
  });

  it("re-running the same slot overwrites only that slot's file", () => {
    const store = new DataStore(tempDataDir());
    const runs = writeChain(store);
    const before = readFileSync(path.join(store.dir, runRef(SLOTS[1])), "utf8");
    const rerun = syntheticRun(SLOTS[2], store.prevHashFor(SLOTS[2]), { durationMs: 999, trigger: "dispatch" });
    expect(rerun.prevHash).toBe(runs[1].hash);
    const res = store.writeRun(rerun);
    expect(res.overwritten).toBe(true);
    expect(store.listRunSlots()).toEqual(SLOTS);
    expect(readFileSync(path.join(store.dir, runRef(SLOTS[1])), "utf8")).toBe(before);
    expect(store.readRun(SLOTS[2])?.trigger).toBe("dispatch");
    expect(verifyChain(store.dir).ok).toBe(true);
  });

  it("refuses writes that would break the chain", () => {
    const store = new DataStore(tempDataDir());
    const runs = writeChain(store);
    // older slot than the newest run
    expect(() => store.writeRun(syntheticRun(SLOTS[0], null))).toThrow(ChainError);
    // wrong prevHash
    expect(() => store.writeRun(syntheticRun("2026-12-05T18:52", runs[0].hash))).toThrow(ChainError);
    // hash does not match content
    const forged = { ...syntheticRun("2026-12-05T18:52", runs[2].hash), durationMs: 1 };
    expect(() => store.writeRun(forged)).toThrow(ChainError);
    expect(() => store.writeRun(syntheticRun("2026-12-05 18:52", runs[2].hash))).toThrow(/invalid slot/);
  });

  it("detects an edited run file", () => {
    const store = new DataStore(tempDataDir());
    writeChain(store);
    const p = path.join(store.dir, runRef(SLOTS[1]));
    const j = JSON.parse(readFileSync(p, "utf8"));
    j.durationMs += 1; // one value changed, hash left as is
    writeFileSync(p, JSON.stringify(j, null, 2));
    const v = verifyChain(store.dir);
    expect(v.ok).toBe(false);
    expect(v.problems.some((x) => x.slot === SLOTS[1] && /hash mismatch/.test(x.problem))).toBe(true);
  });

  it("detects an edited run whose hash was recomputed (next link and head break)", () => {
    const store = new DataStore(tempDataDir());
    writeChain(store);
    const p = path.join(store.dir, runRef(SLOTS[1]));
    const j = JSON.parse(readFileSync(p, "utf8"));
    j.alerts = [];
    j.hash = runHash(j);
    writeFileSync(p, JSON.stringify(j, null, 2));
    const v = verifyChain(store.dir);
    expect(v.ok).toBe(false);
    expect(v.problems.some((x) => x.slot === SLOTS[2] && /prevHash/.test(x.problem))).toBe(true);
  });

  it("detects a removed middle run", () => {
    const store = new DataStore(tempDataDir());
    writeChain(store);
    unlinkSync(path.join(store.dir, runRef(SLOTS[1])));
    const v = verifyChain(store.dir);
    expect(v.ok).toBe(false);
    expect(v.problems.some((x) => x.slot === SLOTS[2] && /prevHash/.test(x.problem))).toBe(true);
  });

  it("detects a stale head", () => {
    const store = new DataStore(tempDataDir());
    const runs = writeChain(store);
    const headPath = path.join(store.dir, "chain/head.json");
    const head = JSON.parse(readFileSync(headPath, "utf8"));
    head.hash = runs[0].hash;
    writeFileSync(headPath, JSON.stringify(head));
    const v = verifyChain(store.dir);
    expect(v.problems.some((x) => x.ref === "chain/head.json")).toBe(true);
  });

  it("stores decide() inputs with hashes and detects tampering with them", () => {
    const store = new DataStore(tempDataDir());
    // SYNTHETIC observations (empty run)
    const obs: Observations = { slot: SLOTS[0], now: `${SLOTS[0]}:00.000Z`, pools: [], removals: [], adds: [] };
    const inputs = store.writeRunInputs(SLOTS[0], obs, { cases: {} });
    expect(inputs.observationsRef).toBe("runs/2026-12-05/1807.observations.json");
    const run = syntheticRun(SLOTS[0], null, { inputs });
    store.writeRun(run);
    expect(store.listRunSlots()).toEqual([SLOTS[0]]);
    expect(store.readRunInputs(run).observations).toEqual(obs);
    expect(verifyChain(store.dir).ok).toBe(true);
    writeFileSync(path.join(store.dir, inputs.observationsRef), JSON.stringify({ ...obs, now: "2026-12-05T18:08:00.000Z" }));
    expect(verifyChain(store.dir).ok).toBe(false);
    expect(() => store.readRunInputs(run)).toThrow(/hash mismatch/);
  });

  it("updateRunAnchor changes only memoSig/anchor; a wrong memo is detected", () => {
    const store = new DataStore(tempDataDir());
    const runs = writeChain(store);
    const memo = anchorMemo(SLOTS[2], runs[2].hash, 0);
    const next = store.updateRunAnchor(SLOTS[2], { memoSig: "5".repeat(88), anchor: { status: "anchored", memo, attempts: 1, lastError: null } });
    expect(next.hash).toBe(runs[2].hash);
    expect(store.readChainHead()?.memoSig).toBe("5".repeat(88));
    expect(store.readChainHead()?.anchorStatus).toBe("anchored");
    expect(verifyChain(store.dir).ok).toBe(true);
    store.updateRunAnchor(SLOTS[2], { memoSig: null, anchor: { status: "anchored", memo: anchorMemo(SLOTS[2], runs[2].hash, 7), attempts: 1, lastError: null } });
    expect(verifyChain(store.dir).problems.some((p) => /anchor memo/.test(p.problem))).toBe(true);
  });
});

describe("alerts are immutable", () => {
  it("first write creates; identical write is a no-op; a different body throws", () => {
    const store = new DataStore(tempDataDir());
    const alert = syntheticAlert();
    expect(store.writeAlert(alert)).toBe("created");
    expect(store.writeAlert(JSON.parse(JSON.stringify(alert)))).toBe("unchanged");
    const changed = sealAlert({ ...alert, severity: "NOTICE" });
    expect(() => store.writeAlert(changed)).toThrow(ImmutableFileError);
    expect(store.readAlert(alert.id)?.severity).toBe("CRITICAL");
  });

  it("rejects an alert whose hash does not match its content", () => {
    const store = new DataStore(tempDataDir());
    const alert = { ...syntheticAlert(), severity: "NOTICE" as const };
    expect(() => store.writeAlert(alert)).toThrow(/hash/);
    expect(store.hasAlert(alert.id)).toBe(false);
  });

  it("lists alerts newest first", () => {
    const store = new DataStore(tempDataDir());
    store.writeAlert(syntheticAlert());
    const other = syntheticAlert({ id: "4".repeat(87), createdAt: "2026-12-03T00:00:00.000Z" });
    store.writeAlert(other);
    expect(store.listAlerts().map((a) => a.id)).toEqual([other.id, BUFFET_SIG]);
  });
});

describe("evidence and aftermath", () => {
  const body = (ref: string, n: number): StoredBody => ({
    schema: "tripwire.body.v1",
    ref,
    request: { source: "solana-rpc", host: "api.mainnet-beta.solana.com", method: "getTransaction", rpcParams: [BUFFET_SIG] },
    fetchedAt: "2026-12-02T06:24:00.000Z",
    bodySha256: "0".repeat(64),
    bodyBytes: n,
    trimmed: false,
    trimNote: null,
    body: { synthetic: n },
  });

  it("evidence may be rewritten before its alert exists and is frozen after", () => {
    const store = new DataStore(tempDataDir());
    const pack = { schema: "tripwire.evidence.v1" as const, id: BUFFET_SIG, createdAt: "2026-12-02T06:24:00.000Z", rows: [], bodies: [`evidence/${BUFFET_SIG}/tx.json`] };
    store.writeEvidence(pack, [body(`evidence/${BUFFET_SIG}/tx.json`, 1)]);
    store.writeEvidence(pack, [body(`evidence/${BUFFET_SIG}/tx.json`, 2)]);
    store.writeAlert(syntheticAlert());
    expect(() => store.writeEvidence(pack, [body(`evidence/${BUFFET_SIG}/tx.json`, 3)])).toThrow(ImmutableFileError);
    expect(store.writeEvidence(pack, [body(`evidence/${BUFFET_SIG}/tx.json`, 2)])).toContain(`evidence/${BUFFET_SIG}/pack.json`);
    expect(() => store.writeEvidence(pack, [body(`evidence/other/tx.json`, 1)])).toThrow(/must be under/);
  });

  it("aftermath is write-once", () => {
    const store = new DataStore(tempDataDir());
    const a: AftermathFile = {
      schema: "tripwire.aftermath.v1",
      alertId: BUFFET_SIG,
      horizon: "1h",
      dueAt: "2026-12-02T07:24:10.000Z",
      observedAt: "2026-12-02T07:37:00.000Z",
      slot: "2026-12-02T07:37",
      status: "n/a",
      reasons: ["SYNTHETIC"],
      values: { quoteVaultNow: null, baseVaultNow: null, reportedReserveUsd: null, priceChangePct: null, refillQuoteAdded: null },
      refills: [],
      evidence: { schema: "tripwire.evidence.v1", id: `${BUFFET_SIG}-1h`, createdAt: "2026-12-02T07:37:00.000Z", rows: [], bodies: [] },
      attribution: ATTRIBUTION_TEXT,
    };
    expect(store.writeAftermath(a)).toBe("created");
    expect(store.writeAftermath(a)).toBe("unchanged");
    expect(() => store.writeAftermath({ ...a, status: "ok" })).toThrow(ImmutableFileError);
    expect(store.hasAftermath(BUFFET_SIG, "1h")).toBe(true);
    expect(store.hasAftermath(BUFFET_SIG, "24h")).toBe(false);
  });
});

describe("state and paths", () => {
  it("round-trips State; saveState never writes chain/head.json", () => {
    const store = new DataStore(tempDataDir());
    expect(store.loadState()).toEqual(emptyState());
    const s = emptyState();
    s.anchorPending = ["2026-12-05T18:07"];
    s.chainHead = { slot: "x", hash: "y", memoSig: null, anchorStatus: "pending", updatedAt: "z" };
    store.saveState(s);
    expect(readdirSync(path.join(store.dir, "state")).sort()).toEqual(
      ["anchor-pending.json", "cases.json", "cursors.json", "outbox.json", "pending.json", "seen.json", "universe.json"],
    );
    const loaded = store.loadState();
    expect(loaded.anchorPending).toEqual(["2026-12-05T18:07"]);
    expect(loaded.chainHead).toBeNull();
  });

  it("refuses refs that escape the data dir and invalid ids", () => {
    const store = new DataStore(tempDataDir());
    expect(() => store.resolveRef("../x.json")).toThrow();
    expect(() => store.resolveRef("/etc/passwd")).toThrow();
    expect(() => store.readAlert("../../secret")).toThrow(/invalid/);
  });

  it("sealRun sets prevHash then hash", () => {
    const r = syntheticRun(SLOTS[0], null);
    const again = sealRun({ ...r }, "a".repeat(64));
    expect(again.prevHash).toBe("a".repeat(64));
    expect(again.hash).not.toBe(r.hash);
    expect(runHash(again)).toBe(again.hash);
  });
});
