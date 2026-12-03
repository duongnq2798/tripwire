/**
 * A run's recorded status reasons ("45 pools skipped: 45 budget cap") in plain words for readers who know nothing
 * about APIs ("ran out of its CoinGecko call allowance: 45 pots moved to the next check"). The raw string stays in
 * the run record and in the receipt; pages render the plain words as that receipt's trigger, so every number in them
 * still opens its source. A reason with no plain form is shown as recorded. Pure.
 */

const RULES: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
  [/^(\d+) pools? skipped: (\d+) budget cap$/, (m) => `ran out of its CoinGecko call allowance: ${m[1]} ${m[1] === "1" ? "pot" : "pots"} moved to the next check`],
  [/^(\d+) pools? skipped: (.+)$/, (m) => `${m[1]} ${m[1] === "1" ? "pot" : "pots"} left for the next check (${m[2]})`],
  [/^circuit breaker/, () => "stopped calling CoinGecko after too many errors; the next check tries again"],
  [/^(\d+) pools scanned incompletely/, (m) => `${m[1]} ${m[1] === "1" ? "pot was" : "pots were"} only partly read; the rest is read on the next check`],
  [/^(\d+) add scans incomplete/, (m) => `${m[1]} ${m[1] === "1" ? "check" : "checks"} for money put back only partly read; finished on the next check`],
  [/^(\d+) verifications PENDING on a Solana RPC error$/, (m) => `${m[1]} ${m[1] === "1" ? "withdrawal" : "withdrawals"} not confirmed yet (the public Solana server was busy); tried again on the next check`],
  [/^CoinGecko call cap of (\d+) reached/, (m) => `hit its limit of ${m[1]} CoinGecko calls; the rest moved to the next check`],
  [/^CoinGecko error rate/, () => "CoinGecko refused or failed many of its calls"],
  [/^Solana RPC error rate/, () => "the public Solana server refused many lookups"],
  [/^universe: megafilter refresh incomplete, (\d+) pools carried over$/, () => "could not fully refresh CoinGecko's list of the busiest pots; kept the previous list"],
  [/^no pool was scanned$/, () => "read no pot at all"],
];

export function plainReason(raw: string): string {
  for (const [re, f] of RULES) {
    const m = raw.match(re);
    if (m) return f(m);
  }
  return raw;
}

/** True when a recorded reason is the CoinGecko call budget running out (pools moved to the next run). */
export function isBudgetReason(raw: string): boolean {
  return /budget cap/.test(raw) || /^CoinGecko call cap/.test(raw);
}
