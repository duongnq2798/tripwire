/**
 * Mainnet Memo anchor: one Memo transaction per run carrying "tripwire v1|{slot}|{hash}|alerts:{n}",
 * signed by the fee-only AGENT_KEYPAIR.
 *
 * Safety:
 *  - Memo-only guard: `signMemoOnly` (the only signing path here) refuses any transaction that invokes a program
 *    other than Memo or ComputeBudget, or whose fee payer is not the agent key.
 *  - Dedupe: before sending, the agent address's recent signatures are scanned for the same memo string
 *    (getSignaturesForAddress returns each tx's memo); a match means "already anchored", nothing is sent.
 *  - The secret key is never logged, returned, or put in an error message.
 *  - AGENT_KEYPAIR unset → status "not-configured", no error, no network call.
 *
 * Status values follow `AnchorStatus` in agent/types.ts: anchored | pending | not-configured | failed.
 */
import bs58 from "bs58";
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";
import { COMPUTE_BUDGET_PROGRAM, MEMO_PROGRAM } from "../constants";
import type { AnchorStatus, Fetched, Iso, RunFile, SlotId } from "../types";
import type { SignatureInfo } from "../lib/solana-rpc";
import { anchorMemo } from "./canonical";
import type { DataStore } from "./store";

export { anchorMemo } from "./canonical";

export const ALLOWED_PROGRAMS: readonly string[] = [MEMO_PROGRAM, COMPUTE_BUDGET_PROGRAM];

/** The subset of SolanaRpcClient the anchor needs (tests pass a fake; nothing real is sent in tests). */
export interface AnchorRpc {
  call<T>(method: string, params: unknown[]): Promise<Fetched<T>>;
}

export interface AnchorResult {
  status: AnchorStatus;
  memo: string;
  /** Memo tx signature: set when anchored, or when sent but not yet confirmed (pending). */
  sig: string | null;
  /** True when an existing memo tx was found and nothing was sent. */
  deduped: boolean;
  /** Agent public address (public; null when not configured or the key is invalid). */
  address: string | null;
  lastError: string | null;
}

export class MemoGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MemoGuardError";
  }
}

/* ======================================================================
 * Keypair
 * ==================================================================== */

/**
 * Parses AGENT_KEYPAIR: a JSON byte array (solana-keygen file content, 64 bytes) or a base58 secret key
 * (64 bytes; a 32-byte seed is also accepted). Errors never include any part of the input.
 */
export function parseAgentKeypair(secret: string): Keypair {
  const s = secret.trim();
  let bytes: Uint8Array;
  try {
    if (s.startsWith("[")) {
      const arr = JSON.parse(s) as unknown;
      if (!Array.isArray(arr) || !arr.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) throw new Error("bad");
      bytes = Uint8Array.from(arr as number[]);
    } else {
      bytes = bs58.decode(s);
    }
    if (bytes.length === 64) return Keypair.fromSecretKey(bytes);
    if (bytes.length === 32) return Keypair.fromSeed(bytes);
  } catch {
    /* fall through to the generic error */
  }
  throw new Error("AGENT_KEYPAIR is not a valid JSON byte array or base58 secret key (value not shown)");
}

/* ======================================================================
 * Transaction building and the guard
 * ==================================================================== */

export interface BuildMemoTxOpts {
  payer: PublicKey;
  memo: string;
  recentBlockhash: string;
  lastValidBlockHeight?: number;
  /** Optional ComputeBudget instructions (priority fee). Both off by default. */
  computeUnitLimit?: number;
  computeUnitPriceMicroLamports?: number;
}

export function memoInstruction(memo: string, signer: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(MEMO_PROGRAM),
    keys: [{ pubkey: signer, isSigner: true, isWritable: false }],
    data: Buffer.from(memo, "utf8"),
  });
}

/** Unsigned legacy transaction: [ComputeBudget...] + one Memo instruction, fee payer = agent. */
export function buildMemoTransaction(o: BuildMemoTxOpts): Transaction {
  const tx = new Transaction();
  tx.feePayer = o.payer;
  tx.recentBlockhash = o.recentBlockhash;
  if (o.lastValidBlockHeight != null) tx.lastValidBlockHeight = o.lastValidBlockHeight;
  if (o.computeUnitLimit) tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: o.computeUnitLimit }));
  if (o.computeUnitPriceMicroLamports) tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: o.computeUnitPriceMicroLamports }));
  tx.add(memoInstruction(o.memo, o.payer));
  return tx;
}

/** Program ids invoked by a transaction's top-level instructions (legacy or versioned). */
export function invokedPrograms(tx: Transaction | VersionedTransaction): string[] {
  if (tx instanceof VersionedTransaction) {
    const keys = tx.message.staticAccountKeys;
    return tx.message.compiledInstructions.map((ix) => {
      const k = keys[ix.programIdIndex];
      // A program id can never come from a lookup table; an out-of-range index is itself a violation.
      return k ? k.toBase58() : `<lookup-table index ${ix.programIdIndex}>`;
    });
  }
  return tx.instructions.map((ix) => ix.programId.toBase58());
}

/**
 * Throws MemoGuardError unless every instruction invokes Memo or ComputeBudget, there is at least one Memo
 * instruction, and (when `payer` is given) the fee payer is the agent key.
 */
export function assertMemoOnly(tx: Transaction | VersionedTransaction, payer?: PublicKey): void {
  const programs = invokedPrograms(tx);
  const bad = [...new Set(programs.filter((p) => !ALLOWED_PROGRAMS.includes(p)))];
  if (bad.length) throw new MemoGuardError(`Memo-only guard: refusing to sign a transaction that invokes ${bad.join(", ")}`);
  if (!programs.includes(MEMO_PROGRAM)) throw new MemoGuardError("Memo-only guard: transaction has no Memo instruction");
  if (payer) {
    const feePayer = tx instanceof VersionedTransaction ? tx.message.staticAccountKeys[0] : tx.feePayer;
    if (!feePayer || !feePayer.equals(payer)) throw new MemoGuardError("Memo-only guard: fee payer is not the agent key");
  }
}

/** The only signing path: guard first, then sign. */
export function signMemoOnly(tx: Transaction, keypair: Keypair): Transaction {
  assertMemoOnly(tx, keypair.publicKey);
  tx.sign(keypair);
  return tx;
}

/* ======================================================================
 * Dedupe and send
 * ==================================================================== */

/** getSignaturesForAddress returns memos as "[len] text" (several joined by "; "). */
export function memoFieldContains(field: string | null | undefined, memo: string): boolean {
  return !!field && field.includes(memo);
}

/** Successful tx from `address` whose memo is `memo`, among its `limit` most recent signatures. */
export async function findExistingMemo(rpc: AnchorRpc, address: string, memo: string, limit = 100): Promise<SignatureInfo | null> {
  const r = await rpc.call<SignatureInfo[]>("getSignaturesForAddress", [address, { limit, commitment: "confirmed" }]);
  return (r.data ?? []).find((s) => s.err == null && memoFieldContains(s.memo, memo)) ?? null;
}

/** Error text safe to store: URLs reduced to [url] (an RPC URL may carry a provider key). */
function safeError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/https?:\/\/\S+/g, "[url]").slice(0, 300);
}

export interface AnchorOpts {
  /** AGENT_KEYPAIR value (never logged). Null/empty → not-configured. */
  secret: string | null;
  slot: SlotId;
  hash: string;
  alertCount: number;
  rpc: AnchorRpc;
  /** How long to poll getSignatureStatuses after sending. Default 30 s. */
  confirmTimeoutMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Signatures scanned for dedupe. Default 100 (> one day of runs). */
  dedupeLimit?: number;
  computeUnitLimit?: number;
  computeUnitPriceMicroLamports?: number;
}

export async function anchorRun(o: AnchorOpts): Promise<AnchorResult> {
  const memo = anchorMemo(o.slot, o.hash, o.alertCount);
  const base: AnchorResult = { status: "not-configured", memo, sig: null, deduped: false, address: null, lastError: null };
  if (!o.secret || !o.secret.trim()) return base;

  let keypair: Keypair;
  try {
    keypair = parseAgentKeypair(o.secret);
  } catch (e) {
    return { ...base, status: "failed", lastError: (e as Error).message };
  }
  const address = keypair.publicKey.toBase58();
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  // 1. Dedupe.
  try {
    const existing = await findExistingMemo(o.rpc, address, memo, o.dedupeLimit ?? 100);
    if (existing) return { ...base, status: "anchored", sig: existing.signature, deduped: true, address };
  } catch (e) {
    // Without the dedupe check we must not send (it could double-anchor): retry next run.
    return { ...base, status: "pending", address, lastError: `dedupe check failed: ${safeError(e)}` };
  }

  // 2. Build, guard, sign, send.
  let sig: string;
  try {
    const bh = await o.rpc.call<{ value: { blockhash: string; lastValidBlockHeight: number } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
    const tx = buildMemoTransaction({
      payer: keypair.publicKey,
      memo,
      recentBlockhash: bh.data.value.blockhash,
      lastValidBlockHeight: bh.data.value.lastValidBlockHeight,
      computeUnitLimit: o.computeUnitLimit,
      computeUnitPriceMicroLamports: o.computeUnitPriceMicroLamports,
    });
    signMemoOnly(tx, keypair);
    const wire = tx.serialize().toString("base64");
    const sent = await o.rpc.call<string>("sendTransaction", [wire, { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 5 }]);
    sig = sent.data;
  } catch (e) {
    if (e instanceof MemoGuardError) return { ...base, status: "failed", address, lastError: e.message };
    return { ...base, status: "pending", address, lastError: `send failed: ${safeError(e)}` };
  }

  // 3. Confirm.
  const deadline = (o.confirmTimeoutMs ?? 30_000) / (o.pollMs ?? 2_000);
  for (let i = 0; i <= deadline; i++) {
    try {
      const st = await o.rpc.call<{ value: Array<{ err: unknown; confirmationStatus?: string } | null> }>("getSignatureStatuses", [[sig]]);
      const s = st.data.value?.[0];
      if (s) {
        if (s.err != null) return { ...base, status: "failed", sig, address, lastError: `memo tx failed on chain: ${safeError(JSON.stringify(s.err))}` };
        if (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized") return { ...base, status: "anchored", sig, address };
      }
    } catch {
      /* keep polling */
    }
    if (i < deadline) await sleep(o.pollMs ?? 2_000);
  }
  return { ...base, status: "pending", sig, address, lastError: "sent, not confirmed yet (dedupe will find it next run if it landed)" };
}

/* ======================================================================
 * Stored runs
 * ==================================================================== */

/**
 * Anchors a stored run and records the result in its file (memoSig/anchor only; outside the hash).
 * An already-anchored run is returned unchanged with no network call.
 */
export async function anchorStoredRun(
  store: DataStore,
  slot: SlotId,
  o: Omit<AnchorOpts, "slot" | "hash" | "alertCount">,
  now: Iso = new Date().toISOString(),
): Promise<{ result: AnchorResult; run: RunFile }> {
  const run = store.readRun(slot);
  if (!run) throw new Error(`no run file for slot ${slot}`);
  const memo = anchorMemo(run.slot, run.hash, run.alerts.length);
  if (run.anchor?.status === "anchored" && run.memoSig) {
    return { result: { status: "anchored", memo, sig: run.memoSig, deduped: true, address: null, lastError: null }, run };
  }
  const result = await anchorRun({ ...o, slot: run.slot, hash: run.hash, alertCount: run.alerts.length });
  const attempted = result.status !== "not-configured";
  const next = store.updateRunAnchor(
    slot,
    {
      memoSig: result.status === "anchored" ? result.sig : null,
      anchor: {
        status: result.status,
        memo,
        attempts: (run.anchor?.attempts ?? 0) + (attempted ? 1 : 0),
        lastError: result.status === "pending" && result.sig ? `${result.lastError ?? "pending"} (sig ${result.sig})` : result.lastError,
      },
    },
    now,
  );
  return { result, run: next };
}

/** state.anchorPending after an anchor attempt: pending/failed slots stay queued (newest `cap` kept). */
export function nextAnchorPending(list: SlotId[], slot: SlotId, status: AnchorStatus, cap = 16): SlotId[] {
  const set = new Set(list);
  if (status === "pending" || status === "failed") set.add(slot);
  else set.delete(slot);
  return [...set].sort().slice(-cap);
}
