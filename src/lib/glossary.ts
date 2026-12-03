/**
 * The glossary: every term a newcomer meets on Tripwire, defined once and reused on every page (GlossaryTerm
 * tooltips and /glossary). Plain definition first, an everyday comparison second, the technical name last.
 *
 * Rules: no numbers in definitions (numbers on this site always come with a receipt), no intent words, no advice.
 * Pure: safe in server and client components.
 */

export interface GlossaryEntry {
  /** Anchor id on /glossary and the key GlossaryTerm takes. */
  id: string;
  /** The word as it appears on the page (singular). */
  term: string;
  /** Other spellings that point to this entry. */
  aliases?: string[];
  /** One plain sentence for someone who knows nothing about crypto. */
  plain: string;
  /** An everyday comparison. */
  analogy: string;
  /** The technical name or detail, for experts (shown last). */
  technical: string;
}

export const GLOSSARY: readonly GlossaryEntry[] = [
  {
    id: "coin",
    term: "Coin",
    aliases: ["token"],
    plain: "A digital asset anyone can create on Solana in minutes.",
    analogy: "Like a meal ticket anyone can print: it is only worth something while someone will buy it.",
    technical: "An SPL token, identified by its mint address.",
  },
  {
    id: "sol",
    term: "SOL",
    plain: "Solana's own currency. Each alert shows the SOL price in dollars it used, with its source.",
    analogy: "The cash of the marketplace, the way dollars are the cash of a US shop.",
    technical: "Wrapped SOL (mint So111…1112) when it sits in a pool.",
  },
  {
    id: "pool",
    term: "Pool",
    aliases: ["pot", "trading pot"],
    plain: "A shared pot holding a coin and SOL. People buy and sell the coin against it.",
    analogy: "The cash drawer of a currency-exchange counter.",
    technical: "A liquidity pool (automated market maker) on PumpSwap or Meteora DAMM v2.",
  },
  {
    id: "liquidity",
    term: "Liquidity",
    plain: "The money in that pot, available to buy your coin back from you.",
    analogy: "The cash in the drawer right now.",
    technical: "The pool's reserves; Tripwire measures the quote (SOL or USDC) vault.",
  },
  {
    id: "liquidity-removal",
    term: "Liquidity removal",
    aliases: ["removal", "withdrawal", "money taken out"],
    plain: "Someone takes money out of the pot.",
    analogy: "The counter's owner takes the money out of the drawer.",
    technical: "A CoinGecko liquidity_events row of kind remove, checked against the Solana transaction.",
  },
  {
    id: "sol-side",
    term: "SOL side",
    aliases: ["quote side", "quote vault"],
    plain: "The SOL half of the pot: the half that pays people who sell the coin.",
    analogy: "The cash in the drawer, as opposed to the goods on the shelf.",
    technical: "The pool's quote-token vault (SOL or USDC); shares are computed from its balance before and after.",
  },
  {
    id: "lp",
    term: "Liquidity provider",
    aliases: ["LP"],
    plain: "Whoever put money into the pot.",
    analogy: "A partner who put cash into the counter's drawer.",
    technical: "Holder of the pool's LP tokens (PumpSwap) or a position NFT (Meteora DAMM v2).",
  },
  {
    id: "wallet",
    term: "Wallet",
    aliases: ["address", "account"],
    plain: "An account on Solana, known by a code, not by a name.",
    analogy: "A bank account number with no owner's name on it.",
    technical: "A base58 public key; Tripwire shows the first and last four characters and links to Solscan.",
  },
  {
    id: "pool-creator",
    term: "Pool creator",
    aliases: ["creator"],
    plain: "The wallet that set up the pot.",
    analogy: "The person who opened the exchange counter.",
    technical: "Read from the pool account on Solana (PumpSwap creator field; DAMM v2 pool creator).",
  },
  {
    id: "transaction",
    term: "Transaction",
    aliases: ["tx", "signature", "transfer ID"],
    plain: "One recorded transfer on Solana, with its own unique ID.",
    analogy: "The reference number of a bank transfer.",
    technical: "A Solana transaction, identified by its signature; Tripwire reads it with getTransaction.",
  },
  {
    id: "mint",
    term: "Coin ID",
    aliases: ["mint", "mint address", "token address"],
    plain: "The coin's unique ID on Solana. Names can be copied; this ID cannot.",
    analogy: "A product's barcode.",
    technical: "The SPL token mint address (base mint of the pool).",
  },
  {
    id: "solana",
    term: "Solana",
    aliases: ["blockchain", "public ledger"],
    plain: "A public ledger anyone can read but no one can edit after the fact.",
    analogy: "A ledger whose every page is sealed and stamped as it is written.",
    technical: "Solana mainnet, read through a public JSON-RPC server.",
  },
  {
    id: "exchanges",
    term: "PumpSwap and Meteora",
    aliases: ["PumpSwap", "Meteora", "DAMM v2", "exchange"],
    plain: "Two exchanges on Solana where many new coins trade.",
    analogy: "Two marketplaces where the new stalls open.",
    technical: "PumpSwap AMM (pAMMBay…) and Meteora DAMM v2 (cpamdp…).",
  },
  {
    id: "slot",
    term: "Slot",
    plain: "Solana's clock tick: each moment the ledger records gets the next number.",
    analogy: "The page number in the ledger.",
    technical: "The Solana slot the transaction landed in.",
  },
  {
    id: "found-on-first-look",
    term: "Found on first look",
    aliases: ["backfilled", "backfill"],
    plain: "Found the first time Tripwire looked at a pool, by reading its recent history. It may have happened before Tripwire was watching.",
    analogy: "Found by turning back through the older pages of the ledger.",
    technical: "Backfilled: found by the look-back on a pool's first scan (policy scope.backfillHours).",
  },
  {
    id: "hash",
    term: "Fingerprint",
    aliases: ["hash", "hash-chained", "sha256"],
    plain: "A short code computed from a record. Change one character and the code changes. Each run's record includes the previous run's code.",
    analogy: "A seal across the pages of a ledger, joining each page to the one before.",
    technical: "sha256 of the canonical JSON; each run file stores prevHash (a hash chain).",
  },
  {
    id: "anchor",
    term: "Stamped on Solana",
    aliases: ["anchor", "anchored", "memo"],
    plain: "Writing a run's fingerprint onto Solana, so the record cannot be quietly changed later.",
    analogy: "Lodging a notarised copy in a public archive.",
    technical: "One Memo transaction per run, signed by the agent wallet.",
  },
  {
    id: "receipt",
    term: "Receipt",
    aliases: ["evidence", "source"],
    plain: "Where a number came from: the source, the time it was read, and the exact field.",
    analogy: "The original invoice stapled to every figure.",
    technical: "An evidence row: request, JSON pointer, fetched_at and the sha256 of the stored response body.",
  },
  {
    id: "case",
    term: "Follow-up",
    aliases: ["case"],
    plain: "A follow-up file on one wallet and one pot: Tripwire keeps watching it for a while and alerts again only if it gets worse.",
    analogy: "An open file on a desk, until it is closed.",
    technical: "A case (pool + remover) with states open, escalated, refilled, closed (policy cases.*).",
  },
  {
    id: "levels",
    term: "NOTICE, WARNING, CRITICAL",
    aliases: ["severity", "NOTICE", "WARNING", "CRITICAL", "level"],
    plain:
      "How serious a withdrawal is, by Tripwire's published rules. NOTICE: a big part of the pot was taken. WARNING: a big part was taken, and then the same wallet took more or sold the coin soon after. CRITICAL: basically all of it was taken.",
    analogy: "A yellow, orange or red light.",
    technical: "Severity from the policy table: R1 and R2 set it (R2 for basically all, or most of it over several removals); R3 (repeat removals) and R4 (sold soon after) raise it one level; R5 (money put back) lowers it.",
  },
  {
    id: "agent",
    term: "Agent",
    aliases: ["unattended agent", "the program"],
    plain: "A program that runs by itself on a schedule, every 15 minutes, with no one pressing a button. It is not real-time.",
    analogy: "A time clock that punches in on its own.",
    technical: "A GitHub Actions workflow run on a 15-minute schedule (ticker.yml).",
  },
  {
    id: "degraded",
    term: "Degraded",
    aliases: ["degraded run", "left work for the next check"],
    plain: "The check finished, but left some work for the next one: for example, it ran out of its CoinGecko call allowance and moved some pots to the next check.",
    analogy: "A postman who finishes the round but leaves a few streets for tomorrow's first stop.",
    technical: "Run status DEGRADED: pools skipped (budget cap, rolled over first next run), partial scans, or Solana RPC lookups left PENDING. The reasons are in the run record's statusReasons.",
  },
  {
    id: "call-allowance",
    term: "Call allowance",
    aliases: ["budget cap", "call budget"],
    plain: "How many questions one check may ask CoinGecko. When it is used up, the pots not yet read go first in the next check.",
    analogy: "A phone card with a fixed number of minutes per call.",
    technical: "MAX_CG_CALLS_PER_RUN, with a reserve kept for evidence; pools past it are skipped with reason \"budget cap\" and rolled over.",
  },
  {
    id: "p90",
    term: "9 in 10 within",
    aliases: ["p90", "90th percentile"],
    plain: "Nine out of ten alerts were written within this time of the withdrawal; the slowest tenth took longer.",
    analogy: "Like saying nine in ten buses arrive on time, and naming how late the tenth can be.",
    technical: "Nearest-rank 90th percentile (p90) of the measured catch times.",
  },
  {
    id: "utc",
    term: "UTC",
    aliases: ["world time"],
    plain: "World standard time, used for every clock on this site so that everyone reads the same time. Hover a relative time such as \"… min ago\" to see it in your own time zone.",
    analogy: "Like the one clock a ship's log uses, wherever the ship is.",
    technical: "Coordinated Universal Time; stored values are ISO 8601 with a Z suffix.",
  },
  {
    id: "ai-wording",
    term: "AI wording",
    aliases: ["AI model", "narrator", "number lock"],
    plain: "Fixed rules decide every alert. An AI model only rewords the alert's sentence. Every number in it is locked to a receipt: if the AI changes, adds or drops a number, its wording is thrown away and the plain template is posted instead.",
    analogy: "An editor who may polish the wording of a report but may not touch a single figure.",
    technical: "Template filled from evidence slots, reworded by a language model under a number lock that rebuilds the numbers from the evidence; fallback to the template on any mismatch.",
  },
  {
    id: "rate-limit",
    term: "Server busy",
    aliases: ["rate limit", "429"],
    plain: "The free public server was busy and refused the lookup for now. Tripwire tries again on the next run.",
    analogy: "A switchboard saying the line is busy, call back later.",
    technical: "HTTP 429 (Too Many Requests) from the public Solana RPC or CoinGecko.",
  },
];

const BY_ID = new Map(GLOSSARY.map((e) => [e.id, e]));

/** The entry for an id or any of its aliases (case-insensitive); null when unknown. */
export function glossaryEntry(key: string): GlossaryEntry | null {
  const k = key.trim().toLowerCase();
  return BY_ID.get(k) ?? GLOSSARY.find((e) => e.term.toLowerCase() === k || e.aliases?.some((a) => a.toLowerCase() === k)) ?? null;
}

export type GlossaryId = (typeof GLOSSARY)[number]["id"];
