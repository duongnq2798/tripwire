/**
 * Builds evidence packs from the RECORDED fixtures (real API/RPC responses) for the render tests.
 * The VerifiedRemoval here is derived from the fixture tx by a minimal vault finder (match by mint + owner),
 * kept local so these tests do not depend on the verifier module. All values come from the fixture bodies.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildRemovalPack, type RemovalEvidenceInput } from "../../agent/evidence";
import { DAMM_V2_POOL_AUTHORITY, PROGRAMS, WSOL } from "../../agent/constants";
import type { ParsedTransaction } from "../../agent/lib/solana-rpc";
import type { Dex, EvidencePack, LiquidityEventRaw, RemovalEvent, RemoverActivity, StoredBody, VaultDelta, VerifiedRemoval } from "../../agent/types";

const dir = path.join(__dirname, "..", "fixtures");
export const loadFixture = (f: string) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as StoredBody;

export function eventFrom(body: StoredBody, i: number, pool: string): RemovalEvent {
  const d = (body.body as { data: Array<{ id: string; attributes: LiquidityEventRaw }> }).data[i];
  const a = d.attributes;
  const n = (x: string | null) => (x === null ? null : Number(x));
  return {
    id: d.id,
    pool,
    kind: "remove",
    raw: a,
    provenance: { request: body.request, fetchedAt: body.fetchedAt, bodySha256: body.bodySha256 },
    jsonPointer: `/data/${i}/attributes`,
    bodyRef: body.ref,
    txSig: a.tx_hash,
    from: a.tx_from_address,
    blockNumber: a.block_number,
    blockTimestamp: a.block_timestamp,
    baseAmount: Number(a.base_token_amount),
    quoteAmount: Number(a.quote_token_amount),
    basePriceUsd: n(a.base_token_price_in_usd),
    quotePriceUsd: n(a.quote_token_price_in_usd),
    volumeUsd: n(a.volume_in_usd),
  };
}

function vault(tx: ParsedTransaction, mint: string, owner: string, eventAmount: number): VaultDelta | null {
  const pre = tx.meta!.preTokenBalances!.find((b) => b.mint === mint && b.owner === owner);
  if (!pre) return null;
  const post = tx.meta!.postTokenBalances!.find((b) => b.accountIndex === pre.accountIndex);
  const preRaw = BigInt(pre.uiTokenAmount.amount);
  const postRaw = BigInt(post?.uiTokenAmount.amount ?? "0");
  const dec = pre.uiTokenAmount.decimals;
  const removed = Number(preRaw - postRaw) / 10 ** dec;
  return {
    account: tx.transaction.message.accountKeys[pre.accountIndex].pubkey,
    owner,
    mint,
    decimals: dec,
    accountIndex: pre.accountIndex,
    preRaw: preRaw.toString(),
    postRaw: postRaw.toString(),
    removedRaw: (preRaw - postRaw).toString(),
    pre: Number(preRaw) / 10 ** dec,
    post: Number(postRaw) / 10 ** dec,
    removed,
    eventAmount,
    relDiff: Math.abs(removed - eventAmount) / eventAmount,
  };
}

export function verifiedFrom(ev: RemovalEvent, txBody: StoredBody, dex: Dex): VerifiedRemoval {
  const tx = (txBody.body as { result: ParsedTransaction }).result;
  const owner = dex === "pumpswap" ? ev.pool : DAMM_V2_POOL_AUTHORITY;
  const q = vault(tx, WSOL, owner, ev.quoteAmount);
  const b = vault(tx, ev.raw.base_token_address, owner, ev.baseAmount);
  const signer = tx.transaction.message.accountKeys.find((k) => k.signer)!.pubkey;
  const quoteRemovedUsd = q && ev.quotePriceUsd ? q.removed * ev.quotePriceUsd : null;
  const lpMintPre = tx.meta!.preTokenBalances!.find((x) => x.owner === signer && x.mint !== WSOL && x.mint !== ev.raw.base_token_address);
  return {
    eventId: ev.id,
    txSig: ev.txSig,
    pool: ev.pool,
    dex,
    status: "VERIFIED",
    reasons: [],
    checks: [],
    signer,
    program: PROGRAMS[dex],
    slot: tx.slot,
    blockTime: tx.blockTime,
    blockTimeDeltaSec: tx.blockTime! - Date.parse(ev.blockTimestamp) / 1000,
    baseVault: b,
    quoteVault: q,
    quoteSymbol: "SOL",
    quoteRemoved: q?.removed ?? null,
    quotePriceUsd: ev.quotePriceUsd,
    quoteRemovedUsd,
    sharePct: q ? 100 * (1 - Number(q.postRaw) / Number(q.preRaw)) : null,
    baseSharePct: b ? 100 * (1 - Number(b.postRaw) / Number(b.preRaw)) : null,
    lp:
      dex === "pumpswap" && lpMintPre
        ? { kind: "lp-mint", mint: lpMintPre.mint, burnedRaw: null, burned: null, removerLpPre: null, removerLpPost: null, supplyNow: null, burnedSharePct: null }
        : { kind: "position-nft", mint: null, burnedRaw: null, burned: null, removerLpPre: null, removerLpPost: null, supplyNow: null, burnedSharePct: null },
    cgVolumeUsd: ev.volumeUsd,
    disputeRatio: quoteRemovedUsd && ev.volumeUsd ? ev.volumeUsd / (2 * quoteRemovedUsd) : null,
    txProvenance: { request: txBody.request, fetchedAt: txBody.fetchedAt, bodySha256: txBody.bodySha256 },
    txBodyRef: txBody.ref,
    rpcError: null,
    verifiedAt: txBody.fetchedAt,
  };
}

const CREATED_AT = "2026-12-03T03:30:00Z";

/** SYNTHETIC remover activity (no recorded R4 result exists): status n/a with a reason. Labelled as such. */
export const SYNTHETIC_NA_ACTIVITY: RemoverActivity = {
  status: "n/a",
  source: null,
  windowMin: 60,
  reason: "synthetic: window too short",
  sells: [],
  firstSellAt: null,
  provenance: [],
};

export function buffetPack(extra: Partial<RemovalEvidenceInput> = {}): EvidencePack {
  const eventBody = loadFixture("buffet-events-remove.json");
  const pool = "7ubHeKYycMAPennvz9HQwjrNxzcQr8Khz3SxHdih5G1X";
  const event = eventFrom(eventBody, 0, pool);
  const txBody = loadFixture("buffet-tx.json");
  return buildRemovalPack({
    createdAt: CREATED_AT,
    event,
    eventBody,
    verification: verifiedFrom(event, txBody, "pumpswap"),
    txBody,
    pool: { address: pool, name: "BUFFET / SOL", dex: "pumpswap", origin: null },
    poolNow: { body: loadFixture("buffet-pool.json") },
    quoteVaultNow: loadFixture("buffet-vault-quote-now.json"),
    baseVaultNow: loadFixture("buffet-vault-base-now.json"),
    ohlcv: loadFixture("buffet-ohlcv-minute5.json"),
    ...extra,
  });
}

/** Index of a pool in pools-multi.json (for the reported-reserve rows of the other fixtures). */
function multiPointer(pool: string): { body: StoredBody; attrsPointer: string } {
  const body = loadFixture("pools-multi.json");
  const i = (body.body as { data: Array<{ attributes: { address: string } }> }).data.findIndex((d) => d.attributes.address === pool);
  return { body, attrsPointer: `/data/${i}/attributes` };
}

export function packFor(eventsFile: string, eventIndex: number, txFile: string, pool: string, dex: Dex): EvidencePack {
  const eventBody = loadFixture(eventsFile);
  const event = eventFrom(eventBody, eventIndex, pool);
  const txBody = loadFixture(txFile);
  return buildRemovalPack({
    createdAt: CREATED_AT,
    event,
    eventBody,
    verification: verifiedFrom(event, txBody, dex),
    txBody,
    pool: { address: pool, name: "", dex, origin: null },
    poolNow: multiPointer(pool),
  });
}

export const POOLS = {
  zoth: "4aTpQ9jmsMSD26gaenDTy43F4CDZVJExEHi9bAWgyfjV",
  tit: "FHP4A65TT2yWPAYgbAyYEtaew1GSrDGKtrSNTqxH1U1Y",
  grok: "5xN6mym4FMskUc9direQwiUjf5jULWxbHtRwwDq83evU",
  ansem: "FnzKY6x7entQ1eR3D225dQyT7ybfka4PskBMQhb8L3CC",
} as const;

/** Every removal fixture pair as a pack. */
export function allFixturePacks(): Record<string, EvidencePack> {
  return {
    buffet: buffetPack(),
    zoth1: packFor("zoth-events-remove.json", 1, "zoth-tx-1.json", POOLS.zoth, "pumpswap"),
    zoth2: packFor("zoth-events-remove.json", 0, "zoth-tx-2.json", POOLS.zoth, "pumpswap"),
    tit1: packFor("tit-events-remove.json", 1, "tit-tx-1.json", POOLS.tit, "pumpswap"),
    tit2: packFor("tit-events-remove.json", 0, "tit-tx-2.json", POOLS.tit, "pumpswap"),
    dammv2: packFor("dammv2-events-remove.json", 0, "dammv2-tx.json", POOLS.grok, "meteora-damm-v2"),
    canonical: packFor("canonical-events-remove.json", 0, "canonical-tx.json", POOLS.ansem, "pumpswap"),
  };
}
