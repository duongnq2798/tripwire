/** Mint helpers shared by the sources and the universe. Scope is decided by MINT address, never by symbol. */
import { QUOTE_MINTS, WSOL } from "../constants";
import type { Base58, QuoteSymbol } from "../types";

/** The system program id, which some APIs use as a "native SOL" mint placeholder. */
export const NATIVE_SOL_PLACEHOLDER = "So11111111111111111111111111111111111111111";

/** Maps the native-SOL placeholder to WSOL; every other mint is returned unchanged. */
export function normalizeMint(mint: Base58): Base58 {
  return mint === NATIVE_SOL_PLACEHOLDER ? WSOL : mint;
}

/** "SOL" for WSOL, "USDC" for USDC, null for anything else (out of scope). */
export function quoteSymbolForMint(mint: Base58, quoteMints: Record<QuoteSymbol, Base58> = QUOTE_MINTS): QuoteSymbol | null {
  const m = normalizeMint(mint);
  for (const [sym, addr] of Object.entries(quoteMints) as Array<[QuoteSymbol, Base58]>) if (addr === m) return sym;
  return null;
}

export function isValidBase58Address(s: unknown): s is Base58 {
  return typeof s === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
}
