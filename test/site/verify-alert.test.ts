/**
 * Alert Verify (src/lib/verify.ts): a self-consistent edit of an alert file (number changed, `hash` recomputed)
 * must not verify. The alert is tied to its stored response bodies (values re-read at their JSON pointers), to
 * its own computations, and to the run record's decision for the transaction (covered by the run hash).
 *
 * Real data: test/site/fixtures/alert-data/ holds alert 4rdL…FdS2 and its 7 stored bodies, and
 * run-2026-12-03-0437.json its run, copied byte for byte from the agent's data dir (3 Dec 2026, live CoinGecko +
 * Solana mainnet). SYNTHETIC: every edit below, and the memo transaction (no memo has been sent yet).
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { alertHashPreimage, anchorMemo } from "../../agent/act/canonical";
import type { AlertFile, RunFile } from "../../agent/types";
import { resolvePointer, sameValue, verifyAlert } from "../../src/lib/verify";
import { AGENT_WALLET } from "../../src/lib/site";

const ID = "4rdL6WL2kZ1kJxVSeMY4ZhSof6ERvr43GP9537gvJ8ra1qUyLVW4MjmeC9fGXRRBSonMHyuH4zDUsr8ZiPShFdS2";
const FIX = path.join(__dirname, "fixtures");
const DATA = path.join(FIX, "alert-data");
const BASE = "https://data.example/tripwire";
const RPC = "https://rpc.example";

const files: Record<string, string> = {
  [`alerts/${ID}.json`]: readFileSync(path.join(DATA, "alerts", `${ID}.json`), "utf8"),
  "runs/2026-12-03/0437.json": readFileSync(path.join(FIX, "run-2026-12-03-0437.json"), "utf8"),
};
for (const f of readdirSync(path.join(DATA, "evidence", ID))) files[`evidence/${ID}/${f}`] = readFileSync(path.join(DATA, "evidence", ID, f), "utf8");

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function fetchWith(overlay: Record<string, string> = {}, rpc?: (body: { method: string; params: unknown[] }) => unknown): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === RPC) return rpc ? Response.json(rpc(JSON.parse(String(init?.body)))) : new Response("no rpc", { status: 500 });
    const ref = url.slice(BASE.length + 1);
    const text = overlay[ref] ?? files[ref];
    return text === undefined ? new Response("not found", { status: 404 }) : new Response(text, { status: 200 });
  }) as typeof fetch;
}

const run = (overlay?: Record<string, string>, rpc?: Parameters<typeof fetchWith>[1]) => verifyAlert(BASE, ID, () => {}, { fetchImpl: fetchWith(overlay, rpc), rpcUrl: RPC });

/** The alert with `edit` applied and its own hash recomputed (what anyone editing the file could do). */
function rehashed(edit: (a: AlertFile) => void): Record<string, string> {
  const a = JSON.parse(files[`alerts/${ID}.json`]) as AlertFile;
  edit(a);
  a.hash = sha(alertHashPreimage(a));
  return { [`alerts/${ID}.json`]: JSON.stringify(a) };
}

const failed = (r: Awaited<ReturnType<typeof run>>) => r.checks.filter((c) => c.ok === false).map((c) => c.id);

describe("verifyAlert", () => {
  it("matches the stored alert, and says the run is not anchored yet", async () => {
    const r = await run();
    expect(r.outcome).toBe("match");
    expect(r.bodies).toMatchObject({ total: 7, matched: 7, uncheckable: 0 });
    expect(r.values.mismatched).toBe(0);
    expect(r.values.checked).toBeGreaterThan(20);
    expect(r.checks.find((c) => c.id === "decision")?.ok).toBe(true);
    expect(r.checks.find((c) => c.id === "anchor")?.ok).toBeNull();
    expect(r.summary).toMatch(/Not anchored on Solana yet/);
    expect(r.summary).not.toMatch(/alert hash/);
  });

  it("catches a one-byte edit that was not rehashed", async () => {
    const overlay = { [`alerts/${ID}.json`]: files[`alerts/${ID}.json`].replace("1193.957062415", "1193.957062416") };
    const r = await run(overlay);
    expect(r.outcome).toBe("mismatch");
    expect(failed(r)).toContain("alert-hash");
  });

  it("catches an edited USD figure even after the alert hash is recomputed", async () => {
    const r = await run(rehashed((a) => (a.evidence.rows.find((x) => x.key === "quoteRemovedUsd")!.value = 1.23)));
    expect(r.outcome).toBe("mismatch");
    expect(failed(r)).toEqual(expect.arrayContaining(["computations", "inputs"]));
  });

  it("catches an edited observed value (against its stored body) after rehashing", async () => {
    const r = await run(rehashed((a) => (a.evidence.rows.find((x) => x.key === "quoteVault.pre")!.value = 5)));
    expect(r.outcome).toBe("mismatch");
    expect(failed(r)).toContain("values");
  });

  it("catches an edited severity or rule input against the run record's decision", async () => {
    expect(failed(await run(rehashed((a) => (a.severity = "NOTICE"))))).toContain("decision");
    const r = await run(
      rehashed((a) => {
        for (const h of a.hits) if ("quoteRemovedUsd" in h.inputs) h.inputs.quoteRemovedUsd = 1.23;
      }),
    );
    expect(failed(r)).toContain("decision");
  });

  it("checks the run's Solana memo when the run has one (SYNTHETIC memo)", async () => {
    const runFile = JSON.parse(files["runs/2026-12-03/0437.json"]) as RunFile;
    const memoSig = "5".repeat(88);
    const anchored = { ...runFile, memoSig, anchor: { ...runFile.anchor, status: "anchored" as const } };
    const overlay = { "runs/2026-12-03/0437.json": JSON.stringify(anchored) };
    const memoTx = (text: string) => ({
      jsonrpc: "2.0",
      id: 1,
      result: { blockTime: 1, meta: { err: null }, transaction: { message: { accountKeys: [{ pubkey: AGENT_WALLET, signer: true }], instructions: [{ programId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", parsed: text }] } } },
    });
    const good = anchorMemo(runFile.slot, runFile.hash, runFile.alerts.length);
    const ok = await run(overlay, () => memoTx(good));
    expect(ok.outcome).toBe("match");
    expect(ok.checks.find((c) => c.id === "anchor")?.ok).toBe(true);
    expect(ok.summary).toMatch(/Solana memo/);
    const bad = await run(overlay, () => memoTx(good.replace(/alerts:\d+/, "alerts:0")));
    expect(bad.outcome).toBe("mismatch");
    expect(failed(bad)).toContain("anchor");
    const silent = await run(overlay, () => ({ jsonrpc: "2.0", id: 1, result: null }));
    expect(silent.outcome).toBe("partial");
  });
});

describe("pointer helpers", () => {
  it("resolves RFC 6901 pointers and compares values by unit", () => {
    const doc = { a: [{ "b/c": 1 }], d: "2026-12-03T04:24:41Z", e: null };
    expect(resolvePointer(doc, "/a/0/b~1c")).toBe(1);
    expect(resolvePointer(doc, "/a/1")).toBeUndefined();
    expect(sameValue(resolvePointer(doc, "/e"), { value: null, unit: "raw" })).toBe(true);
    expect(sameValue("1193.957062415", { value: 1193.957062415, unit: "SOL" })).toBe(true);
    expect(sameValue("2026-12-03T04:24:41Z", { value: "2026-12-03T04:24:41.000Z", unit: "iso" })).toBe(true);
    expect(sameValue(undefined, { value: 0, unit: "count" })).toBe(false);
    expect(sameValue("5", { value: 6, unit: "count" })).toBe(false);
  });
});
