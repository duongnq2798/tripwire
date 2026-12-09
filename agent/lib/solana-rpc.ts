/**
 * Solana JSON-RPC client for the agent (copied from apps/thin-ice/src/lib/solana-rpc.ts and adapted).
 *
 * Differences from Thin Ice:
 *  - `call()` returns `Fetched<T>` with provenance (method + params, fetched_at, sha256 of the full body).
 *    The RPC URL is reduced to its host in provenance (a private RPC URL may embed a key).
 *  - Paced (< 5 req/s by default) and counted per method.
 *  - Typed helpers for the methods Tripwire uses: getTransaction (jsonParsed, v0), getTokenAccountBalance,
 *    getTokenSupply, getSignaturesForAddress.
 */
import { fetchRaw, pacer } from "./http";
import { CallCounter } from "./coingecko";
import type { Fetched, RequestDescriptor } from "../types";

export const PUBLIC_RPC = "https://api.mainnet-beta.solana.com";

export function rpcUrl(): string {
  return process.env.SOLANA_RPC_URL?.trim() || PUBLIC_RPC;
}

/** Host only: never the path or query (they may contain a provider key). */
export function rpcHost(url = rpcUrl()): string {
  try {
    return new URL(url).host;
  } catch {
    return "invalid-rpc-url";
  }
}

export class RpcError extends Error {
  constructor(
    public method: string,
    public code: number,
    message: string,
  ) {
    super(`RPC ${method}: ${message}`);
    this.name = "RpcError";
  }
}

interface RpcResp<T> {
  result?: T;
  error?: { code: number; message: string };
}

export class SolanaRpcClient {
  readonly counter: CallCounter;
  private readonly pace: () => Promise<void>;
  private readonly url: string;

  constructor(opts: { url?: string; perSecond?: number; counter?: CallCounter } = {}) {
    this.url = opts.url ?? rpcUrl();
    this.counter = opts.counter ?? new CallCounter();
    this.pace = pacer(opts.perSecond ?? 4);
  }

  async call<T>(method: string, params: unknown[]): Promise<Fetched<T>> {
    const request: RequestDescriptor = { source: "solana-rpc", host: rpcHost(this.url), method, rpcParams: params };
    await this.pace();
    let raw;
    try {
      raw = await fetchRaw(this.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        timeoutMs: 20_000,
      });
    } catch (e) {
      this.counter.record(method, false, (e as { status?: number }).status);
      throw e;
    }
    const parsed = JSON.parse(raw.bodyText) as RpcResp<T>;
    if (parsed.error) {
      this.counter.record(method, false);
      throw new RpcError(method, parsed.error.code, parsed.error.message);
    }
    this.counter.record(method, true, raw.status);
    return {
      data: parsed.result as T,
      provenance: { request, fetchedAt: raw.fetchedAt, bodySha256: raw.bodySha256 },
      bodyText: raw.bodyText,
    };
  }

  /** Returns `data: null` when the node does not (yet) have the transaction. */
  getTransaction(sig: string) {
    return this.call<ParsedTransaction | null>("getTransaction", [
      sig,
      { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "confirmed" },
    ]);
  }

  getTokenAccountBalance(account: string) {
    return this.call<{ context: { slot: number }; value: UiTokenAmount }>("getTokenAccountBalance", [
      account,
      { commitment: "confirmed" },
    ]);
  }

  getTokenSupply(mint: string) {
    return this.call<{ context: { slot: number }; value: UiTokenAmount }>("getTokenSupply", [mint, { commitment: "confirmed" }]);
  }

  getSignaturesForAddress(address: string, p: { limit?: number; before?: string; until?: string } = {}) {
    return this.call<SignatureInfo[]>("getSignaturesForAddress", [
      address,
      { limit: p.limit ?? 20, before: p.before, until: p.until, commitment: "confirmed" },
    ]);
  }
}

/* ---------------- Response shapes (jsonParsed) ---------------- */

export interface UiTokenAmount {
  amount: string;
  decimals: number;
  uiAmount: number | null;
  uiAmountString: string;
}

export interface TokenBalance {
  accountIndex: number;
  mint: string;
  owner?: string;
  programId?: string;
  uiTokenAmount: UiTokenAmount;
}

export interface ParsedAccountKey {
  pubkey: string;
  signer: boolean;
  writable: boolean;
  source?: "transaction" | "lookupTable";
}

export interface ParsedInstruction {
  programId: string;
  program?: string;
  parsed?: unknown;
  accounts?: string[];
  data?: string;
  stackHeight?: number | null;
}

export interface ParsedTransaction {
  slot: number;
  blockTime: number | null;
  version?: number | "legacy";
  meta: {
    err: unknown;
    fee: number;
    preBalances: number[];
    postBalances: number[];
    preTokenBalances?: TokenBalance[];
    postTokenBalances?: TokenBalance[];
    innerInstructions?: Array<{ index: number; instructions: ParsedInstruction[] }>;
    logMessages?: string[];
    loadedAddresses?: { writable: string[]; readonly: string[] };
    [k: string]: unknown;
  } | null;
  transaction: {
    signatures: string[];
    message: {
      accountKeys: ParsedAccountKey[];
      instructions: ParsedInstruction[];
      recentBlockhash: string;
      [k: string]: unknown;
    };
  };
}

export interface SignatureInfo {
  signature: string;
  slot: number;
  err: unknown;
  memo: string | null;
  blockTime: number | null;
  confirmationStatus?: string;
}

export function isValidSolanaAddress(s: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
}
