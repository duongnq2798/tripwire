/**
 * R4 sources ("did the remover sell?") and the RPC source wrapper, on recorded bodies (no network).
 * Inputs marked synthetic are built in the test.
 */
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { RpcError } from "../../agent/lib/solana-rpc";
import { analyzeRemoverSwap, removerActivityFromRpc, removerActivityFromTrades, selectSignaturesInWindow } from "../../agent/sources/remover";
import { fetchedFromStored, fixtureRpcTransport } from "../../agent/sources/fixtures";
import { SolanaRpcSource, classifyPoolOrigin, fetchAndVerifyRemoval, parsePoolAccount, type SignatureInfo } from "../../agent/sources/rpc";
import { LAYOUT, WSOL } from "../../agent/constants";
import type { Fetched } from "../../agent/types";
import type { JsonApiList, TradeAttrs } from "../../agent/sources/coingecko";
import { POOLS, clone, removal, store, tx } from "./helpers";

const ZOTH_BASE = "FB2Fqm9GYvYi8FPfDMQ95NzRTGuuJxdH6a5fpT9oUvsw";
const trades = fetchedFromStored<JsonApiList<TradeAttrs>>(store.byName("zoth-trades.json"));

describe("removerActivityFromTrades (ZOTH, last 300 trades)", () => {
  it("drain at 19:27:46: trades reach back past it and nothing after → not_sold", () => {
    const e = removal("zoth-events-remove.json", POOLS.zoth, "gXZD1Rqj");
    const a = removerActivityFromTrades(trades, { remover: e.from, baseMint: ZOTH_BASE, quoteMint: WSOL, eventAt: e.blockTimestamp, removalTxSig: e.txSig, windowMin: 60 });
    expect(a.status).toBe("not_sold");
    expect(a.source).toBe("coingecko-trades");
    expect(a.provenance[0].bodySha256).toBe(trades.provenance.bodySha256);
  });

  it("first pull at 16:53:55: the 300 trades start at 19:24 → n/a, window too short (never 'not sold')", () => {
    const e = removal("zoth-events-remove.json", POOLS.zoth, "3tFSu3WV");
    const a = removerActivityFromTrades(trades, { remover: e.from, baseMint: ZOTH_BASE, quoteMint: WSOL, eventAt: e.blockTimestamp, removalTxSig: e.txSig, windowMin: 60 });
    expect(a.status).toBe("n/a");
    expect(a.reason).toMatch(/^window too short/);
  });

  it("synthetic: a recorded trade relabelled as the remover's sell inside the window → sold", () => {
    const t = clone(trades);
    const row = t.data.data.find((r) => r.attributes.kind === "sell" && r.attributes.from_token_address === ZOTH_BASE)!;
    const remover = "FzJvdbuYD9DxvvKhrM3z65qMCeP8CWaCk29VqUqirCJe";
    row.attributes.tx_from_address = remover;
    const eventAt = new Date(Date.parse(row.attributes.block_timestamp) - 60_000).toISOString();
    const a = removerActivityFromTrades(t, { remover, baseMint: ZOTH_BASE, quoteMint: WSOL, eventAt, removalTxSig: "x", windowMin: 60 });
    expect(a.status).toBe("sold");
    expect(a.sells).toHaveLength(1);
    expect(a.sells[0].quoteReceived).toBe(Number(row.attributes.to_token_amount));
    expect(a.firstSellAt).toBe(row.attributes.block_timestamp);
  });
});

describe("RPC fallback helpers", () => {
  const sigs = (store.byName("buffet-remover-signatures.json").body as { result: SignatureInfo[] }).result;
  const e = removal("buffet-events-remove.json", POOLS.buffet, "2mnybb1M");

  it("BUFFET remover's 20 latest signatures start 257 s after the drain → not covered", () => {
    const s = selectSignaturesInWindow(sigs, { removalTxSig: e.txSig, eventAt: e.blockTimestamp, windowMin: 60, limit: 20, untilUsed: false });
    expect(s.covered).toBe(false);
    expect(s.selected).toHaveLength(20);
    expect(s.selected[0].blockTime! - 1796191921).toBe(257);
    expect(s.reason).toMatch(/does not reach back/);
  });

  it("a list fetched with until=removal and shorter than the limit is complete", () => {
    const s = selectSignaturesInWindow(sigs.slice(0, 5), { removalTxSig: e.txSig, eventAt: e.blockTimestamp, windowMin: 60, limit: 1000, untilUsed: true });
    expect(s.covered).toBe(true);
    expect(s.selected.map((x) => x.blockTime)).toEqual([...s.selected.map((x) => x.blockTime)].sort());
  });

  it("analyzeRemoverSwap: a removal and an add by the remover are not sells (real ZOTH txs)", () => {
    const remover = "FzJvdbuYD9DxvvKhrM3z65qMCeP8CWaCk29VqUqirCJe";
    const rem = analyzeRemoverSwap(tx("zoth-tx-1.json"), remover, ZOTH_BASE, WSOL);
    expect(rem.baseDelta).toBeGreaterThan(0);
    expect(rem.isSell).toBe(false);
    const add = analyzeRemoverSwap(tx("zoth-add-tx.json"), remover, ZOTH_BASE, WSOL);
    expect(add.baseDelta).toBeLessThan(0);
    expect(add.quoteDelta).toBeLessThan(0.01);
    expect(add.isSell).toBe(false);
  });

  it("analyzeRemoverSwap counts native SOL: BUFFET drain gives the remover ~1304 SOL via lamports", () => {
    const a = analyzeRemoverSwap(tx("buffet-tx.json"), e.from, e.raw.base_token_address, WSOL);
    expect(a.quoteDelta).toBeGreaterThan(1304);
    expect(a.quoteDelta).toBeLessThan(1305);
    expect(a.isSell).toBe(false); // base went up (it came out of the pool)
  });

  it("removerActivityFromRpc over fixtures: list not reaching the removal → n/a with the reason", async () => {
    const rpc = new SolanaRpcSource({ transport: fixtureRpcTransport(store) });
    const a = await removerActivityFromRpc(rpc, { remover: e.from, baseMint: e.raw.base_token_address, quoteMint: WSOL, eventAt: e.blockTimestamp, removalTxSig: e.txSig, windowMin: 60 }, { limit: 20 });
    // The recorded list has 20 entries and was fetched without `until`; the 20 txs are not recorded either.
    expect(a.status).toBe("n/a");
    expect(a.source).toBe("rpc-signatures");
  });
});

describe("SolanaRpcSource", () => {
  it("fetchAndVerifyRemoval over the recorded tx → VERIFIED, provenance from the recording", async () => {
    const rpc = new SolanaRpcSource({ transport: fixtureRpcTransport(store) });
    const e = removal("buffet-events-remove.json", POOLS.buffet, "2mnybb1M");
    const { verification, fetched } = await fetchAndVerifyRemoval(rpc, e, { dex: "pumpswap", verifiedAt: "2026-12-03T04:00:00.000Z" });
    expect(verification.status).toBe("VERIFIED");
    expect(verification.txProvenance!.bodySha256).toBe(store.byName("buffet-tx.json").bodySha256);
    expect(fetched).not.toBeNull();
    expect(rpc.stats().byMethod.getTransaction.count).toBe(1);
  });

  it("an RPC failure gives PENDING, never UNVERIFIED", async () => {
    const rpc = new SolanaRpcSource({ transport: fixtureRpcTransport(store), retries: 0 });
    const e = removal("tit-events-remove.json", POOLS.tit, "4NM4QXgR");
    const bad = { ...e, txSig: "1111111111111111111111111111111111111111111111111111111111111111" }; // synthetic: no recording
    const { verification } = await fetchAndVerifyRemoval(rpc, bad, { dex: "pumpswap", verifiedAt: "2026-12-03T04:00:00.000Z" });
    expect(verification.status).toBe("PENDING");
    expect(verification.rpcError).toMatch(/no recorded fixture/);
  });

  it("synthetic: transient JSON-RPC errors are retried, then succeed; each attempt is counted", async () => {
    let n = 0;
    const rpc = new SolanaRpcSource({
      retryBaseMs: 1,
      transport: {
        async call<T>(method: string): Promise<Fetched<T>> {
          n++;
          if (n < 3) throw new RpcError(method, -32005, "Node is behind");
          return fetchedFromStored<T>(store.byName("buffet-vault-quote-now.json"));
        },
      },
    });
    const r = await rpc.getTokenAccountBalance("4exdTaPza3EqRQCpckDLyT1HXGWoVSe3MUiRgUEtkEKb");
    expect(r.status).toBe("OK");
    if (r.status === "OK") expect((r.fetched.data as { value: { amount: string } }).value.amount).toBe("20001");
    expect(rpc.stats().byMethod.getTokenAccountBalance).toEqual({ count: 3, errors: 2, status429: 0 });
  });

  it("synthetic: a non-transient JSON-RPC error is not retried", async () => {
    let n = 0;
    const rpc = new SolanaRpcSource({
      retryBaseMs: 1,
      transport: {
        async call(method: string): Promise<never> {
          n++;
          throw new RpcError(method, -32602, "Invalid param");
        },
      },
    });
    const r = await rpc.getTokenSupply("BUxPmz");
    expect(r.status).toBe("ERROR");
    expect(n).toBe(1);
  });

  it("getSignaturesForAddress omits unset before/until in the request params", async () => {
    const seen: unknown[][] = [];
    const rpc = new SolanaRpcSource({
      transport: {
        async call<T>(method: string, params: unknown[]): Promise<Fetched<T>> {
          seen.push(params);
          return fixtureRpcTransport(store).call<T>(method, params);
        },
      },
    });
    const r = await rpc.getSignaturesForAddress("28o6bRSrhTeXz1oHBw1bUfgm4YC1tukmxv6PYmYsu5tR", { limit: 20 });
    expect(r.status).toBe("OK");
    await rpc.getSignaturesForAddress("28o6bRSrhTeXz1oHBw1bUfgm4YC1tukmxv6PYmYsu5tR", { limit: 5, until: "abc" });
    expect(seen).toEqual([
      ["28o6bRSrhTeXz1oHBw1bUfgm4YC1tukmxv6PYmYsu5tR", { limit: 20, commitment: "confirmed" }],
      ["28o6bRSrhTeXz1oHBw1bUfgm4YC1tukmxv6PYmYsu5tR", { limit: 5, commitment: "confirmed", until: "abc" }],
    ]);
  });
});

describe("pool account origin (synthetic account bytes; no recorded getAccountInfo)", () => {
  it("parses PumpSwap layout offsets and classifies a PDA vs a wallet creator", () => {
    const buf = Buffer.alloc(300);
    // Real keys from the fixtures placed at the Day-1 offsets.
    const put = (off: number, b58: string) => Buffer.from(new PublicKey(b58).toBytes()).copy(buf, off);
    put(LAYOUT.pumpswap.creator, "28o6bRSrhTeXz1oHBw1bUfgm4YC1tukmxv6PYmYsu5tR");
    put(LAYOUT.pumpswap.baseMint, WSOL);
    put(LAYOUT.pumpswap.quoteMint, "Hk4oEyDLMYNnJNvpNEiEtYzxWXKEuadUUVpEPLjzfPEn");
    put(LAYOUT.pumpswap.lpMint, "11111111111111111111111111111111");
    put(LAYOUT.pumpswap.baseVault, "4exdTaPza3EqRQCpckDLyT1HXGWoVSe3MUiRgUEtkEKb");
    put(LAYOUT.pumpswap.quoteVault, "11111111111111111111111111111111");
    const acc = parsePoolAccount("pumpswap", buf);
    expect(acc.creator).toBe("28o6bRSrhTeXz1oHBw1bUfgm4YC1tukmxv6PYmYsu5tR");
    expect(acc.mintA).toBe(WSOL);
    expect(acc.vaultA).toBe("4exdTaPza3EqRQCpckDLyT1HXGWoVSe3MUiRgUEtkEKb");
    expect(classifyPoolOrigin("pumpswap", acc.creator)).toBe("pumpswap-user"); // a signer wallet is on-curve
    expect(classifyPoolOrigin("pumpswap", POOLS.buffet)).toBe("pumpfun-canonical"); // a pool address is a PDA
    expect(classifyPoolOrigin("meteora-damm-v2", null)).toBe("damm-v2");
  });
});
