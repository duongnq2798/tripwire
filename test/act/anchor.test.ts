/**
 * act/anchor: Memo-only guard, transaction building, dedupe, not-configured path.
 * NO REAL TRANSACTION IS SENT: every RPC call goes to an in-memory fake. Keypairs are generated in the test
 * (throwaway, unfunded, never written anywhere).
 */
import bs58 from "bs58";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  MemoGuardError,
  anchorMemo,
  anchorRun,
  anchorStoredRun,
  assertMemoOnly,
  buildMemoTransaction,
  memoFieldContains,
  nextAnchorPending,
  parseAgentKeypair,
  signMemoOnly,
  type AnchorRpc,
} from "../../agent/act/anchor";
import { DataStore, verifyChain } from "../../agent/act/store";
import { COMPUTE_BUDGET_PROGRAM, MEMO_PROGRAM } from "../../agent/constants";
import type { Fetched } from "../../agent/types";
import { syntheticRun, tempDataDir } from "./helpers";

const SLOT = "2026-12-05T18:22";
const HASH = "ab".repeat(32);
const blockhash = () => Keypair.generate().publicKey.toBase58(); // any 32-byte base58 value

/** In-memory RPC: records calls; sendTransaction only decodes and stores the wire bytes. */
function fakeRpc(handlers: Record<string, (params: unknown[]) => unknown>) {
  const calls: Array<{ method: string; params: unknown[] }> = [];
  const rpc: AnchorRpc = {
    async call<T>(method: string, params: unknown[]): Promise<Fetched<T>> {
      calls.push({ method, params });
      const h = handlers[method];
      if (!h) throw new Error(`fake rpc: unexpected ${method}`);
      const data = (await h(params)) as T;
      return { data, provenance: { request: { source: "solana-rpc", host: "fake", method, rpcParams: params }, fetchedAt: "2026-12-05T18:23:00.000Z", bodySha256: "0".repeat(64) }, bodyText: "" };
    },
  };
  return { rpc, calls };
}

describe("memo string and keypair parsing", () => {
  it("formats the memo as spec'd", () => {
    expect(anchorMemo(SLOT, HASH, 2)).toBe(`tripwire v1|${SLOT}|${HASH}|alerts:2`);
  });

  it("accepts a JSON byte array or base58 secret, and never echoes a bad value", () => {
    const kp = Keypair.generate();
    expect(parseAgentKeypair(JSON.stringify(Array.from(kp.secretKey))).publicKey.equals(kp.publicKey)).toBe(true);
    expect(parseAgentKeypair(bs58.encode(kp.secretKey)).publicKey.equals(kp.publicKey)).toBe(true);
    const bad = "[1,2,3,999]";
    expect(() => parseAgentKeypair(bad)).toThrow(/value not shown/);
    try {
      parseAgentKeypair("notbase58!!0OIl");
    } catch (e) {
      expect((e as Error).message).not.toContain("notbase58");
    }
  });

  it("matches the getSignaturesForAddress memo format", () => {
    const m = anchorMemo(SLOT, HASH, 0);
    expect(memoFieldContains(`[${m.length}] ${m}`, m)).toBe(true);
    expect(memoFieldContains(`[5] other; [${m.length}] ${m}`, m)).toBe(true);
    expect(memoFieldContains(`[10] tripwire v1|${SLOT}|${"cd".repeat(32)}|alerts:0`, m)).toBe(false);
    expect(memoFieldContains(null, m)).toBe(false);
  });
});

describe("Memo-only guard", () => {
  const kp = Keypair.generate();

  it("builds a Memo (+ optional ComputeBudget) transaction and signs it", () => {
    const memo = anchorMemo(SLOT, HASH, 1);
    const tx = buildMemoTransaction({ payer: kp.publicKey, memo, recentBlockhash: blockhash(), computeUnitLimit: 30_000, computeUnitPriceMicroLamports: 1 });
    expect(tx.instructions.map((i) => i.programId.toBase58())).toEqual([COMPUTE_BUDGET_PROGRAM, COMPUTE_BUDGET_PROGRAM, MEMO_PROGRAM]);
    signMemoOnly(tx, kp);
    expect(tx.verifySignatures()).toBe(true);
    const decoded = Transaction.from(tx.serialize());
    expect(Buffer.from(decoded.instructions[2].data).toString("utf8")).toBe(memo);
    expect(decoded.feePayer?.equals(kp.publicKey)).toBe(true);
  });

  it("rejects a transaction that also contains a SystemProgram transfer, and does not sign it", () => {
    const tx = buildMemoTransaction({ payer: kp.publicKey, memo: "m", recentBlockhash: blockhash() });
    tx.add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 }));
    expect(() => assertMemoOnly(tx)).toThrow(MemoGuardError);
    expect(() => signMemoOnly(tx, kp)).toThrow(/11111111111111111111111111111111/);
    expect(tx.signatures.every((s) => s.signature === null)).toBe(true);
  });

  it("rejects a versioned transaction with a transfer", () => {
    const msg = new TransactionMessage({
      payerKey: kp.publicKey,
      recentBlockhash: blockhash(),
      instructions: [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 })],
    }).compileToV0Message();
    expect(() => assertMemoOnly(new VersionedTransaction(msg))).toThrow(MemoGuardError);
  });

  it("rejects a transaction with no Memo instruction or a foreign fee payer", () => {
    const empty = new Transaction();
    empty.feePayer = kp.publicKey;
    empty.recentBlockhash = blockhash();
    expect(() => assertMemoOnly(empty)).toThrow(/no Memo/);
    const other = buildMemoTransaction({ payer: new PublicKey(Keypair.generate().publicKey.toBase58()), memo: "m", recentBlockhash: blockhash() });
    expect(() => signMemoOnly(other, kp)).toThrow(/fee payer/);
  });
});

describe("anchorRun", () => {
  it("returns not-configured without error or any RPC call when AGENT_KEYPAIR is unset", async () => {
    for (const secret of [null, "", "   "]) {
      const { rpc, calls } = fakeRpc({});
      const r = await anchorRun({ secret, slot: SLOT, hash: HASH, alertCount: 0, rpc });
      expect(r).toMatchObject({ status: "not-configured", sig: null, lastError: null, memo: anchorMemo(SLOT, HASH, 0) });
      expect(calls).toHaveLength(0);
    }
  });

  it("an invalid key gives failed with a message that does not contain the value", async () => {
    const { rpc, calls } = fakeRpc({});
    const secret = "[7,7,7]";
    const r = await anchorRun({ secret, slot: SLOT, hash: HASH, alertCount: 0, rpc });
    expect(r.status).toBe("failed");
    expect(r.lastError).not.toContain(secret);
    expect(calls).toHaveLength(0);
  });

  it("dedupe: an existing memo tx from the agent address means anchored, nothing sent", async () => {
    const kp = Keypair.generate();
    const memo = anchorMemo(SLOT, HASH, 3);
    const { rpc, calls } = fakeRpc({
      getSignaturesForAddress: () => [
        { signature: "sigFailed", slot: 1, err: { InstructionError: [0, "x"] }, memo: `[${memo.length}] ${memo}`, blockTime: 1 },
        { signature: "sigOk", slot: 2, err: null, memo: `[${memo.length}] ${memo}`, blockTime: 2 },
      ],
    });
    const r = await anchorRun({ secret: JSON.stringify(Array.from(kp.secretKey)), slot: SLOT, hash: HASH, alertCount: 3, rpc });
    expect(r).toMatchObject({ status: "anchored", sig: "sigOk", deduped: true, address: kp.publicKey.toBase58() });
    expect(calls.map((c) => c.method)).toEqual(["getSignaturesForAddress"]);
    expect((calls[0].params as [string])[0]).toBe(kp.publicKey.toBase58());
  });

  it("builds, guards, signs and hands a Memo-only tx to the (fake) RPC, then confirms", async () => {
    const kp = Keypair.generate();
    let wire: string | null = null;
    const { rpc, calls } = fakeRpc({
      getSignaturesForAddress: () => [],
      getLatestBlockhash: () => ({ context: { slot: 1 }, value: { blockhash: blockhash(), lastValidBlockHeight: 100 } }),
      sendTransaction: (p) => {
        wire = (p as [string])[0];
        return bs58.encode(Transaction.from(Buffer.from(wire, "base64")).signature!);
      },
      getSignatureStatuses: () => ({ context: { slot: 2 }, value: [{ err: null, confirmationStatus: "confirmed" }] }),
    });
    const r = await anchorRun({ secret: bs58.encode(kp.secretKey), slot: SLOT, hash: HASH, alertCount: 1, rpc, sleep: async () => {} });
    expect(r.status).toBe("anchored");
    expect(r.deduped).toBe(false);
    expect(calls.map((c) => c.method)).toEqual(["getSignaturesForAddress", "getLatestBlockhash", "sendTransaction", "getSignatureStatuses"]);
    const tx = Transaction.from(Buffer.from(wire!, "base64"));
    expect(() => assertMemoOnly(tx, kp.publicKey)).not.toThrow();
    expect(tx.verifySignatures()).toBe(true);
    expect(tx.instructions).toHaveLength(1);
    expect(Buffer.from(tx.instructions[0].data).toString("utf8")).toBe(anchorMemo(SLOT, HASH, 1));
    expect(r.sig).toBe(bs58.encode(tx.signature!));
    expect(JSON.stringify(r)).not.toContain(bs58.encode(kp.secretKey));
  });

  it("send failure or a failed dedupe check gives pending (retried next run)", async () => {
    const kp = Keypair.generate();
    const secret = bs58.encode(kp.secretKey);
    const sendFails = fakeRpc({
      getSignaturesForAddress: () => [],
      getLatestBlockhash: () => ({ value: { blockhash: blockhash(), lastValidBlockHeight: 1 } }),
      sendTransaction: () => {
        throw new Error("RPC sendTransaction: insufficient funds for fee at https://rpc.example/secret-path");
      },
    });
    const r1 = await anchorRun({ secret, slot: SLOT, hash: HASH, alertCount: 0, rpc: sendFails.rpc });
    expect(r1.status).toBe("pending");
    expect(r1.lastError).not.toContain("secret-path");
    const dedupeFails = fakeRpc({ getSignaturesForAddress: () => { throw new Error("HTTP 429"); } });
    const r2 = await anchorRun({ secret, slot: SLOT, hash: HASH, alertCount: 0, rpc: dedupeFails.rpc });
    expect(r2.status).toBe("pending");
    expect(dedupeFails.calls.map((c) => c.method)).toEqual(["getSignaturesForAddress"]);
  });

  it("unconfirmed after the poll window gives pending with the sig", async () => {
    const kp = Keypair.generate();
    const { rpc } = fakeRpc({
      getSignaturesForAddress: () => [],
      getLatestBlockhash: () => ({ value: { blockhash: blockhash(), lastValidBlockHeight: 1 } }),
      sendTransaction: () => "fakeSig",
      getSignatureStatuses: () => ({ value: [null] }),
    });
    const r = await anchorRun({ secret: bs58.encode(kp.secretKey), slot: SLOT, hash: HASH, alertCount: 0, rpc, confirmTimeoutMs: 4, pollMs: 2, sleep: async () => {} });
    expect(r).toMatchObject({ status: "pending", sig: "fakeSig" });
  });
});

describe("anchorStoredRun", () => {
  it("records the result in the run file without breaking the chain", async () => {
    const store = new DataStore(tempDataDir());
    const run = syntheticRun(SLOT, null); // SYNTHETIC run
    store.writeRun(run);
    const nc = await anchorStoredRun(store, SLOT, { secret: null, rpc: fakeRpc({}).rpc });
    expect(nc.result.status).toBe("not-configured");
    expect(nc.run.anchor).toMatchObject({ status: "not-configured", memo: anchorMemo(SLOT, run.hash, 0), attempts: 0 });

    const kp = Keypair.generate();
    const memo = anchorMemo(SLOT, run.hash, 0);
    const { rpc } = fakeRpc({ getSignaturesForAddress: () => [{ signature: "memoSig1", slot: 1, err: null, memo: `[${memo.length}] ${memo}`, blockTime: 1 }] });
    const done = await anchorStoredRun(store, SLOT, { secret: bs58.encode(kp.secretKey), rpc });
    expect(done.run.memoSig).toBe("memoSig1");
    expect(done.run.anchor).toMatchObject({ status: "anchored", attempts: 1 });
    expect(store.readChainHead()).toMatchObject({ memoSig: "memoSig1", anchorStatus: "anchored", hash: run.hash });
    expect(verifyChain(store.dir).ok).toBe(true);

    // Already anchored: no RPC call at all.
    const again = fakeRpc({});
    await anchorStoredRun(store, SLOT, { secret: bs58.encode(kp.secretKey), rpc: again.rpc });
    expect(again.calls).toHaveLength(0);
  });

  it("nextAnchorPending queues pending/failed slots and drops anchored ones", () => {
    expect(nextAnchorPending([], SLOT, "pending")).toEqual([SLOT]);
    expect(nextAnchorPending([SLOT], SLOT, "anchored")).toEqual([]);
    expect(nextAnchorPending(["a", "b", "c"], "d", "failed", 2)).toEqual(["c", "d"]);
  });
});
