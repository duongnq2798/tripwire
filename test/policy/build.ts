/**
 * Builds decide() inputs from the RECORDED fixtures (test/fixtures, real responses). Values come from the
 * stored bodies; evidence rows point into them with JSON pointers. This mirrors what verify/evidence do,
 * minimally, so the policy tests do not depend on those modules.
 *
 * Anything that did not happen on chain (a signer mismatch, a large refill, a sell, a second drain) is built
 * by the test itself with `synthetic(...)`, which marks it in the event id / tx signature.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type {
  AddEvent,
  Dex,
  EvidenceRow,
  LiquidityEvent,
  LiquidityEventRaw,
  Observations,
  RemovalEvent,
  RemovalObservation,
  RemoverActivity,
  StoredBody,
  VaultDelta,
  VerifiedRemoval,
} from "../../agent/types";
import type { ParsedTransaction, TokenBalance } from "../../agent/lib/solana-rpc";
import { DAMM_V2_POOL_AUTHORITY, PROGRAMS, QUOTE_MINTS } from "../../agent/constants";

const dir = path.join(__dirname, "..", "fixtures");
export const load = (f: string): StoredBody => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as StoredBody;

export const POOLS = {
  buffet: "7ubHeKYycMAPennvz9HQwjrNxzcQr8Khz3SxHdih5G1X",
  zoth: "4aTpQ9jmsMSD26gaenDTy43F4CDZVJExEHi9bAWgyfjV",
  tit: "FHP4A65TT2yWPAYgbAyYEtaew1GSrDGKtrSNTqxH1U1Y",
  dammv2: "5xN6mym4FMskUc9direQwiUjf5jULWxbHtRwwDq83evU",
  canonical: "FnzKY6x7entQ1eR3D225dQyT7ybfka4PskBMQhb8L3CC",
} as const;

/** Liquidity events from a recorded liquidity_events body. */
export function eventsFrom(file: string, pool: string): LiquidityEvent[] {
  const sb = load(file);
  const body = sb.body as { data: Array<{ id: string; attributes: LiquidityEventRaw }> };
  return body.data.map((d, i) => {
    const a = d.attributes;
    const num = (s: string | null) => (s == null ? null : Number(s));
    return {
      id: d.id,
      pool,
      kind: a.kind,
      raw: a,
      provenance: { request: sb.request, fetchedAt: sb.fetchedAt, bodySha256: sb.bodySha256 },
      jsonPointer: `/data/${i}/attributes`,
      bodyRef: sb.ref,
      txSig: a.tx_hash,
      from: a.tx_from_address,
      blockNumber: a.block_number,
      blockTimestamp: a.block_timestamp,
      baseAmount: Number(a.base_token_amount),
      quoteAmount: Number(a.quote_token_amount),
      basePriceUsd: num(a.base_token_price_in_usd),
      quotePriceUsd: num(a.quote_token_price_in_usd),
      volumeUsd: num(a.volume_in_usd),
    };
  });
}

export function removalEvent(file: string, pool: string, txPrefix: string): RemovalEvent {
  const e = eventsFrom(file, pool).find((x) => x.txSig.startsWith(txPrefix));
  if (!e || e.kind !== "remove") throw new Error(`no removal ${txPrefix} in ${file}`);
  return e as RemovalEvent;
}

export function addEvent(file: string, pool: string, txPrefix: string): AddEvent {
  const e = eventsFrom(file, pool).find((x) => x.txSig.startsWith(txPrefix));
  if (!e || e.kind !== "add") throw new Error(`no add ${txPrefix} in ${file}`);
  return e as AddEvent;
}

interface Vault {
  delta: VaultDelta;
  preIdx: number;
  postIdx: number | null;
}

function vault(t: ParsedTransaction, mint: string, owner: string, eventAmount: number): Vault | null {
  const pres = t.meta?.preTokenBalances ?? [];
  const posts = t.meta?.postTokenBalances ?? [];
  const preIdx = pres.findIndex((b) => b.mint === mint && b.owner === owner);
  if (preIdx < 0) return null;
  const pre: TokenBalance = pres[preIdx];
  const postIdx = posts.findIndex((b) => b.accountIndex === pre.accountIndex);
  const preRaw = BigInt(pre.uiTokenAmount.amount);
  const postRaw = postIdx >= 0 ? BigInt(posts[postIdx].uiTokenAmount.amount) : 0n; // missing post = 0
  const dec = pre.uiTokenAmount.decimals;
  const ui = (x: bigint) => Number(x) / 10 ** dec;
  const removed = ui(preRaw - postRaw);
  return {
    preIdx,
    postIdx: postIdx >= 0 ? postIdx : null,
    delta: {
      account: t.transaction.message.accountKeys[pre.accountIndex].pubkey,
      owner,
      mint,
      decimals: dec,
      accountIndex: pre.accountIndex,
      preRaw: preRaw.toString(),
      postRaw: postRaw.toString(),
      removedRaw: (preRaw - postRaw).toString(),
      pre: ui(preRaw),
      post: ui(postRaw),
      removed,
      eventAmount,
      relDiff: eventAmount === 0 ? 0 : Math.abs(removed - eventAmount) / eventAmount,
    },
  };
}

function programsOf(t: ParsedTransaction): Set<string> {
  const s = new Set(t.transaction.message.instructions.map((i) => i.programId));
  for (const inner of t.meta?.innerInstructions ?? []) for (const i of inner.instructions) s.add(i.programId);
  return s;
}

/** A VERIFIED RemovalObservation from a recorded event + its recorded getTransaction. */
export function verifiedRemoval(opts: {
  eventsFile: string;
  txFile: string;
  pool: string;
  dex: Dex;
  txPrefix: string;
  backfilled?: boolean;
  removerActivity?: RemoverActivity | null;
}): RemovalObservation {
  const ev = removalEvent(opts.eventsFile, opts.pool, opts.txPrefix);
  const txSb = load(opts.txFile);
  const t = (txSb.body as { result: ParsedTransaction }).result;
  const owner = opts.dex === "pumpswap" ? opts.pool : DAMM_V2_POOL_AUTHORITY;
  const q = vault(t, ev.raw.quote_token_address, owner, ev.quoteAmount);
  const b = vault(t, ev.raw.base_token_address, owner, ev.baseAmount);
  if (!q || !b) throw new Error(`vaults not found in ${opts.txFile}`);
  const signerIdx = t.transaction.message.accountKeys.findIndex((k) => k.signer);
  const signer = t.transaction.message.accountKeys[signerIdx].pubkey;
  const program = PROGRAMS[opts.dex];
  const progOk = programsOf(t).has(program);
  const quoteSymbol = ev.raw.quote_token_address === QUOTE_MINTS.SOL ? "SOL" : "USDC";
  const quoteRemoved = q.delta.removed;
  const quotePriceUsd = ev.quotePriceUsd;
  const quoteRemovedUsd = quotePriceUsd == null ? null : quoteRemoved * quotePriceUsd;
  const sharePct = 100 * (1 - Number(BigInt(q.delta.postRaw)) / Number(BigInt(q.delta.preRaw)));
  const baseSharePct = 100 * (1 - Number(BigInt(b.delta.postRaw)) / Number(BigInt(b.delta.preRaw)));
  const disputeRatio = ev.volumeUsd != null && quoteRemovedUsd ? ev.volumeUsd / (2 * quoteRemovedUsd) : null;
  const blockTimeDeltaSec = t.blockTime == null ? null : t.blockTime - Date.parse(ev.blockTimestamp) / 1000;

  const verification: VerifiedRemoval = {
    eventId: ev.id,
    txSig: ev.txSig,
    pool: opts.pool,
    dex: opts.dex,
    status: "VERIFIED",
    reasons: [],
    checks: [
      { id: "tx-found", pass: true, expected: ev.txSig, actual: t.transaction.signatures[0] },
      { id: "meta-err-null", pass: t.meta?.err == null, expected: "null", actual: JSON.stringify(t.meta?.err ?? null) },
      { id: "signer-matches-tx-from", pass: signer === ev.from, expected: ev.from, actual: signer },
      { id: "program-invoked", pass: progOk, expected: program, actual: progOk ? program : null },
      { id: "base-vault-delta", pass: b.delta.relDiff <= 0.005, expected: String(ev.baseAmount), actual: String(b.delta.removed) },
      { id: "quote-vault-delta", pass: q.delta.relDiff <= 0.005, expected: String(ev.quoteAmount), actual: String(q.delta.removed) },
      { id: "block-time", pass: blockTimeDeltaSec != null && Math.abs(blockTimeDeltaSec) <= 120, expected: ev.blockTimestamp, actual: String(t.blockTime) },
    ],
    signer,
    program,
    slot: t.slot,
    blockTime: t.blockTime,
    blockTimeDeltaSec,
    baseVault: b.delta,
    quoteVault: q.delta,
    quoteSymbol,
    quoteRemoved,
    quotePriceUsd,
    quoteRemovedUsd,
    sharePct,
    baseSharePct,
    lp: null,
    cgVolumeUsd: ev.volumeUsd,
    disputeRatio,
    txProvenance: { request: txSb.request, fetchedAt: txSb.fetchedAt, bodySha256: txSb.bodySha256 },
    txBodyRef: txSb.ref,
    rpcError: null,
    verifiedAt: "2026-12-03T03:30:00Z",
  };
  if (verification.checks.some((c) => c.pass !== true)) throw new Error(`fixture ${opts.txFile} does not verify`);

  // Evidence pack: observed rows point into the stored bodies; computed rows say how.
  const evSb = load(opts.eventsFile);
  const rows: EvidenceRow[] = [];
  const obsRow = (key: string, label: string, value: EvidenceRow["value"], unit: EvidenceRow["unit"], sb: StoredBody, ptr: string): string => {
    const id = `e${rows.length + 1}`;
    rows.push({ id, key, label, value, unit, kind: "observed", source: sb.request.source, request: sb.request, jsonPointer: ptr, fetchedAt: sb.fetchedAt, bodySha256: sb.bodySha256, bodyRef: sb.ref });
    return id;
  };
  const compRow = (key: string, label: string, value: EvidenceRow["value"], unit: EvidenceRow["unit"], derivedFrom: string[], formula: string): string => {
    const id = `e${rows.length + 1}`;
    rows.push({ id, key, label, value, unit, kind: "computed", source: "tripwire", request: null, jsonPointer: null, fetchedAt: null, bodySha256: null, bodyRef: null, derivedFrom, formula });
    return id;
  };
  const ep = ev.jsonPointer;
  obsRow("event.volumeUsd", "CoinGecko volume_in_usd", ev.volumeUsd, "USD", evSb, `${ep}/volume_in_usd`);
  obsRow("event.quoteAmount", "Event quote amount", ev.quoteAmount, quoteSymbol, evSb, `${ep}/quote_token_amount`);
  const eQp = obsRow("event.quotePriceUsd", "Event quote price (USD)", quotePriceUsd, "USD", evSb, `${ep}/quote_token_price_in_usd`);
  obsRow("event.txFrom", "Event tx_from_address", ev.from, "address", evSb, `${ep}/tx_from_address`);
  obsRow("event.blockTimestamp", "Event block_timestamp", ev.blockTimestamp, "iso", evSb, `${ep}/block_timestamp`);
  obsRow("tx.signer", "Transaction signer", signer, "address", txSb, `/result/transaction/message/accountKeys/${signerIdx}/pubkey`);
  obsRow("tx.slot", "Slot", t.slot, "slot", txSb, "/result/slot");
  obsRow("tx.blockTime", "Block time", t.blockTime, "unix-s", txSb, "/result/blockTime");
  const qPre = obsRow("quoteVault.pre", "Quote vault before", q.delta.pre, quoteSymbol, txSb, `/result/meta/preTokenBalances/${q.preIdx}/uiTokenAmount/uiAmountString`);
  const qPost = obsRow("quoteVault.post", "Quote vault after", q.delta.post, quoteSymbol, txSb, q.postIdx == null ? "/result/meta/postTokenBalances" : `/result/meta/postTokenBalances/${q.postIdx}/uiTokenAmount/uiAmountString`);
  const qRem = compRow("quoteRemoved", "Quote side removed", quoteRemoved, quoteSymbol, [qPre, qPost], "quoteVault.pre - quoteVault.post");
  compRow("quoteRemovedUsd", "Quote side removed (USD)", quoteRemovedUsd, "USD", [qRem, eQp], "quoteRemoved * event.quotePriceUsd");
  compRow("sharePct", "Share of pre-event quote vault removed", sharePct, "pct", [qPre, qPost], "100 * (1 - quoteVault.post / quoteVault.pre)");

  return {
    event: ev,
    verification,
    removerActivity: opts.removerActivity === undefined ? null : opts.removerActivity,
    backfilled: opts.backfilled ?? false,
    evidence: { schema: "tripwire.evidence.v1", id: ev.txSig, createdAt: "2026-12-03T03:30:00Z", rows, bodies: [evSb.ref, txSb.ref] },
  };
}

/* ---- the real fixture removals ---- */

export const buffet = (o: Partial<Parameters<typeof verifiedRemoval>[0]> = {}) =>
  verifiedRemoval({ eventsFile: "buffet-events-remove.json", txFile: "buffet-tx.json", pool: POOLS.buffet, dex: "pumpswap", txPrefix: "2mnybb1M", ...o });
export const zoth1 = (o: Partial<Parameters<typeof verifiedRemoval>[0]> = {}) =>
  verifiedRemoval({ eventsFile: "zoth-events-remove.json", txFile: "zoth-tx-1.json", pool: POOLS.zoth, dex: "pumpswap", txPrefix: "3tFSu3WV", ...o });
export const zoth2 = (o: Partial<Parameters<typeof verifiedRemoval>[0]> = {}) =>
  verifiedRemoval({ eventsFile: "zoth-events-remove.json", txFile: "zoth-tx-2.json", pool: POOLS.zoth, dex: "pumpswap", txPrefix: "gXZD1Rqj", ...o });
export const tit1 = (o: Partial<Parameters<typeof verifiedRemoval>[0]> = {}) =>
  verifiedRemoval({ eventsFile: "tit-events-remove.json", txFile: "tit-tx-1.json", pool: POOLS.tit, dex: "pumpswap", txPrefix: "UhK5ATUM", ...o });
export const tit2 = (o: Partial<Parameters<typeof verifiedRemoval>[0]> = {}) =>
  verifiedRemoval({ eventsFile: "tit-events-remove.json", txFile: "tit-tx-2.json", pool: POOLS.tit, dex: "pumpswap", txPrefix: "4NM4QXgR", ...o });
export const grok = (o: Partial<Parameters<typeof verifiedRemoval>[0]> = {}) =>
  verifiedRemoval({ eventsFile: "dammv2-events-remove.json", txFile: "dammv2-tx.json", pool: POOLS.dammv2, dex: "meteora-damm-v2", txPrefix: "2D5ddaVe", ...o });
export const ansem = (o: Partial<Parameters<typeof verifiedRemoval>[0]> = {}) =>
  verifiedRemoval({ eventsFile: "canonical-events-remove.json", txFile: "canonical-tx.json", pool: POOLS.canonical, dex: "pumpswap", txPrefix: "2QozZKTj", ...o });
export const zothAdd = () => addEvent("zoth-events-add.json", POOLS.zoth, "21iPikzZ");

/* ---- synthetic variants (clearly labelled) ---- */

const SYN = "SYNTHETIC";

/** Copy of a real observation moved to another signature/time. Marked synthetic in the sig and event id. */
export function syntheticShift(ro: RemovalObservation, tag: string, blockTimestamp: string): RemovalObservation {
  const c = JSON.parse(JSON.stringify(ro)) as RemovalObservation;
  const sig = `${SYN}${tag}${c.event.txSig.slice(0, 20)}`;
  c.event.id = `${SYN}_${tag}_${c.event.id}`;
  c.event.txSig = sig;
  c.event.raw.tx_hash = sig;
  c.event.blockTimestamp = blockTimestamp;
  c.event.raw.block_timestamp = blockTimestamp;
  c.verification.txSig = sig;
  c.verification.eventId = c.event.id;
  if (c.evidence) c.evidence.id = sig;
  return c;
}

/** Synthetic: the same observation with the verifier reporting a signer mismatch (UNVERIFIED). */
export function syntheticUnverified(ro: RemovalObservation): RemovalObservation {
  const c = JSON.parse(JSON.stringify(ro)) as RemovalObservation;
  c.verification.status = "UNVERIFIED";
  c.verification.reasons = ["SYNTHETIC: signer does not match tx_from_address"];
  const chk = c.verification.checks.find((x) => x.id === "signer-matches-tx-from")!;
  chk.pass = false;
  chk.actual = "SYNTHETICsigner1111111111111111111111111";
  c.evidence = null;
  return c;
}

/** Synthetic add event on a pool: shape of the real ZOTH add, amount and time replaced. */
export function syntheticAdd(pool: string, from: string, quoteAmount: number, blockTimestamp: string, tag: string): AddEvent {
  const real = zothAdd();
  const c = JSON.parse(JSON.stringify(real)) as AddEvent;
  const sig = `${SYN}add${tag}`;
  c.id = `${SYN}_add_${tag}`;
  c.pool = pool;
  c.txSig = sig;
  c.raw.tx_hash = sig;
  c.from = from;
  c.raw.tx_from_address = from;
  c.blockTimestamp = blockTimestamp;
  c.raw.block_timestamp = blockTimestamp;
  c.quoteAmount = quoteAmount;
  c.raw.quote_token_amount = String(quoteAmount);
  c.bodyRef = `synthetic/${tag}`;
  return c;
}

/** Synthetic remover activity. */
export function syntheticActivity(status: RemoverActivity["status"], sellAt?: string): RemoverActivity {
  return {
    status,
    source: status === "n/a" ? null : "rpc-signatures",
    windowMin: 60,
    reason: status === "n/a" ? "window too short: oldest trade is after the event" : null,
    sells: sellAt ? [{ txSig: `${SYN}sell`, at: sellAt, baseSold: 1000, quoteReceived: 1, volumeUsd: 72 }] : [],
    firstSellAt: sellAt ?? null,
    provenance: [],
  };
}

export function observations(now: string, removals: RemovalObservation[], adds: AddEvent[] = [], slot?: string): Observations {
  return {
    slot: slot ?? now.slice(0, 16),
    now,
    pools: [],
    removals,
    adds,
  };
}
