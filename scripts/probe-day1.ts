/**
 * Day-1 probes (spec section 12). Read-only. Writes raw responses to $DATA_DIR/probes/ (gitignored)
 * and prints a summary. Never prints a key.
 *
 *   pnpm exec tsx scripts/probe-day1.ts [universe|removals|endpoints]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PublicKey } from "@solana/web3.js";
import { loadLocalEnv, readConfig } from "../agent/config";
import { CoinGeckoClient, addrFromId, num, type LiquidityEventAttrs } from "../agent/lib/coingecko";
import { SolanaRpcClient, type ParsedTransaction } from "../agent/lib/solana-rpc";
import { PROGRAMS, QUOTE_MINTS } from "../agent/constants";

loadLocalEnv();
const cfg = readConfig();
const outDir = path.join(cfg.dataDir, "probes");
mkdirSync(outDir, { recursive: true });
const save = (name: string, v: unknown) => writeFileSync(path.join(outDir, name), typeof v === "string" ? v : JSON.stringify(v, null, 2));

const cg = new CoinGeckoClient({ perSecond: 3 });
const rpc = new SolanaRpcClient({ perSecond: 3 });

interface UPool {
  address: string;
  name: string;
  dex: string;
  base: string;
  quote: string;
  reserve: number | null;
  vol24: number | null;
  createdAt: string | null;
}

async function universe(): Promise<UPool[]> {
  const pools: UPool[] = [];
  for (let page = 1; page <= 5; page++) {
    const r = await cg.megafilter({ dexes: "pumpswap,meteora-damm-v2", reserveUsdMin: 25000, h24VolumeUsdMin: 50000, page });
    save(`megafilter-p${page}.json`, r.bodyText);
    for (const p of r.data.data) {
      pools.push({
        address: p.attributes.address,
        name: p.attributes.name,
        dex: p.relationships?.dex?.data?.id ?? "?",
        base: addrFromId(p.relationships?.base_token?.data?.id) ?? "?",
        quote: addrFromId(p.relationships?.quote_token?.data?.id) ?? "?",
        reserve: num(p.attributes.reserve_in_usd),
        vol24: num(p.attributes.volume_usd?.h24),
        createdAt: p.attributes.pool_created_at,
      });
    }
    if (r.data.data.length === 0) break;
  }
  save("universe.json", pools);
  const vols = pools.map((p) => p.vol24 ?? -1);
  const res = pools.map((p) => p.reserve ?? -1);
  const inScope = pools.filter((p) => p.quote === QUOTE_MINTS.SOL || p.quote === QUOTE_MINTS.USDC);
  console.log(`megafilter: ${pools.length} pools, min h24 vol ${Math.min(...vols)}, min reserve ${Math.min(...res)}`);
  console.log(`  below vol 50k: ${pools.filter((p) => (p.vol24 ?? 0) < 50000).length}; below reserve 25k: ${pools.filter((p) => (p.reserve ?? 0) < 25000).length}`);
  console.log(`  dex counts: ${JSON.stringify(countBy(pools, (p) => p.dex))}; in scope (SOL/USDC quote): ${inScope.length}`);
  // Control: a very high volume floor should shrink page 1 if the param is honoured.
  const hi = await cg.megafilter({ dexes: "pumpswap,meteora-damm-v2", reserveUsdMin: 25000, h24VolumeUsdMin: 5_000_000, page: 1 });
  save("megafilter-hi-vol.json", hi.bodyText);
  const hiVols = hi.data.data.map((p) => num(p.attributes.volume_usd?.h24) ?? -1);
  console.log(`  control h24_volume_usd_min=5e6: ${hiVols.length} pools, min vol ${Math.min(...hiVols)}`);
  return pools;
}

function countBy<T>(xs: T[], f: (x: T) => string) {
  const m: Record<string, number> = {};
  for (const x of xs) m[f(x)] = (m[f(x)] ?? 0) + 1;
  return m;
}

interface Rem extends LiquidityEventAttrs {
  pool: string;
  dex: string;
  poolName: string;
  eventId: string;
}

async function removals(pools: UPool[]) {
  const inScope = pools.filter((p) => p.quote === QUOTE_MINTS.SOL || p.quote === QUOTE_MINTS.USDC);
  const all: Rem[] = [];
  for (const p of inScope) {
    try {
      const r = await cg.liquidityEvents(p.address, { kind: "remove", volumeInUsdGreaterThan: 2000 });
      for (const e of r.data.data) all.push({ ...e.attributes, pool: p.address, dex: p.dex, poolName: p.name, eventId: e.id });
    } catch (e) {
      console.log(`events failed ${p.address}: ${(e as Error).message}`);
    }
  }
  all.sort((a, b) => b.block_timestamp.localeCompare(a.block_timestamp));
  save("removals.json", all);
  console.log(`removals (first page per pool, >$2k): ${all.length}`);
  return all;
}

/* ---- tx analysis ---- */

export function analyzeTx(tx: ParsedTransaction, ev: { base: string; quote: string; from: string }) {
  const keys = tx.transaction.message.accountKeys;
  const signers = keys.filter((k) => k.signer).map((k) => k.pubkey);
  const programs = new Set<string>();
  for (const ix of tx.transaction.message.instructions) programs.add(ix.programId);
  for (const inner of tx.meta?.innerInstructions ?? []) for (const ix of inner.instructions) programs.add(ix.programId);
  const pre = tx.meta?.preTokenBalances ?? [];
  const post = tx.meta?.postTokenBalances ?? [];
  const byIdx = new Map<number, { mint: string; owner?: string; pre: bigint; post: bigint; dec: number }>();
  for (const b of pre) byIdx.set(b.accountIndex, { mint: b.mint, owner: b.owner, pre: BigInt(b.uiTokenAmount.amount), post: 0n, dec: b.uiTokenAmount.decimals });
  for (const b of post) {
    const cur = byIdx.get(b.accountIndex);
    if (cur) cur.post = BigInt(b.uiTokenAmount.amount);
    else byIdx.set(b.accountIndex, { mint: b.mint, owner: b.owner, pre: 0n, post: BigInt(b.uiTokenAmount.amount), dec: b.uiTokenAmount.decimals });
  }
  const deltas = [...byIdx.entries()].map(([idx, v]) => ({ idx, account: keys[idx]?.pubkey, ...v, delta: v.post - v.pre }));
  const vault = (mint: string) =>
    deltas.filter((d) => d.mint === mint && d.owner !== ev.from && d.delta < 0n).sort((a, b) => (a.delta < b.delta ? -1 : 1))[0];
  const lp = deltas.filter((d) => d.mint !== ev.base && d.mint !== ev.quote && d.owner === ev.from && d.delta < 0n);
  return {
    err: tx.meta?.err ?? null,
    signers,
    programs: [...programs],
    baseVault: vault(ev.base),
    quoteVault: vault(ev.quote),
    lp,
    slot: tx.slot,
    blockTime: tx.blockTime,
  };
}

const ui = (raw: bigint, dec: number) => Number(raw) / 10 ** dec;

/** PumpSwap Pool account: disc(8) bump(1) index(u16) creator(32) base_mint(32) quote_mint(32) lp_mint(32) ... */
async function pumpswapPoolInfo(pool: string) {
  const r = await rpc.call<{ value: { data: [string, string]; owner: string } | null }>("getAccountInfo", [pool, { encoding: "base64" }]);
  if (!r.data.value) return null;
  const buf = Buffer.from(r.data.value.data[0], "base64");
  const index = buf.readUInt16LE(9);
  const creator = new PublicKey(buf.subarray(11, 43));
  const baseMint = new PublicKey(buf.subarray(43, 75)).toBase58();
  const quoteMint = new PublicKey(buf.subarray(75, 107)).toBase58();
  const lpMint = new PublicKey(buf.subarray(107, 139)).toBase58();
  return {
    owner: r.data.value.owner,
    index,
    creator: creator.toBase58(),
    creatorIsPda: !PublicKey.isOnCurve(creator.toBytes()),
    baseMint,
    quoteMint,
    lpMint,
  };
}

/** DAMM v2 Pool: locate token_a_mint by search, then read creator at a fixed offset from it (IDL layout). Best effort. */
async function dammPoolInfo(pool: string, base: string, quote: string) {
  const r = await rpc.call<{ value: { data: [string, string]; owner: string } | null }>("getAccountInfo", [pool, { encoding: "base64" }]);
  if (!r.data.value) return null;
  const buf = Buffer.from(r.data.value.data[0], "base64");
  const find = (m: string) => buf.indexOf(Buffer.from(new PublicKey(m).toBytes()));
  const a = find(base);
  const b = find(quote);
  const X = Math.min(...[a, b].filter((x) => x >= 0));
  const read = (off: number) => new PublicKey(buf.subarray(off, off + 32));
  const creator = X >= 0 && buf.length >= X + 512 ? read(X + 480) : null;
  const permLock = X >= 0 ? buf.readBigUInt64LE(X + 384) + (buf.readBigUInt64LE(X + 392) << 64n) : null;
  const liquidity = X >= 0 ? buf.readBigUInt64LE(X + 192) + (buf.readBigUInt64LE(X + 200) << 64n) : null;
  return {
    owner: r.data.value.owner,
    size: buf.length,
    tokenAMintOffset: X,
    creator: creator?.toBase58() ?? null,
    creatorOnCurve: creator ? PublicKey.isOnCurve(creator.toBytes()) : null,
    liquidity: liquidity?.toString() ?? null,
    permanentLockLiquidity: permLock?.toString() ?? null,
  };
}

async function classify(rems: Rem[], n = 30) {
  const rows: unknown[] = [];
  const poolCache = new Map<string, unknown>();
  for (const e of rems.slice(0, n)) {
    let tx: ParsedTransaction | null = null;
    try {
      tx = (await rpc.getTransaction(e.tx_hash)).data;
    } catch (err) {
      rows.push({ tx: e.tx_hash, error: (err as Error).message });
      continue;
    }
    if (!tx) {
      rows.push({ tx: e.tx_hash, error: "tx not found" });
      continue;
    }
    save(`tx-${e.tx_hash.slice(0, 12)}.json`, tx);
    const a = analyzeTx(tx, { base: e.base_token_address, quote: e.quote_token_address, from: e.tx_from_address });
    if (!poolCache.has(e.pool)) {
      try {
        poolCache.set(
          e.pool,
          e.dex === "pumpswap" ? await pumpswapPoolInfo(e.pool) : await dammPoolInfo(e.pool, e.base_token_address, e.quote_token_address),
        );
      } catch (err) {
        poolCache.set(e.pool, { error: (err as Error).message });
      }
    }
    const pi = poolCache.get(e.pool) as Record<string, unknown> | null;
    let lpSupplyNow: string | null = null;
    const lpMint = (pi?.lpMint as string | undefined) ?? a.lp[0]?.mint;
    if (lpMint && e.dex === "pumpswap") {
      try {
        lpSupplyNow = (await rpc.getTokenSupply(lpMint)).data.value.uiAmountString;
      } catch {
        /* ignore */
      }
    }
    const qv = a.quoteVault;
    const bv = a.baseVault;
    rows.push({
      at: e.block_timestamp,
      dex: e.dex,
      pool: e.pool,
      poolName: e.poolName,
      tx: e.tx_hash,
      remover: e.tx_from_address,
      cgVolumeUsd: num(e.volume_in_usd),
      cgQuoteAmount: num(e.quote_token_amount),
      cgBaseAmount: num(e.base_token_amount),
      quotePriceUsd: num(e.quote_token_price_in_usd),
      err: a.err,
      signerIsRemover: a.signers.includes(e.tx_from_address),
      programs: a.programs,
      hasPumpswap: a.programs.includes(PROGRAMS.pumpswap),
      hasDamm: a.programs.includes(PROGRAMS["meteora-damm-v2"]),
      quoteVault: qv ? { account: qv.account, owner: qv.owner, pre: ui(qv.pre, qv.dec), post: ui(qv.post, qv.dec), removed: ui(-qv.delta, qv.dec) } : null,
      baseVault: bv ? { account: bv.account, owner: bv.owner, pre: ui(bv.pre, bv.dec), post: ui(bv.post, bv.dec), removed: ui(-bv.delta, bv.dec) } : null,
      sharePct: qv && qv.pre > 0n ? (100 * Number(-qv.delta)) / Number(qv.pre) : null,
      quoteMatchRel: qv && num(e.quote_token_amount) ? Math.abs(ui(-qv.delta, qv.dec) - num(e.quote_token_amount)!) / num(e.quote_token_amount)! : null,
      lpBurned: a.lp.map((l) => ({ mint: l.mint, burned: ui(-l.delta, l.dec), pre: ui(l.pre, l.dec), post: ui(l.post, l.dec) })),
      lpSupplyNow,
      blockTimeDelta: a.blockTime ? a.blockTime - Date.parse(e.block_timestamp) / 1000 : null,
      pool_info: pi,
      removerIsPoolCreator: pi && "creator" in pi ? pi.creator === e.tx_from_address : null,
      baseMintEndsPump: e.base_token_address.endsWith("pump"),
    });
  }
  if (process.argv[2] !== "canonical") save("classification.json", rows);
  return rows;
}

async function endpoints(pool: string, pools: string[]) {
  const o = await cg.poolOhlcv(pool, { timeframe: "minute", aggregate: 5, limit: 100 });
  save("ohlcv-minute5.json", o.bodyText);
  const list = o.data.data.attributes.ohlcv_list;
  console.log(`ohlcv minute agg5: ${list.length} rows, first ${list[0]?.[0]} last ${list[list.length - 1]?.[0]}, step ${list.length > 1 ? list[0][0] - list[1][0] : "?"}s`);
  const m = await cg.poolsMulti(pools);
  save("pools-multi.json", m.bodyText);
  console.log(`pools/multi: asked ${pools.length}, got ${m.data.data.length}; reserve fields present: ${m.data.data.every((p) => "reserve_in_usd" in p.attributes)}`);
}

async function main() {
  const which = process.argv[2] ?? "all";
  if (which === "canonical") {
    // Removals from pools whose base mint has the pump.fun vanity suffix (candidate canonical migrated pools).
    const { readFileSync } = await import("node:fs");
    const rems = JSON.parse(readFileSync(path.join(outDir, "removals.json"), "utf8")) as Rem[];
    const rows = await classify(rems.filter((r) => r.base_token_address.endsWith("pump")), 30);
    save("classification-canonical.json", rows);
    console.log(`classified ${rows.length}`);
    return;
  }
  const pools = await universe();
  if (which === "universe") return;
  const rems = await removals(pools);
  if (which === "all" || which === "endpoints") {
    const inScope = pools.filter((p) => p.quote === QUOTE_MINTS.SOL || p.quote === QUOTE_MINTS.USDC);
    await endpoints(inScope[0].address, inScope.slice(0, 30).map((p) => p.address));
  }
  if (which === "all" || which === "removals") {
    const recent = rems.filter((r) => Date.now() - Date.parse(r.block_timestamp) < 72 * 3600_000);
    const rows = await classify(recent, 30);
    console.log(`classified ${rows.length}`);
  }
  console.log("calls:", JSON.stringify(cg.counter.byEndpoint), JSON.stringify(rpc.counter.byEndpoint));
}

main().catch((e) => {
  console.error("probe failed:", (e as Error).message);
  process.exit(1);
});
