# Test fixtures

Every file here is a **real** response recorded on 3 Dec 2026 (~03:29 UTC) by `scripts/record-fixtures.ts`
(CoinGecko pro API and public Solana mainnet RPC). Nothing is hand-written. Tests that need inputs that never
happened (a signer mismatch, an RPC error, a refill large enough for R5) must build them in the test and label
them `synthetic`.

## Format

Each file is a `StoredBody` (`agent/types.ts`):

```jsonc
{
  "schema": "tripwire.body.v1",
  "ref": "fixtures/buffet-tx.json",          // what evidence rows put in bodyRef
  "request": { "source": "solana-rpc", "host": "api.mainnet-beta.solana.com", "method": "getTransaction", "rpcParams": [...] },
  "fetchedAt": "2026-12-03T03:29:15.540Z",
  "bodySha256": "…",                          // sha256 of the FULL body text as received
  "bodyBytes": 13179,
  "trimmed": true,
  "trimNote": "result.meta.logMessages deleted",
  "body": { "jsonrpc": "2.0", "result": { … }, "id": 1 }   // parsed body (RPC envelope kept)
}
```

- Requests never contain a key (the CoinGecko key travels in a header; the RPC entry has the host only).
- Trimming only deletes subtrees (tx `logMessages`; a few unused per-trade fields). Nothing is reordered, so a
  JSON pointer computed against the full body (e.g. `/result/meta/preTokenBalances/1/uiTokenAmount/amount`) is
  valid in `body`. Because of trimming, `bodySha256` cannot be recomputed from `body`. It is the hash of what
  was received.
- `manifest.json` lists every file with its request, fetch time and hash. `test/fixtures.test.ts` checks that
  the manifest and the files agree, that no file contains a key pattern, and the headline facts below.
- Re-recording (`pnpm exec tsx scripts/record-fixtures.ts`) refreshes every file (new hashes and times; pool
  endpoints will show newer state). Tests must not depend on values that change on re-record, except where
  noted.

## What each fixture demonstrates

| Group | File | Demonstrates |
|---|---|---|
| universe | `universe-megafilter-p1.json` | Megafilter page 1 with the spec's exact params: 20 pools, both DEX ids. Row 0 is a "USDT / USDT" DAMM v2 pool whose quote mint is neither SOL nor USDC: the quote-token scope filter must drop it. |
| buffet | `buffet-events-remove.json` | BUFFET/SOL (`7ubHeKYy…5G1X`, PumpSwap) single removal, 2 Dec 06:12:01 UTC, tx `2mnybb1M…XdJDE`, remover `28o6bRSr…u5tR`, quote 1304.458186956 SOL, volume_in_usd ≈ $189,382. |
| buffet | `buffet-tx.json` | Its `getTransaction`: signer = `tx_from_address`, PumpSwap program, quote vault `4exdTaPz…` 1304.458186962 → 0.000000006 SOL, base vault `Nnxr3neh…` 845,435,667.594399 → 0.003452, remover's LP (`BUxPmz…`) 24,494.897427731 → 0. **R2 DRAIN (~100%)**. |
| buffet | `buffet-pool.json` | `pools/{pool}` after the drain: `reserve_in_usd` 88108.6121, `locked_liquidity_percentage` 100. Reported vs onchain disagreement. |
| buffet | `buffet-vault-quote-now.json`, `buffet-vault-base-now.json` | `getTokenAccountBalance` on both vaults now: 0.000020001 SOL and 94.531101 base. The onchain reserve now. |
| buffet | `buffet-ohlcv-minute5.json` | `ohlcv/minute?aggregate=5`: candles only where trades happened (06:00, 06:05, 06:10, then 08:10). Price before/after. |
| buffet | `buffet-remover-signatures.json` | `getSignaturesForAddress(remover, limit 20)`: the RPC fallback source for R4. |
| zoth | `zoth-events-remove.json` | ZOTH/SOL (`4aTpQ9jm…yfjV`): the same remover `FzJvdbuY…` removes at 16:53:55 (~$36,443) and 19:27:46 (~$147,370). **R3 REPEAT REMOVER**. |
| zoth | `zoth-tx-1.json` | First removal: quote vault 1065.707633253 → 815.27213715 SOL (**23.5%**, below R1's 25%). |
| zoth | `zoth-tx-2.json` | Second removal: quote vault 1012.27124492 → 0.000000002 SOL (**~100%**, R2), remover's LP → 0. |
| zoth | `zoth-trades.json` | Last 300 trades: they span 19:24:49–19:27:45, the newest 1 s before the drain and none after. Shows how short the trade window is on a busy pool (R4 window logic; trimmed per-row fields). |
| add | `zoth-events-add.json` | `kind=add` (no volume filter): one ~$1.45 add by the same address at 16:53:56, one slot after the first removal. A real add event (too small to be an R5 refill). |
| add | `zoth-add-tx.json` | Its `getTransaction`: quote vault 814.727059766 → 814.737053081 (an increase), remover's LP 90,841.69 → 90,842.81. |
| tit | `tit-events-remove.json` | TIT/SOL (`FHP4A65T…U1Y`): 18:06:36 (~$19,159, 132.57 SOL) and 18:34:43 with **volume_in_usd ≈ $53,762,665** for 186.891498603 SOL and `base_token_price_in_usd` 0.3029 (vs 0.0000448 at 18:06). **D0 DISPUTED**. |
| tit | `tit-tx-1.json` | 18:06 removal: quote vault 265.142432378 → 132.571216191 (50%). |
| tit | `tit-tx-2.json` | 18:34 removal: quote vault 186.891498607 → 0.000000004 (~100%). Decide on these chain numbers, not CoinGecko's USD. |
| dammv2 | `dammv2-events-remove.json` | GROKLET/SOL (`5xN6mym4…3evU`, Meteora DAMM v2) 100% removal by the pool creator `5641eAZ8…`. |
| dammv2 | `dammv2-tx.json` | Program `cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG` invoked. Vaults owned by the DAMM v2 pool authority `HLnpSz9h…TLcC`; WSOL vault 370.301091502 → 0.000001362. Position NFT `GSZieU…` (amount 1) closed (no LP mint). |
| canonical | `canonical-events-remove.json` | ANSEM/SOL (`FnzKY6x7…L3CC`), a canonical pump.fun-migrated PumpSwap pool (PDA creator): 20 removals > $2k by third-party LPs, each 0.1%–11% of the quote vault. Routine LP exits that **must not** fire R1/R2. |
| canonical | `canonical-tx.json` | Newest of them (4 Aug): quote vault 13,441.956827905 → 13,378.803730533 SOL (**0.47%**). |
| v1 | `v1-events-remove.json` | Recorded 9 Dec 2026. PumpSwap pool `HCJQeigN…FVad`: one removal, 9 Dec 09:02:13 UTC, tx `55x6MACA…RVDa`, remover `Fyod7DTn…RUWE`, 778.471827934 SOL. |
| v1 | `v1-tx.json` | Its `getTransaction`, a **version-1 transaction** (`result.version` 1, `message.transactionConfig`). With `maxSupportedTransactionVersion: 0` the RPC answers -32015, so the removal stayed PENDING every run; with 1 it has the same jsonParsed shape and verifies. Quote vault 1038.1944269 → 259.722598966 SOL (75%). |
| endpoints | `pools-multi.json` | `pools/multi` for the five fixture pools in one call (batched reported-reserve recheck). |

Pool-state fixtures (`buffet-pool`, vault balances, `pools-multi`, `zoth-trades`, megafilter) describe the state
at record time. Event and transaction fixtures are immutable history.
