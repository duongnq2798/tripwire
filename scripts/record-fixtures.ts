/**
 * Records real API/RPC responses into test/fixtures/ as StoredBody files (trimmed body + sha256 of the full
 * body + request without key + fetched_at), and writes test/fixtures/manifest.json.
 *
 *   pnpm exec tsx scripts/record-fixtures.ts
 *
 * Re-running overwrites the fixtures with fresh responses (hashes will change). Never prints a key.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { APP_ROOT, loadLocalEnv } from "../agent/config";
import { CoinGeckoClient } from "../agent/lib/coingecko";
import { SolanaRpcClient, type ParsedTransaction } from "../agent/lib/solana-rpc";
import type { Fetched, StoredBody } from "../agent/types";

loadLocalEnv();
const dir = path.join(APP_ROOT, "test", "fixtures");
mkdirSync(dir, { recursive: true });

const cg = new CoinGeckoClient({ perSecond: 2 });
const rpc = new SolanaRpcClient({ perSecond: 2 });

interface ManifestEntry {
  file: string;
  group: string;
  what: string;
  request: string;
  fetchedAt: string;
  bodySha256: string;
  bodyBytes: number;
  trimmed: boolean;
}
const manifest: ManifestEntry[] = [];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Trim = (body: any) => string | null; // mutates body, returns trim note or null

function store<T>(file: string, group: string, what: string, f: Fetched<T>, trim?: Trim): T {
  const body = JSON.parse(f.bodyText);
  const note = trim ? trim(body) : null;
  const sb: StoredBody = {
    schema: "tripwire.body.v1",
    ref: `fixtures/${file}`,
    request: f.provenance.request,
    fetchedAt: f.provenance.fetchedAt,
    bodySha256: f.provenance.bodySha256,
    bodyBytes: Buffer.byteLength(f.bodyText, "utf8"),
    trimmed: note !== null,
    trimNote: note,
    body,
  };
  writeFileSync(path.join(dir, file), JSON.stringify(sb, null, 1) + "\n");
  const r = f.provenance.request;
  manifest.push({
    file,
    group,
    what,
    request:
      r.source === "coingecko"
        ? `GET ${r.path}${r.query && Object.keys(r.query).length ? "?" + new URLSearchParams(r.query).toString() : ""}`
        : `${r.method}(${JSON.stringify(r.rpcParams?.[0])})`,
    fetchedAt: sb.fetchedAt,
    bodySha256: sb.bodySha256,
    bodyBytes: sb.bodyBytes,
    trimmed: sb.trimmed,
  });
  console.log(`  ${file}  ${sb.bodyBytes}B${sb.trimmed ? " (trimmed)" : ""}`);
  return f.data;
}

/** Drops log messages (large, not used for verification). Pointers to kept fields stay valid. */
const trimTx: Trim = (b) => {
  if (b?.result?.meta?.logMessages) {
    delete b.result.meta.logMessages;
    return "result.meta.logMessages deleted";
  }
  return null;
};
/** Deletes per-trade fields Tripwire does not read (all 300 rows are kept, so indices are unchanged). */
const trimTrades: Trim = (b) => {
  if (!Array.isArray(b?.data)) return null;
  for (const t of b.data) {
    delete t.id;
    delete t.type;
    for (const k of ["price_from_in_currency_token", "price_to_in_currency_token", "is_anomalous", "block_number"]) delete t.attributes?.[k];
  }
  return "per row: id, type, attributes.{block_number,price_from_in_currency_token,price_to_in_currency_token,is_anomalous} deleted";
};
const POOLS = {
  buffet: "7ubHeKYycMAPennvz9HQwjrNxzcQr8Khz3SxHdih5G1X",
  zoth: "4aTpQ9jmsMSD26gaenDTy43F4CDZVJExEHi9bAWgyfjV",
  tit: "FHP4A65TT2yWPAYgbAyYEtaew1GSrDGKtrSNTqxH1U1Y",
  grokletDammV2: "5xN6mym4FMskUc9direQwiUjf5jULWxbHtRwwDq83evU",
  ansemCanonical: "FnzKY6x7entQ1eR3D225dQyT7ybfka4PskBMQhb8L3CC",
};

/** A removal sent as a version-1 Solana transaction (9 Dec 2026): needs maxSupportedTransactionVersion 1. Not in POOLS (pools/multi stays five pools). */
const V1 = {
  pool: "HCJQeigNKtXYAhtaTUnBQVdhePZcJ923xT1yijvhFVad",
  sig: "55x6MACAVhruL2QxijYbqnzisPDm4rA6WRfxoHt8o6pWPhAtAent3PtunRhp72CExTuawf5LNk5L51siGdnWVRDa",
};

async function txFixture(file: string, group: string, what: string, sig: string) {
  const f = await rpc.getTransaction(sig);
  if (!f.data) throw new Error(`tx not found: ${sig}`);
  return store(file, group, what, f, trimTx) as ParsedTransaction;
}

function vaultsOf(tx: ParsedTransaction, owner: string) {
  const keys = tx.transaction.message.accountKeys;
  return (tx.meta?.preTokenBalances ?? []).filter((b) => b.owner === owner).map((b) => ({ account: keys[b.accountIndex].pubkey, mint: b.mint }));
}

async function main() {
  console.log("recording fixtures →", dir);

  // Universe
  await (async () => {
    const f = await cg.megafilter({ dexes: "pumpswap,meteora-damm-v2", reserveUsdMin: 25000, h24VolumeUsdMin: 50000, page: 1 });
    store("universe-megafilter-p1.json", "universe", "Megafilter page 1 with the spec's exact params (20 pools, both DEX ids, includes a non-SOL/USDC quote pool to exercise the scope filter).", f);
  })();

  // BUFFET drain
  const bEv = store(
    "buffet-events-remove.json",
    "buffet",
    "BUFFET/SOL removals > $2k: the single ~100% drain event (2 Dec 06:12 UTC).",
    await cg.liquidityEvents(POOLS.buffet, { kind: "remove", volumeInUsdGreaterThan: 2000 }),
  );
  const bSig = bEv.data.find((e) => e.attributes.tx_hash.startsWith("2mnybb1M"))!.attributes.tx_hash;
  const bTx = await txFixture("buffet-tx.json", "buffet", "getTransaction of the BUFFET drain: quote vault 1,304.458 SOL → ~0, signer = tx_from_address, PumpSwap program.", bSig);
  store("buffet-pool.json", "buffet", "Pool endpoint after the drain: reported reserve_in_usd still non-trivial (stale vs vault balances).", await cg.pool(POOLS.buffet));
  for (const v of vaultsOf(bTx, POOLS.buffet)) {
    const side = v.mint === "So11111111111111111111111111111111111111112" ? "quote" : "base";
    store(`buffet-vault-${side}-now.json`, "buffet", `getTokenAccountBalance of the BUFFET ${side} vault now (onchain reserve now).`, await rpc.getTokenAccountBalance(v.account));
  }
  store("buffet-ohlcv-minute5.json", "buffet", "Pool OHLCV minute aggregate=5 (price before/after the drain; empty intervals are omitted).", await cg.poolOhlcv(POOLS.buffet, { timeframe: "minute", aggregate: 5, limit: 100 }));
  const bRemover = bEv.data[0].attributes.tx_from_address;
  store("buffet-remover-signatures.json", "buffet", "getSignaturesForAddress(remover, limit 20): RPC fallback source for R4 (did the remover sell).", await rpc.getSignaturesForAddress(bRemover, { limit: 20 }));

  // ZOTH repeat remover
  const zEv = store(
    "zoth-events-remove.json",
    "zoth",
    "ZOTH/SOL removals > $2k: same address removes twice (16:53:55 ~23.5%, 19:27:46 ~100%) — R3 REPEAT REMOVER.",
    await cg.liquidityEvents(POOLS.zoth, { kind: "remove", volumeInUsdGreaterThan: 2000 }),
  );
  const zSigs = zEv.data.map((e) => e.attributes).sort((a, b) => a.block_timestamp.localeCompare(b.block_timestamp));
  for (let i = 0; i < zSigs.length; i++) {
    await txFixture(`zoth-tx-${i + 1}.json`, "zoth", `getTransaction of ZOTH removal ${i + 1} (${zSigs[i].block_timestamp}).`, zSigs[i].tx_hash);
  }
  const zAdd = store(
    "zoth-events-add.json",
    "add",
    "ZOTH/SOL add events (no volume filter): includes the ~$1.45 add one second after the first removal.",
    await cg.liquidityEvents(POOLS.zoth, { kind: "add" }),
  );
  const tinyAdd = zAdd.data.map((e) => e.attributes).find((a) => a.block_timestamp.startsWith("2026-12-02T16:53:56")) ?? zAdd.data[0]?.attributes;
  if (tinyAdd) await txFixture("zoth-add-tx.json", "add", `getTransaction of the ZOTH add (${tinyAdd.block_timestamp}): vault balances increase.`, tinyAdd.tx_hash);
  store(
    "zoth-trades.json",
    "zoth",
    "Pool trades (last 300 / 24h) for ZOTH: newest trade is 1 s before the 19:27:46 drain and none after it; the 300 rows span only ~3 minutes (R4 window logic).",
    await cg.poolTrades(POOLS.zoth),
    trimTrades,
  );

  // TIT disputed
  const tEv = store(
    "tit-events-remove.json",
    "tit",
    "TIT/SOL removals: the 18:34:43 event has volume_in_usd ≈ $53.76M against ~186.89 SOL on chain — D0 DISPUTED.",
    await cg.liquidityEvents(POOLS.tit, { kind: "remove", volumeInUsdGreaterThan: 2000 }),
  );
  const tSigs = tEv.data.map((e) => e.attributes).sort((a, b) => a.block_timestamp.localeCompare(b.block_timestamp));
  for (let i = 0; i < tSigs.length; i++) {
    await txFixture(`tit-tx-${i + 1}.json`, "tit", `getTransaction of TIT removal ${i + 1} (${tSigs[i].block_timestamp}).`, tSigs[i].tx_hash);
  }

  // DAMM v2 removal
  const dEv = store(
    "dammv2-events-remove.json",
    "dammv2",
    "GROKLET/SOL (Meteora DAMM v2) removals: 100% removal by the pool creator.",
    await cg.liquidityEvents(POOLS.grokletDammV2, { kind: "remove", volumeInUsdGreaterThan: 2000 }),
  );
  await txFixture("dammv2-tx.json", "dammv2", "getTransaction of the DAMM v2 removal: program cpamdpZC…, vaults owned by the DAMM v2 pool authority, position NFT burned.", dEv.data[0].attributes.tx_hash);

  // Canonical pump.fun pool, routine LP exit
  const cEv = store(
    "canonical-events-remove.json",
    "canonical",
    "ANSEM/SOL canonical pump.fun-migrated PumpSwap pool (creator is a PDA): third-party LP exits of 0.1–11% — must not trigger R1/R2.",
    await cg.liquidityEvents(POOLS.ansemCanonical, { kind: "remove", volumeInUsdGreaterThan: 2000 }),
  );
  await txFixture("canonical-tx.json", "canonical", "getTransaction of the newest ANSEM removal (small share of the quote vault).", cEv.data[0].attributes.tx_hash);

  // Version-1 transaction
  const vEv = store(
    "v1-events-remove.json",
    "v1",
    "Remove events of a PumpSwap pool whose removal on 9 Dec 2026 was a version-1 transaction (getTransaction with maxSupportedTransactionVersion 0 fails with -32015).",
    await cg.liquidityEvents(V1.pool, { kind: "remove" }),
  );
  if (!vEv.data.some((e) => e.attributes.tx_hash === V1.sig)) throw new Error("v1 removal not in the events page");
  await txFixture("v1-tx.json", "v1", "getTransaction of a version-1 removal (result.version 1, message.transactionConfig): same jsonParsed shape as v0.", V1.sig);

  // pools/multi
  store(
    "pools-multi.json",
    "endpoints",
    "pools/multi for the five fixture pools (batched reported reserve recheck).",
    await cg.poolsMulti(Object.values(POOLS)),
  );

  manifest.sort((a, b) => a.group.localeCompare(b.group) || a.file.localeCompare(b.file));
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ schema: "tripwire.fixtures.v1", recordedWith: "scripts/record-fixtures.ts", fixtures: manifest }, null, 2) + "\n");
  console.log(`done: ${manifest.length} fixtures; calls cg=${cg.counter.total} rpc=${rpc.counter.total}`);
}

main().catch((e) => {
  console.error("record failed:", (e as Error).message);
  process.exit(1);
});
