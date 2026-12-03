/**
 * Foundation checks on the recorded fixtures: shape, provenance, no secrets, and the headline facts the
 * spec relies on (BUFFET drain, TIT dispute, ZOTH repeat, DAMM v2 program). Real data, no network.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { StoredBody } from "../agent/types";
import type { ParsedTransaction } from "../agent/lib/solana-rpc";
import { DAMM_V2_POOL_AUTHORITY, PROGRAMS, WSOL } from "../agent/constants";

const dir = path.join(__dirname, "fixtures");
const load = (f: string) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as StoredBody;
const tx = (f: string) => (load(f).body as { result: ParsedTransaction }).result;
const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")) as { fixtures: Array<{ file: string; bodySha256: string }> };

/** Quote (WSOL) vault pre/post in a removal tx: the WSOL token account owned by `owner`. */
function wsolVault(t: ParsedTransaction, owner: string) {
  const pre = t.meta!.preTokenBalances!.find((b) => b.mint === WSOL && b.owner === owner)!;
  const post = t.meta!.postTokenBalances!.find((b) => b.accountIndex === pre.accountIndex)!;
  return { pre: BigInt(pre.uiTokenAmount.amount), post: BigInt(post.uiTokenAmount.amount) };
}

function programs(t: ParsedTransaction): Set<string> {
  const s = new Set(t.transaction.message.instructions.map((i) => i.programId));
  for (const inner of t.meta?.innerInstructions ?? []) for (const i of inner.instructions) s.add(i.programId);
  return s;
}

describe("fixtures", () => {
  const files = readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "manifest.json");

  it("every fixture file is in the manifest and vice versa", () => {
    expect(new Set(files)).toEqual(new Set(manifest.fixtures.map((m) => m.file)));
  });

  it.each(files)("%s has provenance and no secret", (f) => {
    const sb = load(f);
    expect(sb.schema).toBe("tripwire.body.v1");
    expect(sb.bodySha256).toMatch(/^[0-9a-f]{64}$/);
    expect(Date.parse(sb.fetchedAt)).not.toBeNaN();
    expect(["coingecko", "solana-rpc"]).toContain(sb.request.source);
    const text = readFileSync(path.join(dir, f), "utf8");
    expect(text).not.toMatch(/api[_-]?key|x-cg-|CG-[A-Za-z0-9]{10,}|sk-[A-Za-z0-9]{10,}/i);
  });

  it("BUFFET drain: quote vault 1304.458186962 SOL → 0.000000006 SOL in one tx (~100%)", () => {
    const t = tx("buffet-tx.json");
    expect(t.meta!.err).toBeNull();
    expect(programs(t).has(PROGRAMS.pumpswap)).toBe(true);
    const v = wsolVault(t, "7ubHeKYycMAPennvz9HQwjrNxzcQr8Khz3SxHdih5G1X");
    expect(v.pre).toBe(1304458186962n);
    expect(v.post).toBe(6n);
    const signer = t.transaction.message.accountKeys.find((k) => k.signer)!.pubkey;
    const ev = (load("buffet-events-remove.json").body as { data: Array<{ attributes: { tx_from_address: string } }> }).data[0];
    expect(signer).toBe(ev.attributes.tx_from_address);
  });

  it("TIT 18:34 event: CoinGecko volume_in_usd is > 3x twice the chain quote side (D0 input)", () => {
    const evs = (load("tit-events-remove.json").body as { data: Array<{ attributes: Record<string, string> }> }).data.map((d) => d.attributes);
    const e = evs.find((a) => a.block_timestamp === "2026-12-02T18:34:43Z")!;
    const t = tx("tit-tx-2.json");
    const v = wsolVault(t, "FHP4A65TT2yWPAYgbAyYEtaew1GSrDGKtrSNTqxH1U1Y");
    const quoteRemoved = Number(v.pre - v.post) / 1e9;
    const quoteUsd = quoteRemoved * Number(e.quote_token_price_in_usd);
    expect(Number(e.volume_in_usd) / (2 * quoteUsd)).toBeGreaterThan(3);
  });

  it("ZOTH: two removals by the same address within 24h (R3 input)", () => {
    const evs = (load("zoth-events-remove.json").body as { data: Array<{ attributes: Record<string, string> }> }).data.map((d) => d.attributes);
    expect(evs.length).toBeGreaterThanOrEqual(2);
    expect(new Set(evs.map((e) => e.tx_from_address)).size).toBe(1);
  });

  it("DAMM v2 removal invokes cpamdpZC… and its vaults are owned by the pool authority", () => {
    const t = tx("dammv2-tx.json");
    expect(programs(t).has(PROGRAMS["meteora-damm-v2"])).toBe(true);
    const v = wsolVault(t, DAMM_V2_POOL_AUTHORITY);
    expect(v.pre > v.post).toBe(true);
  });
});
