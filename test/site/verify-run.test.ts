/**
 * /run/[slot] Verify: the browser hash (WebCrypto over agent/act/canonical.ts) equals the agent hash (node:crypto
 * in agent/act/store.ts) for stored runs, and the walk/memo/tamper paths say what they did.
 *
 * Real data: test/site/fixtures/run-2026-12-03-0437.json and -0407.json are run files the agent wrote on 3 Dec
 * 2026 (live CoinGecko + Solana mainnet), copied byte for byte from its data dir. 0437's prev_hash is 0407's hash.
 * SYNTHETIC: the chain built with syntheticRun(), the memo transactions and the RPC responses (no memo has been
 * sent yet: the agent wallet is not funded), labelled where used.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { anchorMemo, runHashPreimage } from "../../agent/act/canonical";
import { runHash } from "../../agent/act/store";
import { sha256Hex as nodeSha256Hex } from "../../agent/lib/http";
import type { RunFile } from "../../agent/types";
import { PUBLIC_SOLANA_RPCS, browserRunHash, checkMemo, memoText, verifyRun, type RunVerifySnapshot } from "../../src/lib/verify-run";
import { parseSlotParam, pointer, runHref, slotParam } from "../../src/lib/run-slot";
import { AGENT_WALLET } from "../../src/lib/site";
import { syntheticRun } from "../act/helpers";

const FIX = path.join(__dirname, "fixtures");
const text0437 = readFileSync(path.join(FIX, "run-2026-12-03-0437.json"), "utf8");
const text0407 = readFileSync(path.join(FIX, "run-2026-12-03-0407.json"), "utf8");

/** A fetch that serves files from a map (ref → raw text) at BASE, and an optional RPC handler. */
const BASE = "https://data.example/tripwire";
const RPC = "https://rpc.example";
function fakeFetch(files: Record<string, string>, rpc?: (body: { method: string; params: unknown[] }) => unknown): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === RPC) {
      if (!rpc) return new Response("no rpc", { status: 500 });
      return Response.json(rpc(JSON.parse(String(init?.body))));
    }
    const ref = url.startsWith(BASE + "/") ? url.slice(BASE.length + 1) : null;
    if (ref && ref in files) return new Response(files[ref], { status: 200 });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

const indexOf = (runs: Array<{ slot: string; ref: string; hash: string; archivedAttempts?: string[] }>) =>
  JSON.stringify({ schema: "tripwire.index.runs.v1", runs, attribution: "Data by CoinGecko API" });

describe("browser run hash = agent run hash", () => {
  for (const [name, text] of [
    ["0437", text0437],
    ["0407", text0407],
  ] as const) {
    it(`stored run ${name}: WebCrypto over canonical.ts equals node:crypto and the stored hash`, async () => {
      const run = JSON.parse(text) as RunFile;
      const browser = await browserRunHash(run);
      expect(browser).toBe(run.hash);
      expect(browser).toBe(runHash(run));
      expect(browser).toBe(nodeSha256Hex(runHashPreimage(run)));
    });
  }

  it("the stored files chain: 0437.prevHash is 0407's recomputed hash", async () => {
    const r0437 = JSON.parse(text0437) as RunFile;
    const r0407 = JSON.parse(text0407) as RunFile;
    expect(r0437.prevHash).toBe(await browserRunHash(r0407));
  });
});

describe("verifyRun", () => {
  it("stored run 0437: hash matches, one link walked, then stops honestly where the index has no earlier file", async () => {
    const r0407 = JSON.parse(text0407) as RunFile;
    const files = {
      "runs/2026-12-03/0437.json": text0437,
      "runs/2026-12-03/0407.json": text0407,
      "index/runs.json": indexOf([{ slot: r0407.slot, ref: "runs/2026-12-03/0407.json", hash: r0407.hash }]),
    };
    const updates: RunVerifySnapshot[] = [];
    const s = await verifyRun({ base: BASE, slot: "2026-12-03T04:37", depth: 8, fetchImpl: fakeFetch(files), onUpdate: (u) => updates.push(u) });
    expect(s.steps.find((x) => x.id === "hash")!.state).toBe("ok");
    expect(s.runHash?.recomputed).toBe(s.runHash?.stored);
    // Not anchored (wallet not funded): reported, not hidden.
    const memo = s.steps.find((x) => x.id === "memo")!;
    expect(memo.state).toBe("unchecked");
    expect(memo.detail).toMatch(/not anchored yet/);
    expect(s.links[0]).toMatchObject({ slot: "2026-12-03T04:07", state: "ok" });
    expect(s.links[1].state).toBe("unchecked"); // 0352 is not in this test's index
    expect(s.phase).toBe("partial");
    // Phases follow the work, in order.
    expect(updates.map((u) => u.phase)).toEqual(["fetching", "hashing", "memo", "walking", "walking", "partial"]);
  });

  it("stored run 0437 with depth 1: match, and says it is not anchored yet", async () => {
    const r0407 = JSON.parse(text0407) as RunFile;
    const files = {
      "runs/2026-12-03/0437.json": text0437,
      "runs/2026-12-03/0407.json": text0407,
      "index/runs.json": indexOf([{ slot: r0407.slot, ref: "runs/2026-12-03/0407.json", hash: r0407.hash }]),
    };
    const s = await verifyRun({ base: BASE, slot: "2026-12-03T04:37", depth: 1, fetchImpl: fakeFetch(files) });
    expect(s.phase).toBe("match");
    expect(s.note).toMatch(/Not anchored on Solana yet/);
  });

  it("tamper test: one digit changed in the browser copy gives a mismatch and skips the rest", async () => {
    const s = await verifyRun({ base: BASE, slot: "2026-12-03T04:37", tamper: true, fetchImpl: fakeFetch({ "runs/2026-12-03/0437.json": text0437 }) });
    expect(s.phase).toBe("mismatch");
    expect(s.tamper).toEqual({ field: "durationMs", from: "70885", to: "70886" });
    expect(s.steps.find((x) => x.id === "chain")!.state).toBe("unchecked");
  });

  it("a stored file edited by one byte is a mismatch", async () => {
    const edited = text0437.replace('"durationMs": 70885', '"durationMs": 70886');
    expect(edited).not.toBe(text0437);
    const s = await verifyRun({ base: BASE, slot: "2026-12-03T04:37", fetchImpl: fakeFetch({ "runs/2026-12-03/0437.json": edited }) });
    expect(s.phase).toBe("mismatch");
  });

  it("a missing run file is 'unreachable', not a verdict", async () => {
    const s = await verifyRun({ base: BASE, slot: "2026-12-03T05:07", fetchImpl: fakeFetch({}) });
    expect(s.phase).toBe("unreachable");
    expect(s.steps[0].state).toBe("fail");
  });

  /* SYNTHETIC chain: three runs, the middle slot re-run (its first attempt archived). */
  function chain() {
    const r1 = syntheticRun("2026-12-03T03:52", null);
    const r2a = syntheticRun("2026-12-03T04:07", r1.hash, { attempt: 1 });
    const r2b = syntheticRun("2026-12-03T04:07", r1.hash, { attempt: 2 });
    // r3 was written after the first attempt of 04:07 (so it points at the archived attempt).
    const r3 = syntheticRun("2026-12-03T04:22", r2a.hash);
    const files: Record<string, string> = {
      "runs/2026-12-03/0352.json": JSON.stringify(r1, null, 2),
      "runs/2026-12-03/0407.json": JSON.stringify(r2b, null, 2),
      "runs/2026-12-03/0407.r1.json": JSON.stringify(r2a, null, 2),
      "runs/2026-12-03/0422.json": JSON.stringify(r3, null, 2),
      "index/runs.json": indexOf([
        { slot: r1.slot, ref: "runs/2026-12-03/0352.json", hash: r1.hash },
        { slot: r2b.slot, ref: "runs/2026-12-03/0407.json", hash: r2b.hash, archivedAttempts: ["runs/2026-12-03/0407.r1.json"] },
        { slot: r3.slot, ref: "runs/2026-12-03/0422.json", hash: r3.hash },
      ]),
    };
    return { r1, r2a, r2b, r3, files };
  }

  it("synthetic chain: walks through an archived attempt back to the first run", async () => {
    const { files } = chain();
    const s = await verifyRun({ base: BASE, slot: "2026-12-03T04:22", depth: 8, fetchImpl: fakeFetch(files) });
    expect(s.links.map((l) => [l.slot, l.ref, l.state])).toEqual([
      ["2026-12-03T04:07", "runs/2026-12-03/0407.r1.json", "ok"],
      ["2026-12-03T03:52", "runs/2026-12-03/0352.json", "ok"],
      ["2026-12-03T03:52", "", "genesis"],
    ]);
    expect(s.phase).toBe("match");
  });

  it("synthetic chain: an edited earlier run breaks the walk at that link", async () => {
    const { r1, files } = chain();
    files["runs/2026-12-03/0352.json"] = JSON.stringify({ ...r1, durationMs: r1.durationMs + 1 }, null, 2);
    const s = await verifyRun({ base: BASE, slot: "2026-12-03T04:22", depth: 8, fetchImpl: fakeFetch(files) });
    expect(s.links.map((l) => l.state)).toEqual(["ok", "fail"]);
    expect(s.phase).toBe("mismatch");
  });

  /* SYNTHETIC memo transactions (jsonParsed getTransaction shape). */
  function anchored(memoOverride?: string, signer = AGENT_WALLET) {
    const base = syntheticRun("2026-12-03T03:52", null);
    const run: RunFile = { ...base, memoSig: "5".repeat(88), anchor: { status: "anchored", memo: anchorMemo(base.slot, base.hash, 0), attempts: 1, lastError: null } };
    const memo = memoOverride ?? anchorMemo(run.slot, run.hash, run.alerts.length);
    const rpc = (b: { method: string; params: unknown[] }) => {
      expect(b.method).toBe("getTransaction");
      expect(b.params[0]).toBe(run.memoSig);
      return {
        jsonrpc: "2.0",
        id: 1,
        result: {
          blockTime: 1764736000,
          meta: { err: null, logMessages: [] },
          transaction: {
            message: {
              accountKeys: [{ pubkey: signer, signer: true }],
              instructions: [{ programId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", program: "spl-memo", parsed: memo }],
            },
          },
        },
      };
    };
    return { files: { "runs/2026-12-03/0352.json": JSON.stringify(run), "index/runs.json": indexOf([]) }, rpc };
  }

  it("synthetic memo: a matching memo from the agent wallet is a full match", async () => {
    const { files, rpc } = anchored();
    const s = await verifyRun({ base: BASE, slot: "2026-12-03T03:52", rpcUrl: RPC, fetchImpl: fakeFetch(files, rpc) });
    expect(s.steps.find((x) => x.id === "memo")!.state).toBe("ok");
    expect(s.phase).toBe("match");
    expect(s.note).toMatch(/Solana memo/);
  });

  it("synthetic memo: a different memo or signer is a mismatch", async () => {
    const a = anchored("tripwire v1|2026-12-03T03:52|deadbeef|alerts:0");
    expect((await verifyRun({ base: BASE, slot: "2026-12-03T03:52", rpcUrl: RPC, fetchImpl: fakeFetch(a.files, a.rpc) })).phase).toBe("mismatch");
    const b = anchored(undefined, "11111111111111111111111111111111");
    expect((await verifyRun({ base: BASE, slot: "2026-12-03T03:52", rpcUrl: RPC, fetchImpl: fakeFetch(b.files, b.rpc) })).phase).toBe("mismatch");
  });

  it("synthetic memo: an unreachable RPC is 'partial', never a match", async () => {
    const { files } = anchored();
    const s = await verifyRun({ base: BASE, slot: "2026-12-03T03:52", rpcUrl: RPC, fetchImpl: fakeFetch(files) });
    expect(s.steps.find((x) => x.id === "memo")!.state).toBe("unchecked");
    expect(s.phase).toBe("partial");
  });

  /* 4 Dec 2026: api.mainnet-beta.solana.com answers HTTP 403 to any request carrying a browser Origin header, so
     the browser tries public RPCs that allow browser calls first and says which one answered. */
  it("memo: falls back to the next public RPC when one refuses, and names the RPC that answered", async () => {
    const { files, rpc } = anchored();
    const A = "https://refuses.example";
    const B = "https://answers.example";
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === A) return new Response("forbidden", { status: 403 });
      if (url === B) return Response.json(rpc(JSON.parse(String(init?.body))));
      return fakeFetch(files)(input, init);
    }) as typeof fetch;
    const memoSig = "5".repeat(88);
    const expected = JSON.parse(files["runs/2026-12-03/0352.json"]).anchor.memo as string;
    const m = await checkMemo(f, [A, B], memoSig, expected);
    expect(m.state).toBe("ok");
    expect(m.detail).toMatch(/answers\.example/);
  });

  it("memo: when every public RPC fails it is 'unchecked' and lists each reason", async () => {
    const f = (async (input: RequestInfo | URL) =>
      String(input).includes("one") ? new Response("forbidden", { status: 403 }) : Response.json({ jsonrpc: "2.0", id: 1, error: { message: "rate limited" } })) as typeof fetch;
    const m = await checkMemo(f, ["https://one.example", "https://two.example"], "5".repeat(88), "x");
    expect(m.state).toBe("unchecked");
    expect(m.detail).toMatch(/one\.example: HTTP 403/);
    expect(m.detail).toMatch(/two\.example: rate limited/);
  });

  it("memo: a transaction one RPC has not indexed yet is asked of the next", async () => {
    const { rpc } = anchored();
    const f = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes("behind") ? Response.json({ jsonrpc: "2.0", id: 1, result: null }) : Response.json(rpc(JSON.parse(String(init?.body))))) as typeof fetch;
    const base = syntheticRun("2026-12-03T03:52", null);
    const m = await checkMemo(f, ["https://behind.example", "https://ahead.example"], "5".repeat(88), anchorMemo(base.slot, base.hash, 0));
    expect(m.state).toBe("ok");
  });

  it("by default the browser asks an RPC that accepts browser calls before api.mainnet-beta.solana.com", async () => {
    expect(PUBLIC_SOLANA_RPCS[0]).toBe("https://solana-rpc.publicnode.com");
    expect(PUBLIC_SOLANA_RPCS).toContain("https://api.mainnet-beta.solana.com");
    const { files, rpc } = anchored();
    const asked: string[] = [];
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (PUBLIC_SOLANA_RPCS.includes(url)) {
        asked.push(url);
        return Response.json(rpc(JSON.parse(String(init?.body))));
      }
      return fakeFetch(files)(input, init);
    }) as typeof fetch;
    const s = await verifyRun({ base: BASE, slot: "2026-12-03T03:52", fetchImpl: f });
    expect(asked).toEqual([PUBLIC_SOLANA_RPCS[0]]);
    expect(s.phase).toBe("match");
  });

  it("memoText reads the Memo program log line when the instruction is not parsed", () => {
    expect(memoText({ meta: { logMessages: ['Program log: Memo (len 5): "hello"'] } })).toBe("hello");
  });
});

describe("run URLs", () => {
  it("drop the colon and parse both forms", () => {
    expect(slotParam("2026-12-03T04:37")).toBe("2026-12-03T0437");
    expect(runHref("2026-12-03T04:37")).toBe("/run/2026-12-03T0437");
    expect(parseSlotParam("2026-12-03T0437")).toBe("2026-12-03T04:37");
    expect(parseSlotParam("2026-12-03T04%3A37")).toBe("2026-12-03T04:37");
    expect(parseSlotParam("2026-12-03T2537")).toBeNull();
    expect(parseSlotParam("../etc")).toBeNull();
  });
  it("escape JSON pointer segments", () => {
    expect(pointer("calls", "coingecko", "byEndpoint", "/onchain/x~y", "count")).toBe("/calls/coingecko/byEndpoint/~1onchain~1x~0y/count");
  });
});
