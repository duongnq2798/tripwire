# Day 1 findings (3 Dec 2026, ~03:00–03:40 UTC)

Probed live with the project's CoinGecko key (pro tier) and public Solana RPC. Probe code: `scripts/probe-day1.ts`
(raw outputs go to `.data/probes/`, gitignored). Recorded fixtures: `test/fixtures/` (see its README).

## 1. Meteora DAMM v2 program id: confirmed

- `cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG` is invoked in every one of the 12 DAMM v2 removals probed
  (e.g. GROKLET/SOL `5xN6mym4…3evU`, tx `2D5ddaVe…7XeiY`, fixture `dammv2-tx.json`).
- DAMM v2 vault token accounts are owned by the shared pool authority PDA
  `HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC` (not by the pool address). PumpSwap vaults are owned by the
  pool address itself. Both are "token accounts not owned by the remover", so the spec's vault rule works for both.
- Vault detection works on the DAMM v2 removal: WSOL vault 370.301091502 → 0.000001362 SOL, base vault
  651,611,915.17 → 325,465.57, matching the event's amounts exactly.
- DAMM v2 has no fungible LP mint. The remover's position NFT (amount 1) is closed in the removal tx. The pool
  account shows `liquidity = 0` and `permanent_lock_liquidity = 0` afterwards. LP context for DAMM v2 is therefore
  "position NFT closed", and `burnedSharePct` comes from pool liquidity, not `getTokenSupply`.

## 2. Vault detection rules learned (all 30 recent removals)

- `meta.err == null`, signer == `tx_from_address`, pool program invoked, and `blockTime` == `block_timestamp`
  (delta 0 s) on all 30.
- CoinGecko's quote amount equals the chain vault delta **exactly** (relative diff 0 on all 30; BUFFET:
  event 1304.458186956 SOL, vault 1304.458186962 → 0.000000006). The 0.5% tolerance is generous.
- **The program's base/quote roles can be the reverse of CoinGecko's.** BUFFET's PumpSwap pool account has
  `base_mint = WSOL`, `quote_mint = BUFFET`; GROKLET's DAMM v2 `token_a = WSOL`. Match vaults by **mint** and
  owner, never by role. Layout offsets are in `agent/constants.ts` (`LAYOUT`), verified live.
- The remover's own WSOL account is often created and closed inside the tx, so it appears only in pre or only
  in post balances (or not at all). Treat a missing post entry as 0 and exclude remover-owned accounts.
- Base tokens are frequently Token-2022 (`TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`). Note: Thin Ice's
  `solana-rpc.ts` has a wrong Token-2022 id (`…AS14EPmN8Lpk2fMkn1N7ggvW`); fixed in Tripwire's constants only.

## 3. `ohlcv/minute?aggregate=5`: works

- `/onchain/networks/solana/pools/{pool}/ohlcv/minute?aggregate=5&limit=100&currency=usd` returns
  `data.attributes.ohlcv_list` rows `[unix_s, o, h, l, c, v]`, newest first, plus `meta.base/quote` token info.
- Only intervals with trades are returned. On BUFFET the candles are 5 min apart up to the drain (06:00, 06:05,
  06:10 UTC) and the next one is 08:10. Code must not assume contiguous candles. `before_timestamp` is available
  for windows around older events.

## 4. `pools/multi/{addresses}`: works

- 30 addresses in one call returned 30 pools, each with `reserve_in_usd`. Usable for the batched aftermath and
  the open-case recheck (≤30 per call).

## 5. Megafilter honours `h24_volume_usd_min`: yes

- Spec params (`dexes=pumpswap,meteora-damm-v2&reserve_in_usd_min=25000&h24_volume_usd_min=50000&sort=h24_volume_usd_desc`),
  pages 1–5: 100 pools (20/page), 72 PumpSwap + 28 DAMM v2. Minimum returned h24 volume $341,998, minimum reserve
  $26,376: no row violates either floor.
- Control: `h24_volume_usd_min=5000000` → 17 pools, minimum h24 volume $5,289,077. The parameter is applied.
- 97 of 100 have a SOL or USDC quote mint. The top pool by volume was a "USDT / USDT" DAMM v2 pool whose quote
  mint is not USDC/USDT (homoglyph name). The scope filter must match **mint addresses**, never symbols.

## 6. `liquidity_events` paging

- 20 rows per page, newest first. `meta.next_cursor` is an opaque base64 cursor; following it returns the next
  20 (checked on ANSEM/SOL: page 1 ends 7 Nov, page 2 ends 5 Nov). `next_cursor: null` on the last page.
- Event ids look like `solana_{block}_{sig}_{n}_{m}`: one tx can yield more than one event; key events by `id`,
  alerts by tx signature.
- On the 97 in-scope pools, page 1 of `kind=remove&volume_in_usd_greater_than=2000` held 141 removals; 53 of
  them on 2–3 Dec. Events go back to June 2026.

## 7. Classification of the 30 most recent removals (2 Dec 12:23 → 3 Dec 02:39 UTC)

Method: for each removal, `getTransaction` (vault deltas, LP burn) plus `getAccountInfo` on the pool
(creator; PumpSwap creator at offset 11, DAMM v2 creator at offset 648) and `getTokenSupply` on PumpSwap LP mints.

| | Count |
|---|---|
| Removals | 30 (18 PumpSwap, 12 DAMM v2), 27 pools, 26 removers |
| Remover is the pool's creator | **30 / 30** |
| Pool creator is a wallet (on-curve), i.e. user-created pool | **30 / 30** |
| Canonical pump.fun-migrated pools (PDA creator) | **0 / 30** (no base mint has the `pump` suffix either) |
| Pool age at removal | 0.1 h – 4.9 h |
| Share of pre-event quote vault removed | 24 at 100%, 1 at 50%, 1 at 25.0%, 4 at 20.9–23.5% |
| Quote side removed (USD, event's quote price) | ≥ $6,074 on all 30 |
| PumpSwap LP after the tx | remover's LP balance → 0; for the 100% removals the LP mint's supply is now 0, i.e. the remover held the whole LP supply |
| DAMM v2 | creator's position NFT closed; pool `liquidity` and `permanent_lock_liquidity` now 0 |

Control set: the 29 removals > $2k from pools whose base mint has the pump.fun `pump` suffix (CATE `HMzvsE…`,
ANSEM `FnzKY6…`). Both pools have a **PDA creator** (canonical pump.fun migration, index 0). Their removers are
9 third-party LPs, **never the creator**, each removing **0.10% – 10.97%** of the quote vault (June–Sept).

### Would routine protocol mechanics cause false alerts?

No. Migration liquidity in canonical pump.fun pools is not removable by the creator (the creator is a PDA), and the
removals we do see there are small third-party LP exits that stay far below R1's 25% share threshold. Every large
recent removal in the universe is a wallet pulling liquidity from a pool it created hours earlier, which is
exactly what Tripwire should report as a fact.

### Exclusion rule for policy v1

**None needed.** Recommend `exclusions: []`, and record two context facts on every verified removal (evidence rows,
not decision inputs): `poolOrigin` (`pumpfun-canonical | pumpswap-user | damm-v2`) and `removerIsPoolCreator`.

Tuning notes for Day 2 (data, not a decision): 4 of 30 are creator partial pulls at 20.9–23.5%, which R1 (25%)
does not fire on. In the ZOTH case the follow-up 100% pull fires R2, and R3 then counts both. If Day 2 wants to
catch the first step, 20% would cover all 30. The quote-USD floor of $5k is below every removal seen.

## 8. Other things the modules should know

- `trades`: ZOTH's 300 most recent trades cover only 19:24:49–19:27:45 (~3 min), the newest 1 s before the drain
  and none after it. On busy farmed pools the 300-trade window is minutes long. R4 needs the RPC fallback
  (`getSignaturesForAddress(remover)`), and "n/a" must be common and honest.
- BUFFET `pools/{pool}` still reports `reserve_in_usd` = $88,108.61 and `locked_liquidity_percentage` = 100 while
  `getTokenAccountBalance` on its vaults returns 0.000020001 SOL and 94.531101 base tokens.
- TIT/SOL 18:34:43: `volume_in_usd` = $53,762,665 against 186.891498603 SOL on chain;
  `base_token_price_in_usd` 0.3029 vs 0.0000448 in the same pool's 18:06:36 event. That is the D0 fixture.
- ZOTH's ~$1.45 add (`kind=add`, 16:53:56) is one slot after the first removal, from the same address.
- Calls used by the full probe: CoinGecko 105 (6 megafilter, 97 events, 1 ohlcv, 1 multi), RPC 75. The fixture
  recording used 11 CoinGecko + 11 RPC calls.
