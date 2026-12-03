/**
 * The first line of every receipt, in plain words: where the value comes from, for a reader who knows nothing
 * about APIs or blockchains. The technical fields (request, JSON pointer, sha256) follow it unchanged.
 *
 * Built only from the receipt's own origin and request (never from the value), so it cannot say more than the
 * receipt does. No numbers. Pure: safe in server and client components.
 */
import type { Receipt } from "./receipts";

/** CoinGecko endpoints, matched on the request path (pool / mint segments vary). First match wins. */
const COINGECKO_PLAIN: Array<[RegExp, string]> = [
  [/\/liquidity_events$/, "CoinGecko's list of money put into and taken out of this pot"],
  [/\/pools\/megafilter$/, "CoinGecko's list of the busiest trading pots, which Tripwire reads every hour"],
  [/\/ohlcv\//, "CoinGecko's price chart for this pot, in short time steps"],
  [/\/trades$/, "CoinGecko's list of recent trades in this pot"],
  [/\/pools\/multi\//, "CoinGecko's details for several pots, read in one request"],
  [/\/top_holders$/, "CoinGecko's list of this coin's largest holders"],
  [/\/tokens\/[^/]+\/info$/, "CoinGecko's page for this coin"],
  [/\/simple\/price$/, "CoinGecko's current price list"],
  [/\/networks\/solana\/pools\/[^/]+$/, "CoinGecko's page for this pot: its name, price and size"],
];

/** Solana RPC methods, by name. */
const RPC_PLAIN: Record<string, string> = {
  getTransaction: "the transfer itself, read back from Solana's public ledger",
  getTokenAccountBalance: "what the pot's vault holds, read directly from Solana's public ledger",
  getMultipleAccounts: "several accounts, read directly from Solana's public ledger in one request",
  getAccountInfo: "the pot's own account on Solana's public ledger, which names who created it",
  getTokenSupply: "how many share tokens of the pot exist, read from Solana's public ledger",
  getSignaturesForAddress: "a wallet's recent transfers, listed by Solana's public ledger",
};

/** "Where this comes from: …" for one receipt. */
export function plainSource(r: Pick<Receipt, "origin" | "request" | "recordKind">): string {
  switch (r.origin) {
    case "coingecko": {
      const path = r.request?.path ?? "";
      const hit = COINGECKO_PLAIN.find(([re]) => re.test(path));
      return `Where this comes from: ${hit ? hit[1] : "CoinGecko's API"}, as it answered at the time shown below.`;
    }
    case "solana-rpc": {
      const m = r.request?.method ?? "";
      return `Where this comes from: ${RPC_PLAIN[m] ?? "Solana's public ledger, read through a public server"}.`;
    }
    case "computation":
      return "Where this comes from: Tripwire worked it out from the inputs listed below.";
    case "record":
      switch (r.recordKind ?? "run") {
        case "alert":
          return "Where this comes from: Tripwire's alert record, written once when the alert was made and never edited.";
        case "state":
          return "Where this comes from: Tripwire's working notes, which every run rewrites.";
        case "aftermath":
          return "Where this comes from: Tripwire's follow-up reading of this pot, written once after the alert.";
        default:
          return "Where this comes from: Tripwire's own log of one run. Each log carries the fingerprint of the one before, so an edit later would show.";
      }
  }
}
