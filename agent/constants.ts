/** Fixed program ids and mints used across modules. Values confirmed on Day 1 (docs/DAY1_FINDINGS.md). */

export const PROGRAMS = {
  /** PumpSwap AMM (pump.fun graduates). */
  pumpswap: "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA",
  /** Meteora DAMM v2 (cp-amm). Confirmed on a real removal on Day 1. */
  "meteora-damm-v2": "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG",
} as const;

/**
 * Owner of every DAMM v2 vault token account (the cp-amm pool authority PDA). PumpSwap vaults are owned by
 * the pool address itself. Seen on all 12 DAMM v2 removals probed on Day 1.
 */
export const DAMM_V2_POOL_AUTHORITY = "HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC";

/**
 * Pool account layouts used to classify pool origin (Day 1, verified on 30 live pools).
 *  - PumpSwap Pool: disc(8) bump(u8) index(u16 @9) creator(@11) base_mint(@43) quote_mint(@75) lp_mint(@107)
 *    pool_base_token_account(@139) pool_quote_token_account(@171). Canonical pump.fun pools have a PDA creator.
 *  - DAMM v2 Pool (1112 bytes): token_a_mint @168, token_b_mint @200, token_a_vault @232, token_b_vault @264,
 *    liquidity u128 @360, permanent_lock_liquidity u128 @552, creator @648.
 * Offsets checked live on BUFFET (PumpSwap) and GROKLET (DAMM v2) on 3 Dec.
 * WARNING: the program's base/quote (or token a/b) roles can be the reverse of CoinGecko's base/quote.
 * BUFFET's PumpSwap account has base_mint = WSOL and quote_mint = BUFFET; GROKLET's token_a = WSOL.
 * Always match vaults by MINT (and owner), never by the program's role.
 */
export const LAYOUT = {
  pumpswap: { index: 9, creator: 11, baseMint: 43, quoteMint: 75, lpMint: 107, baseVault: 139, quoteVault: 171 },
  dammV2: { size: 1112, tokenAMint: 168, tokenBMint: 200, tokenAVault: 232, tokenBVault: 264, liquidity: 360, permanentLockLiquidity: 552, creator: 648 },
} as const;

export const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export const WSOL = "So11111111111111111111111111111111111111112";
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/** Quote tokens in scope (spec section 3.1). */
export const QUOTE_MINTS = { SOL: WSOL, USDC } as const;

export const ATTRIBUTION = "Data by CoinGecko API";
export const ATTRIBUTION_URL = "https://www.coingecko.com/en/api";
