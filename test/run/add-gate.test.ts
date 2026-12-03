/**
 * The add gate (agent/add-gate.ts): which active-case pools get a CoinGecko add scan. The gate must never drop
 * an add for good: when it cannot tell, it scans; a skip only means the quote vault did not grow.
 */
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ADD_RESCAN_HOURS, gateDecision, gateNote, minGrowthRaw, readVaultBalances, scanPriority, uiToRaw, type AddGateInput } from "../../agent/add-gate";
import { newestRemovalVault } from "../../agent/run";
import { DataStore } from "../../agent/act/store";
import type { AddGateCheck, Case, EvidencePack } from "../../agent/types";

const NOW = "2026-12-03T10:22:00.000Z";
const base: AddGateInput = {
  pool: "Pool1111111111111111111111111111111111111111",
  caseIds: ["c1"],
  quoteVault: "Vault111111111111111111111111111111111111111",
  baseline: { amountRaw: "1000", at: "2026-12-03T10:07:00.000Z", from: "gate" },
  nowRaw: "1000",
  minGrowthRaw: "0",
  removalSeenThisRun: false,
  lastScanAt: "2026-12-03T09:00:00.000Z",
};

describe("gateDecision", () => {
  it("skips when the vault did not grow and nothing else applies", () => {
    expect(gateDecision(base, NOW)).toEqual({ decision: "skip", reasons: ["not-grown"] });
    expect(gateDecision({ ...base, nowRaw: "999" }, NOW).decision).toBe("skip");
  });
  it("scans when the vault grew, compared exactly in base units", () => {
    expect(gateDecision({ ...base, nowRaw: "1001" }, NOW)).toEqual({ decision: "scan", reasons: ["grew"] });
    // Beyond 2^53: still exact.
    expect(gateDecision({ ...base, baseline: { ...base.baseline!, amountRaw: "9007199254740993" }, nowRaw: "9007199254740994" }, NOW).reasons).toEqual(["grew"]);
  });
  it("skips dust growth below the minimum (and says so), scans above it", () => {
    expect(gateDecision({ ...base, nowRaw: "1050", minGrowthRaw: "50" }, NOW)).toEqual({ decision: "skip", reasons: ["small-growth"] });
    expect(gateDecision({ ...base, nowRaw: "1051", minGrowthRaw: "50" }, NOW)).toEqual({ decision: "scan", reasons: ["grew"] });
    expect(minGrowthRaw("253322825877")).toBe("2533228258");
    expect(minGrowthRaw(null)).toBe("0");
  });
  it("scans when it cannot tell: no vault, no reading, no baseline", () => {
    expect(gateDecision({ ...base, quoteVault: null }, NOW).reasons).toEqual(["no-vault"]);
    expect(gateDecision({ ...base, nowRaw: null }, NOW).reasons).toEqual(["no-reading"]);
    expect(gateDecision({ ...base, baseline: null }, NOW).reasons).toEqual(["no-baseline"]);
  });
  it("scans when a removal this run could hide an add, or the last real scan is stale", () => {
    expect(gateDecision({ ...base, removalSeenThisRun: true }, NOW).reasons).toEqual(["removal-this-run"]);
    const old = new Date(Date.parse(NOW) - ADD_RESCAN_HOURS * 3600_000).toISOString();
    expect(gateDecision({ ...base, lastScanAt: old }, NOW).reasons).toEqual(["stale"]);
    expect(gateDecision({ ...base, lastScanAt: null }, NOW).reasons).toEqual(["stale"]);
  });
  it("puts pools that are only stale behind pools with a signal", () => {
    expect(scanPriority(["stale"])).toBe(1);
    expect(scanPriority(["grew", "stale"])).toBe(0);
    expect(scanPriority(["no-reading"])).toBe(0);
  });
});

describe("uiToRaw", () => {
  it("converts stored UI amounts exactly", () => {
    expect(uiToRaw(253.32282588, 9)).toBe("253322825880");
    expect(uiToRaw(3e-9, 9)).toBe("3");
    expect(uiToRaw(0, 9)).toBe("0");
    expect(uiToRaw(12.5, 6)).toBe("12500000");
  });
  it("refuses values it cannot convert exactly", () => {
    expect(uiToRaw(-1, 9)).toBeNull();
    expect(uiToRaw(Number.NaN, 9)).toBeNull();
    expect(uiToRaw(1e12, 9)).toBeNull();
  });
});

describe("readVaultBalances", () => {
  const prov = (n: number) => ({ request: { source: "solana-rpc" as const, host: "test", method: "getMultipleAccounts" }, fetchedAt: NOW, bodySha256: String(n).padStart(64, "0") });
  it("reads token amounts in batches of 100 and leaves out closed or non-token accounts", async () => {
    const calls: string[][] = [];
    const rpc = {
      call: async <T,>(method: string, params: unknown[]) => {
        const accs = params[0] as string[];
        calls.push(accs);
        const value = accs.map((a) => (a.endsWith("closed") ? null : a.endsWith("raw") ? { data: ["AAAA", "base64"] } : { data: { parsed: { info: { tokenAmount: { amount: String(a.length) } } } } }));
        return { status: "OK" as const, method, fetched: { data: { context: { slot: 7 + calls.length }, value } as T, provenance: prov(calls.length), bodyText: "{}" } };
      },
    };
    const accounts = Array.from({ length: 150 }, (_, i) => `acct${String(i).padStart(3, "0")}`);
    accounts.push("x-closed", "y-raw", "acct000");
    const r = await readVaultBalances(rpc, accounts);
    expect(calls.map((c) => c.length)).toEqual([100, 52]);
    expect(r.reads).toHaveLength(2);
    expect(r.slot).toBe(9);
    expect(r.balances.get("acct000")).toEqual({ amountRaw: "7" });
    expect(r.balances.has("x-closed")).toBe(false);
    expect(r.balances.has("y-raw")).toBe(false);
    expect(r.errors).toEqual([]);
  });
  it("reports a failed call and reads nothing from it (those pools are scanned as before)", async () => {
    const rpc = { call: async (method: string) => ({ status: "ERROR" as const, method, request: prov(0).request, reason: "429", code: null, httpStatus: 429 }) };
    const r = await readVaultBalances(rpc, ["a", "b"]);
    expect(r.balances.size).toBe(0);
    expect(r.errors).toEqual(["429"]);
  });
});

describe("newestRemovalVault (baseline from stored evidence)", () => {
  const TMP = path.join(__dirname, "..", "..", ".data", "test-tmp", `gate-${process.pid}`);
  afterAll(() => rmSync(TMP, { recursive: true, force: true }));
  const pack = (id: string, account: string, post: number): EvidencePack => ({
    schema: "tripwire.evidence.v1",
    id,
    createdAt: NOW,
    bodies: [],
    rows: [
      { id: "e17", key: "quoteVault.account", label: "", value: account, unit: "address", kind: "observed", source: "solana-rpc", request: null, jsonPointer: null, fetchedAt: null, bodySha256: null, bodyRef: null },
      { id: "e20", key: "quoteVault.post", label: "", value: post, unit: "SOL", kind: "observed", source: "solana-rpc", request: null, jsonPointer: null, fetchedAt: null, bodySha256: null, bodyRef: null },
    ],
  });
  const kase = (removals: Array<{ txSig: string; at: string }>): Case =>
    ({ id: "c", pool: "P", remover: "R", state: "open", removals: removals.map((r) => ({ ...r, quoteRemoved: 1, quoteRemovedUsd: 1, sharePct: 50, quoteVaultPre: 2 })), refills: [] }) as unknown as Case;

  it("uses the newest removal's post balance, exact in base units", () => {
    mkdirSync(TMP, { recursive: true });
    const store = new DataStore(TMP);
    store.writeJson("evidence/old/pack.json", pack("old", "V1", 5));
    store.writeJson("evidence/new/pack.json", pack("new", "V1", 0.000000003));
    const r = newestRemovalVault(store, [kase([{ txSig: "old", at: "2026-12-03T07:00:00Z" }]), kase([{ txSig: "new", at: "2026-12-03T08:00:00Z" }])], 9);
    expect(r).toEqual({ account: "V1", postRaw: "3", at: "2026-12-03T08:00:00Z" });
  });
  it("gives no baseline when the newest removal's pack is missing (the pool is scanned)", () => {
    const store = new DataStore(TMP);
    const r = newestRemovalVault(store, [kase([{ txSig: "old", at: "2026-12-03T07:00:00Z" }, { txSig: "missing", at: "2026-12-03T09:00:00Z" }])], 9);
    expect(r).toEqual({ account: "V1", postRaw: null, at: "2026-12-03T07:00:00Z" });
  });
});

describe("gateNote", () => {
  it("counts outcomes", () => {
    const ch = (outcome: AddGateCheck["outcome"]): AddGateCheck => ({ pool: "p", caseIds: [], quoteVault: null, baselineRaw: null, baselineFrom: null, baselineAt: null, nowRaw: null, minGrowthRaw: "0", decision: "scan", reasons: [], outcome });
    expect(gateNote([ch("skipped"), ch("skipped"), ch("scanned"), ch("deferred")], 1)).toBe(
      "adds: 4 active-case pools checked on Solana (1 RPC call), 2 quote vaults did not grow (no CoinGecko call), 1 scanned, 1 deferred (budget), checked first next run",
    );
    expect(gateNote([], 0)).toBeNull();
  });
});
