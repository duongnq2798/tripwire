/**
 * Tripwire shared contracts. Every module (universe, sources, verify, evidence, decide, render, act, site)
 * codes against these types. Changing a field here is a contract change: update all users and the fixtures.
 *
 * Conventions
 *  - JSON field names are camelCase everywhere (files on the data branch, API responses, fixtures).
 *    Spec names map 1:1: prev_hash → prevHash, memo_sig → memoSig, json_pointer → jsonPointer,
 *    fetched_at → fetchedAt, body_sha256 → bodySha256.
 *  - Times: `Iso` = ISO-8601 UTC string ("2026-12-02T06:12:01Z" or with millis). `UnixSec` = seconds.
 *  - Addresses and signatures are base58 strings.
 *  - Token amounts: `*Raw` fields are integer strings in base units (exact, from chain); plain number fields
 *    are UI amounts (raw / 10^decimals) and are for display/thresholds only.
 *  - Percentages are 0–100 (`sharePct: 100` = the whole vault). Policy thresholds use the same scale.
 *  - "Quote side" = the SOL or USDC side of the pool. Decisions use chain-derived quote-side amounts.
 *  - Nothing in these files ever contains an API key, RPC URL path/query, or private key.
 */

/* ======================================================================
 * Primitives
 * ==================================================================== */

export type Iso = string;
export type UnixSec = number;
export type Base58 = string;
/** Lowercase hex sha256. */
export type Sha256Hex = string;
/** Run id: the scheduled UTC slot, minute precision, e.g. "2026-12-06T14:22". */
export type SlotId = string;

export type Dex = "pumpswap" | "meteora-damm-v2";
export type QuoteSymbol = "SOL" | "USDC";
export type Source = "coingecko" | "solana-rpc";
export type Severity = "NOTICE" | "WARNING" | "CRITICAL";
export const SEVERITY_ORDER: readonly Severity[] = ["NOTICE", "WARNING", "CRITICAL"] as const;

/* ======================================================================
 * Provenance and evidence
 * ==================================================================== */

/**
 * How a body was requested, with no secret in it.
 *  - coingecko: method "GET", `path` relative to /api/v3 (e.g. "/onchain/networks/solana/pools/X/liquidity_events"),
 *    `query` = query params (the key is a header, never a param, so it is never here).
 *  - solana-rpc: method = RPC method name ("getTransaction"), `rpcParams` = params array; `host` is the RPC host only.
 */
export interface RequestDescriptor {
  source: Source;
  host: string;
  method: string;
  path?: string;
  query?: Record<string, string>;
  rpcParams?: unknown[];
}

/** Provenance of one fetched body. `bodySha256` is over the FULL body text as received (before trimming). */
export interface Provenance {
  request: RequestDescriptor;
  fetchedAt: Iso;
  bodySha256: Sha256Hex;
}

/** What the API clients return (agent/lib/coingecko.ts, agent/lib/solana-rpc.ts). */
export interface Fetched<T> {
  data: T;
  provenance: Provenance;
  /** Full body text. Hash it to check `provenance.bodySha256`; trim it before storing. */
  bodyText: string;
}

/**
 * A stored response body (evidence/{sig}/*.json on the data branch, and every test fixture file).
 * `body` is the parsed full response (for RPC: the whole JSON-RPC envelope, so pointers start "/result/...").
 * Trimming only deletes subtrees or array tails, never moves anything, so JSON pointers computed against
 * the full body stay valid in `body` for every value that was kept.
 */
export interface StoredBody {
  schema: "tripwire.body.v1";
  /** Stable reference used by evidence rows, e.g. "evidence/<sig>/tx.json" or "fixtures/buffet-tx.json". */
  ref: string;
  request: RequestDescriptor;
  fetchedAt: Iso;
  bodySha256: Sha256Hex;
  /** Byte length of the full body (UTF-8). */
  bodyBytes: number;
  trimmed: boolean;
  /** What was removed, e.g. "meta.logMessages dropped". Null when not trimmed. */
  trimNote: string | null;
  /**
   * The parsed body (trimmed when `trimmed`). Re-serialised with sorted keys on disk, so it does NOT hash to
   * `bodySha256`; the receipt is checked against `bodyText` / `bodyTextGzipBase64` (see verifyStoredBody).
   */
  body: unknown;
  /** Untrimmed bodies: the exact response text; sha256(UTF-8 bodyText) === bodySha256. */
  bodyText?: string;
  /** Trimmed bodies: the full original response text, gzip + base64; sha256 of the gunzipped text === bodySha256. */
  bodyTextGzipBase64?: string;
}

export type EvidenceUnit =
  | "SOL"
  | "USDC"
  | "token" // base-token UI units; the row's `label` names the token
  | "lp-token"
  | "raw" // integer base units (string value)
  | "USD"
  | "pct" // 0–100
  | "ratio"
  | "count"
  | "slot"
  | "unix-s"
  | "iso"
  | "seconds"
  | "address"
  | "signature"
  | "bool"
  | "text";

/**
 * One displayed or decided-on value with its receipt. Every number on every surface renders from one of these.
 *  - observed rows: `source` is the API, `request`/`jsonPointer`/`fetchedAt`/`bodySha256`/`bodyRef` are set.
 *  - computed rows: `source` is "tripwire", `derivedFrom` lists input row ids and `formula` says how
 *    (e.g. "100 * (e3 - e4) / e3"); labelled "Tripwire computation, not a CoinGecko field" in the UI.
 */
export interface EvidenceRow {
  /** Unique within its EvidencePack: "e1", "e2", ... Templates reference it as {{e1}}. */
  id: string;
  /** Semantic key so code can find a row without knowing its id, e.g. "quoteVault.pre". See EvidenceKey. */
  key: EvidenceKey | string;
  label: string;
  value: number | string | boolean | null;
  unit: EvidenceUnit;
  kind: "observed" | "computed";
  source: Source | "tripwire";
  request: RequestDescriptor | null;
  /** RFC 6901 pointer into the stored body (`StoredBody.body`), e.g. "/result/meta/preTokenBalances/2/uiTokenAmount/amount". */
  jsonPointer: string | null;
  fetchedAt: Iso | null;
  bodySha256: Sha256Hex | null;
  /** `StoredBody.ref` of the body this row was read from. */
  bodyRef: string | null;
  derivedFrom?: string[];
  formula?: string;
}

/** Well-known evidence keys (modules may add more; keep names dotted and stable). */
export type EvidenceKey =
  | "event.volumeUsd" // CoinGecko volume_in_usd
  | "event.quoteAmount"
  | "event.baseAmount"
  | "event.quotePriceUsd"
  | "event.basePriceUsd"
  | "event.blockTimestamp"
  | "event.txFrom"
  | "tx.signer"
  | "tx.program"
  | "tx.slot"
  | "tx.blockTime"
  | "quoteVault.pre"
  | "quoteVault.post"
  | "baseVault.pre"
  | "baseVault.post"
  | "quoteRemoved"
  | "quoteRemovedUsd"
  | "baseRemoved"
  | "sharePct"
  | "disputeRatio"
  | "lp.burned"
  | "lp.supplyNow"
  | "lp.removerSharePct"
  | "pool.reportedReserveUsd"
  | "pool.priceUsd"
  | "quoteVault.now"
  | "baseVault.now"
  | "remover.soldBaseAmount"
  | "price.before"
  | "price.after"
  | "case.cumulativeSharePct"
  | "case.removalCount24h"
  | "case.totalQuoteRemovedUsd24h"
  | "refill.quoteAdded";

/** All receipts for one alert (or one aftermath). Stored at evidence/{sig}/pack.json; bodies beside it. */
export interface EvidencePack {
  schema: "tripwire.evidence.v1";
  /** Alert id (removal tx signature), or "{sig}-1h" / "{sig}-24h" for aftermath packs. */
  id: string;
  createdAt: Iso;
  rows: EvidenceRow[];
  /** Refs of the StoredBody files the rows point into. */
  bodies: string[];
}

/* ======================================================================
 * Universe
 * ==================================================================== */

export type InclusionReason =
  | { kind: "megafilter"; page: number; rank: number; reserveUsd: number | null; volume24hUsd: number | null; at: Iso }
  | { kind: "pinned"; note: string }
  /** Kept watched for `policy.scope.openCaseWatchHours` after dropping out of the megafilter. */
  | { kind: "open-case"; caseId: string; until: Iso };

/** How the pool came to exist (Day-1 finding; context only, never a decision input in v1). */
export type PoolOrigin =
  /** PumpSwap pool whose creator is a PDA (pump.fun migration); LP from migration is burned. */
  | "pumpfun-canonical"
  /** PumpSwap pool created by a wallet (creator is on-curve); the creator holds the LP. */
  | "pumpswap-user"
  /** DAMM v2 pool; creator read from the pool account. Liquidity is in position NFTs, not an LP mint. */
  | "damm-v2"
  | "unknown";

export interface Pool {
  address: Base58;
  dex: Dex;
  /** CoinGecko pool name, e.g. "BUFFET / SOL" (untrusted display text). */
  name: string;
  baseMint: Base58;
  quoteMint: Base58;
  quoteSymbol: QuoteSymbol;
  poolCreatedAt: Iso | null;
  /** Why the pool is watched; at least one entry. */
  inclusion: InclusionReason[];
  firstSeenAt: Iso;
  lastSeenInMegafilterAt: Iso | null;
  /** Filled lazily by the verifier from the pool account (PumpSwap creator offset 11; DAMM v2 see sources/rpc). */
  origin?: { kind: PoolOrigin; creator: Base58 | null; lpMint: Base58 | null } | null;
}

export interface OutOfScopePool {
  address: Base58;
  name: string;
  dex: string;
  reason: "quote-token" | "dex" | "invalid";
  quoteMint?: Base58;
}

export interface Universe {
  schema: "tripwire.universe.v1";
  builtAt: Iso;
  policyVersion: string;
  pools: Pool[];
  outOfScope: OutOfScopePool[];
  /** Provenance of each megafilter page used. */
  sources: Provenance[];
}

/* ======================================================================
 * Liquidity events (CoinGecko) — raw fields kept
 * ==================================================================== */

/** One `liquidity_events` row exactly as CoinGecko returns it. All amounts are decimal strings. */
export interface LiquidityEventRaw {
  block_number: number;
  tx_hash: Base58;
  tx_from_address: Base58;
  block_timestamp: Iso;
  kind: "add" | "remove";
  base_token_address: Base58;
  base_token_amount: string;
  quote_token_address: Base58;
  quote_token_amount: string;
  base_token_price_in_usd: string | null;
  quote_token_price_in_usd: string | null;
  volume_in_usd: string | null;
}

/** A liquidity event as the agent keeps it: the raw row plus where it came from, plus parsed numbers. */
export interface LiquidityEvent {
  /** CoinGecko JSON:API id, e.g. "solana_476463142_<sig>_30_1796191921" (one tx can yield several events). */
  id: string;
  pool: Base58;
  kind: "add" | "remove";
  raw: LiquidityEventRaw;
  provenance: Provenance;
  /** Pointer to this row in the stored body, e.g. "/data/3/attributes". */
  jsonPointer: string;
  bodyRef: string | null;
  /* Parsed convenience fields (all derivable from `raw`). */
  txSig: Base58;
  from: Base58;
  blockNumber: number;
  blockTimestamp: Iso;
  baseAmount: number;
  quoteAmount: number;
  basePriceUsd: number | null;
  quotePriceUsd: number | null;
  volumeUsd: number | null;
}

export type RemovalEvent = LiquidityEvent & { kind: "remove" };
export type AddEvent = LiquidityEvent & { kind: "add" };

/* ======================================================================
 * Verification (Solana getTransaction)
 * ==================================================================== */

export type VerificationStatus = "VERIFIED" | "PENDING" | "UNVERIFIED";

export type VerificationCheckId =
  | "tx-found"
  | "meta-err-null"
  | "signer-matches-tx-from"
  | "program-invoked"
  | "base-vault-delta"
  | "quote-vault-delta"
  | "block-time";

export interface VerificationCheck {
  id: VerificationCheckId;
  /** null = could not be evaluated (RPC error → PENDING). */
  pass: boolean | null;
  expected: string | null;
  actual: string | null;
  note?: string;
}

/** One pool vault's balance change in the removal tx (from meta.pre/postTokenBalances). */
export interface VaultDelta {
  account: Base58;
  /** Token-account owner: the PumpSwap pool address, or the DAMM v2 pool authority PDA. */
  owner: Base58;
  mint: Base58;
  decimals: number;
  accountIndex: number;
  preRaw: string;
  postRaw: string;
  /** preRaw - postRaw (positive = left the vault). */
  removedRaw: string;
  pre: number;
  post: number;
  removed: number;
  /** The CoinGecko event amount for this side (UI units). */
  eventAmount: number;
  /** |removed - eventAmount| / eventAmount. Must be ≤ policy.verification.vaultDeltaTolerance. */
  relDiff: number;
  /** (added by sources) Pointer into the getTransaction StoredBody to the pre amount (raw string); null = no pre entry (treated as 0). */
  prePointer?: string | null;
  /** (added by sources) Same for the post amount; null = no post entry (account closed, treated as 0). */
  postPointer?: string | null;
}

export interface LpContext {
  /** PumpSwap LP mint, or the DAMM v2 position NFT mint (then `kind` = "position-nft"). */
  kind: "lp-mint" | "position-nft" | "unknown";
  mint: Base58 | null;
  /** Remover's LP balance change in this tx (burned on withdraw). */
  burnedRaw: string | null;
  burned: number | null;
  removerLpPre: number | null;
  removerLpPost: number | null;
  /** getTokenSupply(lpMint) at evidence time (not at the tx), when known. */
  supplyNow: number | null;
  /** 100 * burned / (supplyNow + burned): remover's share of LP supply burned in this tx; null if unknown. */
  burnedSharePct: number | null;
}

export interface VerifiedRemoval {
  eventId: string;
  txSig: Base58;
  pool: Base58;
  dex: Dex;
  status: VerificationStatus;
  /** Human-readable reasons for PENDING/UNVERIFIED (empty when VERIFIED). */
  reasons: string[];
  checks: VerificationCheck[];
  signer: Base58 | null;
  /** Pool program found invoked in the tx (top-level or inner). */
  program: Base58 | null;
  slot: number | null;
  blockTime: UnixSec | null;
  /** blockTime - Date.parse(event.block_timestamp)/1000. */
  blockTimeDeltaSec: number | null;
  baseVault: VaultDelta | null;
  quoteVault: VaultDelta | null;
  quoteSymbol: QuoteSymbol;
  /** Quote-side amount removed, native units (SOL or USDC), from the vault delta. */
  quoteRemoved: number | null;
  /** The event's own quote_token_price_in_usd, used to convert. */
  quotePriceUsd: number | null;
  /** quoteRemoved * quotePriceUsd (Tripwire computation). */
  quoteRemovedUsd: number | null;
  /** 100 * (1 - quoteVault.post / quoteVault.pre): exact share of the pre-event quote vault removed. */
  sharePct: number | null;
  /** Same for the base vault. */
  baseSharePct: number | null;
  lp: LpContext | null;
  /** CoinGecko volume_in_usd for the event; summed over all events of the tx in this pool when there are several. */
  cgVolumeUsd: number | null;
  /** cgVolumeUsd / (2 * quoteRemovedUsd). D0 fires when > ratio or < 1/ratio. */
  disputeRatio: number | null;
  /** Provenance of the getTransaction body (null if the call failed). */
  txProvenance: Provenance | null;
  txBodyRef: string | null;
  /** Error message for PENDING (RPC failure / tx not yet available). */
  rpcError: string | null;
  verifiedAt: Iso;
  /** (added by sources) JSON pointers into the getTransaction StoredBody for evidence rows; null when absent. */
  pointers?: TxPointers | null;
}

/* ======================================================================
 * Remover activity (R4)
 * ==================================================================== */

export interface RemoverSell {
  txSig: Base58;
  at: Iso;
  baseSold: number;
  quoteReceived: number | null;
  volumeUsd: number | null;
}

export interface RemoverActivity {
  /** "n/a" when no source covers the window: never treated as not_sold. */
  status: "sold" | "not_sold" | "n/a";
  source: "coingecko-trades" | "rpc-signatures" | null;
  /** The window checked, minutes after the removal (policy R4.windowMin). */
  windowMin: number;
  /** Why n/a, e.g. "window too short: oldest trade is after the event", "fetch failed: 429". */
  reason: string | null;
  sells: RemoverSell[];
  firstSellAt: Iso | null;
  provenance: Provenance[];
}

/* ======================================================================
 * Observations → decide()
 * ==================================================================== */

/** One removal as presented to decide(). Only VERIFIED ones can fire rules; others are carried for logging. */
export interface RemovalObservation {
  event: RemovalEvent;
  verification: VerifiedRemoval;
  removerActivity: RemoverActivity | null;
  /** First sight of the pool backfilled 24h: such alerts are labelled "backfilled". */
  backfilled: boolean;
  /** Evidence for this removal (ids referenced by findings). Null when not VERIFIED (no evidence pass). */
  evidence: EvidencePack | null;
  /** Pool/remover context (Day-1 classification). Context only; decide() reads it solely for policy exclusions. */
  context?: RemovalContext;
}

export interface PoolObservation {
  pool: Base58;
  status: "scanned" | "skipped";
  /** e.g. "429", "budget cap", "circuit breaker", "timeout". */
  skipReason: string | null;
  removalsSeen: number;
  addsSeen: number;
}

/** Everything decide() needs. Time is data: decide() never reads the clock. */
export interface Observations {
  slot: SlotId;
  /** The run's logical "now" (scheduled slot time for scheduled runs). */
  now: Iso;
  pools: PoolObservation[];
  removals: RemovalObservation[];
  /** Adds seen this run (for pools with open cases): R5 refill input. */
  adds: AddEvent[];
  /**
   * (added by the runner) The free pre-check that decided which active-case pools got a CoinGecko add scan this
   * run (each pool's quote vault read on Solana and compared with its last reading). decide() never reads it; it
   * is stored with the run's inputs so a replay shows why a pool's adds were or were not read.
   */
  addGate?: AddGateRecord;
  /**
   * (added by the runner) The quiet gate: which kept-on-watch pools (open case only, not in the megafilter list)
   * got a CoinGecko removal scan this run, from their vaults read on Solana. decide() never reads it. See
   * agent/remove-gate.ts.
   */
  removeGate?: RemoveGateRecord;
}

/** Why a kept-on-watch pool did (or did not) get a CoinGecko removal scan this run. See agent/remove-gate.ts. */
export type RemoveGateReason =
  /** The previous run rolled the pool over or held its cursor: its scan is owed. */
  | "owed"
  /** No vault account known for the pool. */
  | "no-vault"
  /** A vault balance could not be read this run (RPC error). */
  | "no-reading"
  /** No reading from the last scan to compare with. */
  | "no-baseline"
  /** A vault balance differs from the baseline reading: something happened in the pool. */
  | "changed"
  /** The vaults equal the baseline, but no later scan has confirmed it yet (CoinGecko indexing lag). */
  | "unconfirmed"
  /** Never scanned, or the last real removal scan is QUIET_RESCAN_MAX_HOURS old: always scanned. (Before 4 Dec: QUIET_RESCAN_HOURS.) */
  | "stale"
  /** The last real removal scan is QUIET_RESCAN_HOURS old: a top-up, scanned last and only with spare budget. */
  | "due"
  /** With "due": the budget did not reach this top-up; the pool counted as quiet this run. */
  | "deferred"
  /** Both vaults hold exactly the amounts of a confirmed baseline: no removal since that reading; no call made. */
  | "unchanged";

export interface RemoveGateCheck {
  pool: Base58;
  quoteVault: Base58 | null;
  baseVault: Base58 | null;
  /** Raw balances read just before the last complete scan, and when. */
  baselineQuoteRaw: string | null;
  baselineBaseRaw: string | null;
  baselineAt: Iso | null;
  /** Raw balances read this run. */
  quoteNowRaw: string | null;
  baseNowRaw: string | null;
  lastScannedAt: Iso | null;
  decision: "scan" | "skip";
  reasons: RemoveGateReason[];
}

export interface RemoveGateRecord {
  /** Provenance of the getMultipleAccounts reads (one per 100 vaults). */
  reads: Provenance[];
  readSlot: number | null;
  checks: RemoveGateCheck[];
}

/** Why an active-case pool did (or did not) get a CoinGecko add scan this run. See agent/add-gate.ts. */
export type AddGateReason =
  /** The quote vault grew since the last reading (or since the newest removal): an add is possible. */
  | "grew"
  /** This run's removal scan saw removals in the pool, which could hide an add in the vault balance. */
  | "removal-this-run"
  /** No quote vault account known for the pool. */
  | "no-vault"
  /** The vault balance could not be read this run (RPC error). */
  | "no-reading"
  /** No earlier balance to compare with. */
  | "no-baseline"
  /** The last real add scan is older than ADD_RESCAN_HOURS (bounds any add hidden by sells in the same window). */
  | "stale"
  /** The vault did not grow: no add can have raised it since the last reading; the CoinGecko call is saved. */
  | "not-grown"
  /**
   * The vault grew by less than ADD_MIN_GROWTH_PCT of the quote side removed in the case's episode (dust trades):
   * no add that could matter to R5 fits in it. The baseline is kept, so small growth adds up across runs.
   */
  | "small-growth";

export interface AddGateCheck {
  pool: Base58;
  caseIds: string[];
  quoteVault: Base58 | null;
  /** Earlier balance (raw base units) and where it came from: the last gate reading or the newest removal's post balance. */
  baselineRaw: string | null;
  baselineFrom: "gate" | "removal" | null;
  baselineAt: Iso | null;
  /** Balance read this run (raw base units). */
  nowRaw: string | null;
  /** Growth (raw) the vault must exceed over the baseline to need a scan. */
  minGrowthRaw: string;
  decision: "scan" | "skip";
  reasons: AddGateReason[];
  /** What happened: scanned, skipped by the gate, deferred (budget), or the scan failed. */
  outcome: "scanned" | "skipped" | "deferred" | "scan-failed";
}

export interface AddGateRecord {
  /** Provenance of the getMultipleAccounts reads (one per 100 vaults). */
  reads: Provenance[];
  /** Slot of the reading (context.slot), when read. */
  readSlot: number | null;
  checks: AddGateCheck[];
}

/* ======================================================================
 * Policy (policy.v1.json)
 * ==================================================================== */

export type RuleId = "V" | "D0" | "R1" | "R2" | "R3" | "R4" | "R5";

export interface PolicyExclusion {
  id: string;
  description: string;
  /** Simple field match on the removal; all listed fields must match for the exclusion to apply. */
  match: Partial<{ poolOrigin: PoolOrigin; dex: Dex; removerIsPoolCreator: boolean }>;
}

export interface Policy {
  version: string; // "v1"
  publishedAt: Iso;
  description: string;
  scope: {
    dexes: Dex[];
    quoteMints: Record<QuoteSymbol, Base58>;
    universe: { reserveUsdMin: number; volume24hUsdMin: number; pages: number; sort: string; refreshMinutes: number };
    /** liquidity_events volume_in_usd_greater_than. */
    minEventVolumeUsd: number;
    backfillHours: number;
    openCaseWatchHours: number;
  };
  verification: {
    programs: Record<Dex, Base58>;
    /** Max |vault delta - event amount| / event amount (0.005 = 0.5%). */
    vaultDeltaTolerance: number;
    blockTimeToleranceSec: number;
    /** PENDING retries before giving up (stays PENDING, logged). */
    maxPendingRuns: number;
  };
  rules: {
    D0: { ratio: number };
    R1: { minQuoteUsd: number; minSharePct: number; severity: Severity };
    R2: { singleTxSharePct: number; cumulativeSharePct: number; windowHours: number; severity: Severity };
    R3: { minRemovals: number; windowHours: number; minTotalQuoteUsd: number; raiseLevels: number };
    R4: { windowMin: number; raiseLevels: number };
    R5: { refillSharePct: number; lowerLevels: number };
  };
  exclusions: PolicyExclusion[];
  /** Plain-text reasons for thresholds and exclusions, keyed by rule id / topic (shown on /policy). */
  rationale?: Record<string, string>;
  cases: {
    /** No re-alert at the same severity within this many hours. */
    realertCooldownHours: number;
    /** A case with no activity for this long is closed. */
    closeAfterHours: number;
  };
  budget: {
    maxCoinGeckoCallsPerRun: number;
    coingeckoPerSecond: number;
    rpcPerSecond: number;
    /** Run ends DEGRADED above this CoinGecko error share (0.3 = 30%). */
    circuitBreakerErrorRate: number;
  };
}

/* ======================================================================
 * Findings and cases
 * ==================================================================== */

export interface RuleHit {
  rule: RuleId;
  /** trigger = sets base severity (R1/R2); raise/lower = adjusts (R3/R4/R5); flag = D0; gate = V. */
  effect: "gate" | "flag" | "trigger" | "raise" | "lower";
  /** The rule's inputs and thresholds, as shown on the alert page ("Tripwire computation"). */
  inputs: Record<string, number | string | boolean | null>;
  evidenceIds: string[];
}

export interface Finding {
  /** Removal findings: the removal tx signature (= alert id). Refill findings: "{caseId}:refill:{addTxSig}". */
  id: string;
  type: "removal" | "refill" | "unverified";
  slot: SlotId;
  pool: Base58;
  remover: Base58;
  caseId: string;
  txSig: Base58;
  rulesFired: RuleId[];
  hits: RuleHit[];
  /** Final severity after raises/lowers; null when no trigger rule fired. */
  severity: Severity | null;
  disputed: boolean;
  backfilled: boolean;
  /** True when ACT must write an alert and fan it out. False: logged only. */
  alert: boolean;
  /** Why alert=false when a trigger fired, e.g. "cooldown", "exclusion:<id>"; or "below thresholds", "UNVERIFIED". */
  suppressedReason: string | null;
  /** Case transition caused by this finding, if any. */
  caseTransition: { from: CaseState | null; to: CaseState } | null;
  /** Union of all hits' evidence ids. */
  evidenceIds: string[];
  policyVersion: string;
  /**
   * Rows decide() derived itself ("Tripwire computation", ids "d1", "d2", ...; or observed rows rebuilt from an
   * AddEvent's provenance). ACT appends them to this finding's EvidencePack. `derivedFrom` may reference rows of
   * earlier packs as "{packId}#{rowId}".
   */
  computedEvidence?: EvidenceRow[];
  /** Rules that could not be evaluated ("n/a, not counted"), with why. Never treated as "did not happen". */
  notEvaluated?: NotEvaluated[];
}

export type CaseState = "open" | "escalated" | "refilled" | "closed";

export interface CaseRemoval {
  txSig: Base58;
  at: Iso;
  quoteRemoved: number;
  quoteRemovedUsd: number | null;
  sharePct: number | null;
  /** Pre-event quote vault (for cumulative share). */
  quoteVaultPre: number;
  /** Evidence key → "{packId}#{rowId}" for this removal's rows (lets later findings cite them). */
  evidenceRefs?: Record<string, string>;
}

export interface CaseRefill {
  txSig: Base58;
  at: Iso;
  quoteAdded: number;
  /** Observed row (CoinGecko add event quote amount) kept so later R5 findings can re-cite it. */
  evidence?: EvidenceRow | null;
}

export interface Case {
  /** sha256(`${pool}:${remover}`) hex, first 16 chars. See caseId(). */
  id: string;
  pool: Base58;
  remover: Base58;
  state: CaseState;
  severity: Severity | null;
  openedAt: Iso;
  updatedAt: Iso;
  lastAlertAt: Iso | null;
  lastAlertSeverity: Severity | null;
  /** No re-alert at <= lastAlertSeverity before this time. */
  cooldownUntil: Iso | null;
  /** Pool stays in the universe until this time (openCaseWatchHours after last activity). */
  watchUntil: Iso;
  removals: CaseRemoval[];
  refills: CaseRefill[];
  history: Array<{ at: Iso; from: CaseState | null; to: CaseState; reason: string; findingId: string }>;
  /** Event time of the first removal of the current episode (R5 compares adds after it with removals since it). */
  episodeStartAt?: Iso | null;
}

/* ======================================================================
 * decide()
 * ==================================================================== */

/** The part of State that decide() reads and returns. Cursors/outbox/chain are owned by ACT, not decide(). */
export interface DecideState {
  cases: Record<string, Case>;
  /** Tx signatures decided without a case (UNVERIFIED, excluded): keeps decide() idempotent. ACT persists it. */
  seen?: Record<Base58, SeenTx>;
}

export interface DecideResult {
  findings: Finding[];
  stateNext: DecideState;
}

/** Pure: no network, no clock, no randomness. Same inputs → byte-identical output (replay depends on it). */
export type DecideFn = (prev: DecideState, obs: Observations, policy: Policy) => DecideResult;

/* ======================================================================
 * Text (templates / narrator)
 * ==================================================================== */

export interface RenderedText {
  templateId: string;
  /** Template text with {{eN}} slots (what the number-lock test checks). */
  source: string;
  /** Slots filled from evidence rows. */
  text: string;
  narrator: "template" | "deepseek";
  /** When the narrator was tried and rejected, why (e.g. "number-lock: stray digit"). */
  narratorRejected?: string | null;
  /** Evidence ids filled into `text`, in first-use order (added by render; optional for older files). */
  evidenceIds?: string[];
  /** EvidencePack.id the slots refer to. */
  packId?: string;
  /** Model used when the narrator was tried (e.g. "deepseek-flash"); null/absent when not tried. */
  model?: string | null;
}

/* ======================================================================
 * Files on the data branch
 * ==================================================================== */

export const ATTRIBUTION_TEXT = "Data by CoinGecko API" as const;

export type RunStatus = "OK" | "DEGRADED" | "FAILED";
export type AnchorStatus = "anchored" | "pending" | "not-configured" | "failed";

export interface CallStats {
  count: number;
  errors: number;
  status429: number;
}

/** runs/YYYY-MM-DD/HHMM.json */
export interface RunFile {
  schema: "tripwire.run.v1";
  slot: SlotId;
  scheduledAt: Iso;
  startedAt: Iso;
  finishedAt: Iso;
  durationMs: number;
  trigger: "schedule" | "dispatch" | "local" | "fixtures";
  status: RunStatus;
  statusReasons: string[];
  policyVersion: string;
  /** Git commit of the agent code that ran. */
  agentCommit: string | null;
  calls: {
    coingecko: { total: number; byEndpoint: Record<string, CallStats>; capped: boolean };
    rpc: { total: number; byMethod: Record<string, CallStats> };
  };
  pools: {
    universeSize: number;
    scanned: number;
    skipped: Array<{ pool: Base58; reason: string }>;
    /** Pools not reached this run because of the call cap (picked up first next run). */
    rollover: Base58[];
    /**
     * Kept-on-watch pools whose two vaults, read on Solana, held exactly the amounts of a reading that a later
     * CoinGecko scan confirmed: no removal since then, so no CoinGecko call was made. Absent before the quiet gate.
     */
    quiet?: Base58[];
  };
  /** Stored decide() inputs for `pnpm replay` (path relative to DATA_DIR) and their hash. */
  inputs: { observationsRef: string; observationsSha256: Sha256Hex; prevStateRef: string; prevStateSha256: Sha256Hex };
  findings: Finding[];
  alerts: Base58[];
  unverified: Array<{ txSig: Base58; pool: Base58; reasons: string[] }>;
  pending: Array<{ txSig: Base58; pool: Base58; reason: string }>;
  errors: Array<{ stage: string; pool?: Base58; message: string }>;
  /** Measured detection latency: CoinGecko block_timestamp → alert commit. */
  latency: Array<{ txSig: Base58; blockTimestamp: Iso; committedAt: Iso; seconds: number }>;
  /** Hash of the previous run file in the chain (null for the first run). */
  prevHash: Sha256Hex | null;
  /** sha256(canonicalJson(run without `hash`, `memoSig`, `anchor`)). See canonicalJson in act/store. */
  hash: Sha256Hex;
  memoSig: Base58 | null;
  anchor: {
    status: AnchorStatus;
    /** "tripwire v1|{slot}|{hash}|alerts:{n}" */
    memo: string | null;
    attempts: number;
    lastError: string | null;
  };
  attribution: typeof ATTRIBUTION_TEXT;
  /** (added by the runner) 1 for the first run of a slot; 2, 3, ... for re-runs of the same slot. */
  attempt?: number;
  /** (added by the runner) Earlier attempts of this slot, archived unchanged (their hashes stay valid). */
  rerunOf?: RunAttemptRef[];
  /** (added by the runner) sha256(canonicalJson(decide().stateNext)): replay checks the next state too. */
  decideStateNextSha256?: Sha256Hex;
  /** (added by the runner) Aftermath files written by this run. */
  aftermath?: string[];
  /** (added by the runner) Daily digest written by this run (once per UTC day). */
  digestRef?: string | null;
  /** (added by the runner) Counts for /runs. */
  stats?: RunStats;
  /** (added by the runner) Informational notes that do not change the status (e.g. fixtures-mode skips). */
  notes?: string[];
}

/** alerts/{sig}.json — written once, never edited. */
export interface AlertFile {
  schema: "tripwire.alert.v1";
  /** = removal tx signature. */
  id: Base58;
  slot: SlotId;
  createdAt: Iso;
  pool: Pick<Pool, "address" | "dex" | "name" | "baseMint" | "quoteMint" | "quoteSymbol" | "poolCreatedAt" | "origin">;
  remover: Base58;
  caseId: string;
  severity: Severity;
  rulesFired: RuleId[];
  hits: RuleHit[];
  disputed: boolean;
  backfilled: boolean;
  event: RemovalEvent;
  verification: VerifiedRemoval;
  removerActivity: RemoverActivity | null;
  /** Reported (CoinGecko) vs onchain now, both with evidence ids. */
  poolNow: { reportedReserveUsdEvidenceId: string | null; quoteVaultNowEvidenceId: string | null; baseVaultNowEvidenceId: string | null };
  evidence: EvidencePack;
  text: {
    headline: RenderedText;
    body: RenderedText;
    /** (added by the runner) The template body when `body` was narrated (both pass the number lock). */
    bodyTemplate?: RenderedText;
  };
  policyVersion: string;
  /** Hash of this file's canonical JSON without `hash` (anchored via the run memo). */
  hash: Sha256Hex;
  attribution: typeof ATTRIBUTION_TEXT;
}

/** aftermath/{sig}-{1h|24h}.json — a separate record; the alert is never edited. */
export interface AftermathFile {
  schema: "tripwire.aftermath.v1";
  alertId: Base58;
  horizon: "1h" | "24h";
  dueAt: Iso;
  observedAt: Iso;
  slot: SlotId;
  status: "ok" | "partial" | "n/a";
  reasons: string[];
  /** Evidence ids into `evidence` for: vault balances now, reported reserve, price change, refills. */
  values: {
    quoteVaultNow: string | null;
    baseVaultNow: string | null;
    reportedReserveUsd: string | null;
    priceChangePct: string | null;
    refillQuoteAdded: string | null;
    /** (1 h records from 9 Dec 2026) The remover's trading record from CoinGecko wallet PnL. Absent in older records. */
    remover?: {
      tokens: string | null;
      realizedUsd: string | null;
      tokenBuys: string | null;
      tokenSells: string | null;
      tokenBoughtUsd: string | null;
      tokenSoldUsd: string | null;
      tokenRealizedUsd: string | null;
    };
  };
  refills: AddEvent[];
  evidence: EvidencePack;
  attribution: typeof ATTRIBUTION_TEXT;
}

export type OutboxChannel = "feed" | "discord" | "telegram";

/** state/outbox.json entries: write-ahead, `pending → sent`, so a crash never double-posts. */
export interface OutboxItem {
  /** `${channel}:${alertId}` (or `${channel}:${findingId}` for refills/escalations). */
  id: string;
  channel: OutboxChannel;
  alertId: string;
  slot: SlotId;
  state: "pending" | "sent" | "failed";
  attempts: number;
  createdAt: Iso;
  sentAt: Iso | null;
  lastError: string | null;
  /** Channel payload as sent (must include the attribution line). */
  payload: unknown;
}

export interface PoolCursor {
  /** Newest removal tx_hash already processed for this pool. */
  lastRemoveTxSig: Base58 | null;
  lastRemoveAt: Iso | null;
  lastAddTxSig: Base58 | null;
  lastAddAt: Iso | null;
  /** First time this pool was scanned (its first scan backfills policy.scope.backfillHours). */
  firstScannedAt: Iso;
  /** (added by the runner) Last run that read this pool's add events (R5); least recent is read first. */
  lastAddCheckedAt?: Iso;
  /**
   * (added by the runner) Last run whose removal scan of this pool was complete. A pool coming back after a
   * gap (out of the universe, or not scanned for a while) is scanned like a first sight: bounded to the
   * backfill window and its findings labelled "backfilled".
   */
  lastScannedAt?: Iso;
  /** (added by the runner) Set when the last removal scan hit the page limit; the cursor was held, not advanced. */
  incompleteSince?: Iso;
  /** (added by the runner) Last run that actually called CoinGecko for this pool's add events (complete scan). */
  lastAddScannedAt?: Iso;
  /** (added by the runner) Quote vault balance at the last add check (scan or gate skip): the add gate's baseline. */
  addGate?: { account: Base58; amountRaw: string; at: Iso };
  /** (added by the runner) Vault readings taken just before the last complete removal scan: the quiet gate's baseline. */
  removeGate?: { quote: { account: Base58; amountRaw: string }; base: { account: Base58; amountRaw: string } | null; at: Iso; confirmedAt?: Iso };
  /**
   * (added by the runner) Last run whose quiet gate found both vaults unchanged since the last complete scan: the
   * pool was effectively watched up to then (no removal can have happened), so it does not count as a gap.
   */
  lastQuietAt?: Iso;
}

export interface PendingVerification {
  txSig: Base58;
  pool: Base58;
  eventId: string;
  firstSeenAt: Iso;
  attempts: number;
  lastError: string;
  /** The event, kept so the retry needs no CoinGecko call. */
  event: RemovalEvent;
  /** (added by the runner) The event was found by a first-sight backfill. */
  backfilled?: boolean;
  /** (added by the runner) Pool metadata, so the retry works after the pool leaves the universe. */
  poolMeta?: Pick<Pool, "address" | "dex" | "name" | "baseMint" | "quoteMint" | "quoteSymbol" | "poolCreatedAt">;
  /** (added by the runner) Every event of this tx in this pool (first = `event`) when there are several. */
  sameTxEvents?: RemovalEvent[];
}

export interface ChainHead {
  slot: SlotId;
  hash: Sha256Hex;
  memoSig: Base58 | null;
  anchorStatus: AnchorStatus;
  updatedAt: Iso;
}

/** state/*.json + chain/head.json, loaded at run start and committed at run end. */
export interface State {
  schema: "tripwire.state.v1";
  universe: Universe | null;
  /** Keyed by pool address. Advanced only after the run's commit. */
  cursors: Record<Base58, PoolCursor>;
  cases: Record<string, Case>;
  /** decide()'s ledger of caseless tx signatures (DecideResult.stateNext.seen). Persist it with `cases`. */
  seen?: Record<Base58, SeenTx>;
  outbox: OutboxItem[];
  pending: PendingVerification[];
  /** Run slots whose memo is still to be sent. */
  anchorPending: SlotId[];
  chainHead: ChainHead | null;
}

/* ======================================================================
 * Public API shapes
 * ==================================================================== */

/** GET /api/check/{mint} */
export interface CheckResponse {
  mint: Base58;
  pools: Base58[];
  removals24h: Array<{ sig: Base58; pool: Base58; sharePct: number | null; quoteRemoved: number | null; quoteSymbol: QuoteSymbol; verified: boolean; severity: Severity | null }>;
  openCases: Array<{ id: string; pool: Base58; state: CaseState; severity: Severity | null }>;
  policyVersion: string;
  evidenceUrls: string[];
  asOfSlot: SlotId | null;
  attribution: typeof ATTRIBUTION_TEXT;
}

/* ======================================================================
 * decide() additions (policy module)
 * ==================================================================== */

/** Context facts about a removal (Day-1 classification). Recorded as evidence; only policy exclusions read them. */
export interface RemovalContext {
  poolOrigin: PoolOrigin;
  poolCreator: Base58 | null;
  /** null when the pool creator is unknown. */
  removerIsPoolCreator: boolean | null;
}

/** A rule that could not be evaluated for a finding ("n/a, not counted"). */
export interface NotEvaluated {
  rule: RuleId;
  reason: string;
}

/** One caseless tx signature decide() has already produced a finding for (see DecideState.seen). */
export interface SeenTx {
  /** Observations.now of the run that first decided it (retention is measured from here). */
  at: Iso;
  outcome: "unverified" | "excluded";
  pool: Base58;
  findingId: string;
}

/* ======================================================================
 * Sources additions (sources module)
 * ==================================================================== */

/** JSON pointers into a getTransaction StoredBody (RPC envelope, so they start "/result/..."). */
export interface TxPointers {
  slot: string;
  blockTime: string;
  /** accountKeys entry of the signer that matched tx_from_address (…/pubkey); null when none matched. */
  signer: string | null;
  /** First instruction (top-level or inner) invoking the pool program (…/programId); null when not invoked. */
  program: string | null;
  metaErr: string;
}

/* ======================================================================
 * Runner additions (integration)
 * ==================================================================== */

/** An earlier attempt of a slot, archived at `ref` (runs/YYYY-MM-DD/HHMM.r{attempt}.json). */
export interface RunAttemptRef {
  attempt: number;
  ref: string;
  hash: Sha256Hex;
  startedAt: Iso;
  alerts: Base58[];
  memoSig: Base58 | null;
}

/** Per-run counts (RunFile.stats). */
export interface RunStats {
  /** liquidity_events rows (kind=remove) newer than the cursors. */
  removalEventsSeen: number;
  /** Distinct removal transactions among them. */
  removalTxs: number;
  /** Removal transactions already decided earlier (in a case, the seen ledger, or pending). */
  alreadyKnown: number;
  /** PENDING verifications retried from earlier runs. */
  pendingRetried: number;
  verified: number;
  unverified: number;
  pending: number;
  addsSeen: number;
  /** (added with the add gate) Active-case pools whose quote vault was read; skipped = vault did not grow (no CoinGecko call). */
  addGateChecked?: number;
  addGateSkipped?: number;
  addScans?: number;
  addScansDeferred?: number;
  findings: number;
  findingsBySeverity: Record<Severity | "none", number>;
  alerts: number;
  alertsNew: number;
  narrated: number;
  outboxEnqueued: number;
}

/** digests/YYYY-MM-DD.json: the daily digest (once per UTC day), template and narrated text. */
export interface DigestFile {
  schema: "tripwire.digest.v1";
  day: string;
  createdAt: Iso;
  slot: SlotId;
  windowStart: Iso;
  windowEnd: Iso;
  evidence: EvidencePack;
  /**
   * The published text: always the template (counts and summaries are stated by code, never by a model).
   * Files written before 3 Dec fixes may hold a narrated text here.
   */
  text: RenderedText;
  /** The template text (always present; equal to `text`). */
  template: RenderedText;
  /**
   * Optional secondary narration (DeepSeek, number-locked and wording-gated), never shown in place of `text`.
   * Null when no narrator is configured or the narration was rejected (`narrationRejected` says why).
   */
  narration?: RenderedText | null;
  narrationRejected?: string | null;
  attribution: typeof ATTRIBUTION_TEXT;
}
