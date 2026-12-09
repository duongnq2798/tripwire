/**
 * verifyRemoval on recorded removals (BUFFET, TIT, ZOTH, DAMM v2, canonical). Inputs marked "synthetic" are
 * real fixtures deliberately corrupted in the test (signer, amounts, time, meta.err, RPC error); nothing else
 * is hand-written.
 */
import { describe, expect, it } from "vitest";
import { DAMM_V2_POOL_AUTHORITY, PROGRAMS, WSOL } from "../../agent/constants";
import { decimalToRaw, rawToUi, relDiffRaw, sharePctRaw, verifyRemoval, withLpSupply } from "../../agent/sources/rpc";
import { resolvePointer } from "../../agent/sources/stored";
import type { RemovalEvent, VerificationCheckId } from "../../agent/types";
import { POOLS, clone, removal, store, tx } from "./helpers";

const AT = "2026-12-03T04:00:00.000Z";
const check = (v: ReturnType<typeof verifyRemoval>, id: VerificationCheckId) => v.checks.find((c) => c.id === id)!;

describe("amount helpers", () => {
  it("decimalToRaw / rawToUi are exact", () => {
    expect(decimalToRaw("1304.458186956", 9)).toBe(1304458186956n);
    expect(decimalToRaw("845435667.590947", 6)).toBe(845435667590947n);
    expect(decimalToRaw("1.1234567891", 9)).toBe(1123456789n); // extra digits truncated
    expect(rawToUi(1304458186962n, 9)).toBe("1304.458186962");
    expect(rawToUi(6n, 9)).toBe("0.000000006");
    expect(rawToUi(0n, 6)).toBe("0");
    expect(relDiffRaw(100n, 100n)).toBe(0);
    expect(relDiffRaw(1n, 0n)).toBe(Infinity);
    expect(sharePctRaw(265142432378n, 132571216191n)).toBeCloseTo(50, 8);
    expect(sharePctRaw(0n, 0n)).toBeNull();
  });
});

describe("verifyRemoval: BUFFET drain (PumpSwap, ~100%)", () => {
  const ev = removal("buffet-events-remove.json", POOLS.buffet, "2mnybb1M");
  const t = tx("buffet-tx.json");
  const v = verifyRemoval(ev, t, { dex: "pumpswap", verifiedAt: AT, txBodyRef: "fixtures/buffet-tx.json" });

  it("is VERIFIED with every check passing", () => {
    expect(v.status).toBe("VERIFIED");
    expect(v.reasons).toEqual([]);
    expect(v.checks.map((c) => [c.id, c.pass])).toEqual([
      ["tx-found", true],
      ["meta-err-null", true],
      ["signer-matches-tx-from", true],
      ["program-invoked", true],
      ["base-vault-delta", true],
      ["quote-vault-delta", true],
      ["block-time", true],
    ]);
    expect(v.signer).toBe("28o6bRSrhTeXz1oHBw1bUfgm4YC1tukmxv6PYmYsu5tR");
    expect(v.program).toBe(PROGRAMS.pumpswap);
    expect(v.slot).toBe(476463142);
    expect(v.blockTimeDeltaSec).toBe(0);
  });

  it("reads the exact quote vault 1304.458186962 → 0.000000006 SOL (matched by mint, owned by the pool)", () => {
    const q = v.quoteVault!;
    expect(q.account).toBe("4exdTaPza3EqRQCpckDLyT1HXGWoVSe3MUiRgUEtkEKb");
    expect(q.owner).toBe(POOLS.buffet);
    expect(q.mint).toBe(WSOL);
    expect(q.preRaw).toBe("1304458186962");
    expect(q.postRaw).toBe("6");
    expect(q.removedRaw).toBe("1304458186956");
    expect(q.relDiff).toBe(0); // CoinGecko's amount equals the chain delta exactly
    expect(v.quoteSymbol).toBe("SOL");
    expect(v.quoteRemoved).toBe(1304.458186956);
    expect(v.sharePct!).toBeGreaterThan(99.9999);
    expect(v.sharePct!).toBeLessThanOrEqual(100);
    expect(v.sharePct!).toBeCloseTo(100 * (1 - 6 / 1304458186962), 8);
  });

  it("reads the base vault and the remover's LP burn", () => {
    expect(v.baseVault!.account.startsWith("Nnxr3neh")).toBe(true);
    expect(v.baseVault!.pre).toBe(845435667.594399);
    expect(v.baseVault!.post).toBe(0.003452);
    expect(v.baseSharePct!).toBeGreaterThan(99.9999);
    expect(v.lp!.kind).toBe("lp-mint");
    expect(v.lp!.mint!.startsWith("BUxPmz")).toBe(true);
    expect(v.lp!.burned).toBe(24494.897427731);
    expect(v.lp!.removerLpPost).toBe(0);
  });

  it("USD conversion uses the event's own quote price; dispute ratio near 1", () => {
    expect(v.quoteRemovedUsd!).toBeCloseTo(1304.458186956 * ev.quotePriceUsd!, 6);
    expect(v.disputeRatio!).toBeGreaterThan(0.9);
    expect(v.disputeRatio!).toBeLessThan(1.1);
  });

  it("pointers resolve inside the stored tx body", () => {
    const body = store.byName("buffet-tx.json").body;
    expect(resolvePointer(body, v.quoteVault!.prePointer!)).toBe("1304458186962");
    expect(resolvePointer(body, v.quoteVault!.postPointer!)).toBe("6");
    expect(resolvePointer(body, v.pointers!.signer!)).toBe(v.signer);
    expect(resolvePointer(body, v.pointers!.program!)).toBe(PROGRAMS.pumpswap);
    expect(resolvePointer(body, v.pointers!.blockTime)).toBe(1796191921);
    expect(resolvePointer(body, v.pointers!.metaErr)).toBeNull();
  });

  it("withLpSupply computes the burned share of LP supply (supply 0 now → 100%)", () => {
    const lp = withLpSupply(v.lp!, { amount: "0", decimals: 9, uiAmount: 0, uiAmountString: "0" });
    expect(lp.supplyNow).toBe(0);
    expect(lp.burnedSharePct).toBe(100);
  });
});

describe("verifyRemoval: failures (synthetic corruptions of real fixtures)", () => {
  const ev = removal("buffet-events-remove.json", POOLS.buffet, "2mnybb1M");
  const t = tx("buffet-tx.json");

  it("synthetic: corrupted signer in the event → UNVERIFIED with both values", () => {
    const bad: RemovalEvent = clone(ev);
    bad.raw.tx_from_address = "FzJvdbuYD9DxvvKhrM3z65qMCeP8CWaCk29VqUqirCJe"; // the real ZOTH remover (not a signer of the BUFFET tx)
    bad.from = bad.raw.tx_from_address;
    const v = verifyRemoval(bad, t, { dex: "pumpswap", verifiedAt: AT });
    expect(v.status).toBe("UNVERIFIED");
    const c = check(v, "signer-matches-tx-from");
    expect(c.pass).toBe(false);
    expect(c.expected).toBe("FzJvdbuYD9DxvvKhrM3z65qMCeP8CWaCk29VqUqirCJe");
    expect(c.actual).toBe("28o6bRSrhTeXz1oHBw1bUfgm4YC1tukmxv6PYmYsu5tR");
    expect(v.reasons.some((r) => r.startsWith("signer-matches-tx-from"))).toBe(true);
  });

  it("synthetic: corrupted signer flag in the tx → UNVERIFIED", () => {
    const badTx = clone(t);
    badTx.transaction.message.accountKeys[0].signer = false;
    badTx.transaction.message.accountKeys[1].signer = true;
    const v = verifyRemoval(ev, badTx, { dex: "pumpswap", verifiedAt: AT });
    expect(v.status).toBe("UNVERIFIED");
    expect(check(v, "signer-matches-tx-from").actual).toBe("28BQWbMyrgrPMr639xhWaQiyseG4bTFm7FKesVVFHcBR");
  });

  it("synthetic: RPC error → PENDING", () => {
    const v = verifyRemoval(ev, null, { dex: "pumpswap", verifiedAt: AT, rpcError: "429" });
    expect(v.status).toBe("PENDING");
    expect(v.rpcError).toBe("429");
    expect(check(v, "tx-found").pass).toBeNull();
  });

  it("tx not available yet (null) → PENDING", () => {
    const v = verifyRemoval(ev, null, { dex: "pumpswap", verifiedAt: AT });
    expect(v.status).toBe("PENDING");
  });

  it("synthetic: meta.err set → UNVERIFIED", () => {
    const badTx = clone(t);
    badTx.meta!.err = { InstructionError: [3, "Custom"] };
    const v = verifyRemoval(ev, badTx, { dex: "pumpswap", verifiedAt: AT });
    expect(v.status).toBe("UNVERIFIED");
    expect(check(v, "meta-err-null").actual).toContain("InstructionError");
  });

  it("synthetic: event quote amount 1% higher than the vault delta → UNVERIFIED (tolerance 0.5%)", () => {
    const bad: RemovalEvent = clone(ev);
    bad.raw.quote_token_amount = "1317.502768825"; // 1304.458186956 * 1.01
    const v = verifyRemoval(bad, t, { dex: "pumpswap", verifiedAt: AT });
    expect(v.status).toBe("UNVERIFIED");
    const c = check(v, "quote-vault-delta");
    expect(c.pass).toBe(false);
    expect(c.expected).toContain("1317.502768825");
    expect(c.actual).toContain("1304.458186956");
    expect(v.quoteVault!.relDiff).toBeGreaterThan(0.009);
  });

  it("synthetic: event timestamp 5 minutes off → UNVERIFIED", () => {
    const bad: RemovalEvent = clone(ev);
    bad.raw.block_timestamp = "2026-12-02T06:17:01Z";
    const v = verifyRemoval(bad, t, { dex: "pumpswap", verifiedAt: AT });
    expect(v.status).toBe("UNVERIFIED");
    expect(check(v, "block-time").pass).toBe(false);
    expect(v.blockTimeDeltaSec).toBe(-300);
  });

  it("synthetic: wrong DEX claimed (DAMM v2 for a PumpSwap tx) → UNVERIFIED", () => {
    const v = verifyRemoval(ev, t, { dex: "meteora-damm-v2", verifiedAt: AT });
    expect(v.status).toBe("UNVERIFIED");
    expect(check(v, "program-invoked").actual).toBe(`only ${PROGRAMS.pumpswap}`);
  });

  it("synthetic: base mint absent from the tx → UNVERIFIED", () => {
    const bad: RemovalEvent = clone(ev);
    bad.raw.base_token_address = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    const v = verifyRemoval(bad, t, { dex: "pumpswap", verifiedAt: AT });
    expect(v.status).toBe("UNVERIFIED");
    expect(check(v, "base-vault-delta").pass).toBe(false);
  });
});

describe("verifyRemoval: TIT disputed event (D0 input)", () => {
  const ev2 = removal("tit-events-remove.json", POOLS.tit, "4NM4QXgR");
  const v2 = verifyRemoval(ev2, tx("tit-tx-2.json"), { dex: "pumpswap", verifiedAt: AT });

  it("18:34 removal is VERIFIED on chain: 186.891498607 → 0.000000004 SOL (~100%)", () => {
    expect(v2.status).toBe("VERIFIED");
    expect(v2.quoteVault!.preRaw).toBe("186891498607");
    expect(v2.quoteVault!.postRaw).toBe("4");
    expect(v2.quoteRemoved).toBe(186.891498603);
    expect(v2.sharePct!).toBeGreaterThan(99.9999);
  });

  it("CoinGecko volume_in_usd is ~2000x twice the chain quote side (dispute ratio > 3)", () => {
    expect(v2.cgVolumeUsd!).toBeGreaterThan(53_000_000);
    expect(v2.quoteRemovedUsd!).toBeGreaterThan(13_000);
    expect(v2.quoteRemovedUsd!).toBeLessThan(14_000);
    expect(v2.disputeRatio!).toBeGreaterThan(3);
    expect(v2.disputeRatio!).toBeGreaterThan(1000);
  });

  it("18:06 removal is VERIFIED at exactly 50% with a normal ratio", () => {
    const ev1 = removal("tit-events-remove.json", POOLS.tit, "UhK5ATUM");
    const v1 = verifyRemoval(ev1, tx("tit-tx-1.json"), { dex: "pumpswap", verifiedAt: AT });
    expect(v1.status).toBe("VERIFIED");
    expect(v1.sharePct!).toBeCloseTo(50, 6);
    expect(v1.disputeRatio!).toBeLessThan(3);
    expect(v1.disputeRatio!).toBeGreaterThan(1 / 3);
  });
});

describe("verifyRemoval: Meteora DAMM v2 (GROKLET/SOL)", () => {
  const ev = removal("dammv2-events-remove.json", POOLS.groklet, "2D5ddaVe");
  const v = verifyRemoval(ev, tx("dammv2-tx.json"), { dex: "meteora-damm-v2", verifiedAt: AT });

  it("is VERIFIED; vaults are owned by the DAMM v2 pool authority", () => {
    expect(v.status).toBe("VERIFIED");
    expect(v.program).toBe(PROGRAMS["meteora-damm-v2"]);
    expect(v.quoteVault!.owner).toBe(DAMM_V2_POOL_AUTHORITY);
    expect(v.baseVault!.owner).toBe(DAMM_V2_POOL_AUTHORITY);
    expect(v.quoteVault!.preRaw).toBe("370301091502");
    expect(v.quoteVault!.postRaw).toBe("1362");
    expect(v.quoteVault!.relDiff).toBe(0);
    expect(v.sharePct!).toBeGreaterThan(99.999);
  });

  it("base side differs from the event by ~0.2%, inside the 0.5% tolerance", () => {
    expect(v.baseVault!.relDiff).toBeGreaterThan(0.001);
    expect(v.baseVault!.relDiff).toBeLessThan(0.005);
  });

  it("the remover's temporary WSOL account (closed in the tx) is not mistaken for a vault", () => {
    expect(v.quoteVault!.account).not.toBe(tx("dammv2-tx.json").transaction.message.accountKeys[1].pubkey);
  });

  it("LP context is the closed position NFT (no LP mint)", () => {
    expect(v.lp!.kind).toBe("position-nft");
    expect(v.lp!.mint!.startsWith("GSZieU")).toBe(true);
    expect(v.lp!.burned).toBe(1);
    expect(withLpSupply(v.lp!, { amount: "0", decimals: 0, uiAmount: 0, uiAmountString: "0" }).burnedSharePct).toBeNull();
  });
});

describe("verifyRemoval: ZOTH repeat remover and the canonical control", () => {
  it("ZOTH first pull is 23.5%, second ~100%", () => {
    const e1 = removal("zoth-events-remove.json", POOLS.zoth, "3tFSu3WV");
    const e2 = removal("zoth-events-remove.json", POOLS.zoth, "gXZD1Rqj");
    const v1 = verifyRemoval(e1, tx("zoth-tx-1.json"), { dex: "pumpswap", verifiedAt: AT });
    const v2 = verifyRemoval(e2, tx("zoth-tx-2.json"), { dex: "pumpswap", verifiedAt: AT });
    expect(v1.status).toBe("VERIFIED");
    expect(v2.status).toBe("VERIFIED");
    expect(v1.sharePct!).toBeCloseTo(23.5, 1);
    expect(v2.sharePct!).toBeGreaterThan(99.9999);
    expect(v1.signer).toBe(v2.signer);
  });

  it("canonical pump.fun pool third-party exit is VERIFIED at 0.47%", () => {
    const e = removal("canonical-events-remove.json", POOLS.ansem, "2QozZKTj");
    const v = verifyRemoval(e, tx("canonical-tx.json"), { dex: "pumpswap", verifiedAt: AT });
    expect(v.status).toBe("VERIFIED");
    expect(v.sharePct!).toBeCloseTo(0.47, 2);
  });

  it("the wrong tx for an event is UNVERIFIED (ZOTH event 1 against ZOTH tx 2)", () => {
    const e1 = removal("zoth-events-remove.json", POOLS.zoth, "3tFSu3WV");
    const v = verifyRemoval(e1, tx("zoth-tx-2.json"), { dex: "pumpswap", verifiedAt: AT });
    expect(v.status).toBe("UNVERIFIED");
    expect(check(v, "quote-vault-delta").pass).toBe(false);
    expect(check(v, "block-time").pass).toBe(false);
  });
});

describe("verifyRemoval: a version-1 transaction (9 Dec 2026)", () => {
  // Real: getTransaction with maxSupportedTransactionVersion 0 failed on this removal with -32015 "Transaction
  // version (1) is not supported", so it stayed PENDING run after run. Read with 1, it has the v0 jsonParsed shape.
  const ev = removal("v1-events-remove.json", "HCJQeigNKtXYAhtaTUnBQVdhePZcJ923xT1yijvhFVad", "55x6MACA");
  const t = tx("v1-tx.json");
  const v = verifyRemoval(ev, t, { dex: "pumpswap", verifiedAt: AT, txBodyRef: "fixtures/v1-tx.json" });

  it("is a version-1 transaction", () => {
    expect((t as { version?: unknown }).version).toBe(1);
  });

  it("is VERIFIED with every check passing", () => {
    expect(v.status).toBe("VERIFIED");
    expect(v.reasons).toEqual([]);
    expect(v.checks.every((c) => c.pass)).toBe(true);
    expect(v.signer).toBe("Fyod7DTnRkNALxUDJAdMpKDxHs2CU32bRqv2GRNnRUWE");
    expect(v.program).toBe(PROGRAMS.pumpswap);
  });

  it("reads the quote vault owned by the pool, its drop matching CoinGecko's 778.471827934 SOL", () => {
    const q = v.quoteVault!;
    expect(q.owner).toBe("HCJQeigNKtXYAhtaTUnBQVdhePZcJ923xT1yijvhFVad");
    expect(q.mint).toBe(WSOL);
    expect(relDiffRaw(BigInt(q.preRaw) - BigInt(q.postRaw), decimalToRaw("778.471827934", 9))).toBeLessThan(0.005);
  });
});

describe("getTransaction requests", () => {
  it("ask for version-1 transactions", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of ["agent/lib/solana-rpc.ts", "agent/sources/rpc.ts", "src/lib/verify-run.ts"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toContain("maxSupportedTransactionVersion: 1");
      expect(src, f).not.toContain("maxSupportedTransactionVersion: 0");
    }
  });
});
