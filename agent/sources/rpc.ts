/**
 * Solana RPC source: a paced (< 5 req/s), retrying, counted wrapper over agent/lib/solana-rpc.ts, plus the
 * removal verifier (spec section 3 VERIFY) and the onchain context readers used by EVIDENCE.
 *
 * verifyRemoval(event, tx) is PURE (no network, no clock): all checks below must hold for VERIFIED.
 *  1. meta.err == null
 *  2. a signer equals the event's tx_from_address
 *  3. the pool's program (PumpSwap or DAMM v2) is invoked, top-level or inner
 *  4. two token accounts NOT owned by the remover, holding the event's base and quote mints, decreased by the
 *     event's amounts within 0.5%. They are the pool vaults; their pre balances are the exact pre-event reserves.
 *     Vaults are matched by MINT and owner, never by the program's base/quote role (BUFFET's PumpSwap pool has
 *     base_mint = WSOL). A token-balance entry missing from pre or post counts as 0 (accounts created or
 *     closed inside the tx, e.g. the remover's temporary WSOL account). WSOL is compared on token amounts,
 *     never lamports (lamports include rent). The native-SOL placeholder mint is normalised to WSOL.
 *  5. |blockTime - block_timestamp| ≤ 120 s
 * Outcomes: RPC error / tx not yet available / a check that could not be evaluated → PENDING (retry next run);
 * any failed check → UNVERIFIED (each failed check keeps both the expected and the actual value); else VERIFIED.
 */
import { PublicKey } from "@solana/web3.js";
import { CallCounter } from "../lib/coingecko";
import { HttpError, sleep } from "../lib/http";
import { PUBLIC_RPC, RpcError, SolanaRpcClient, rpcHost, rpcUrl, type ParsedTransaction, type SignatureInfo, type TokenBalance, type UiTokenAmount } from "../lib/solana-rpc";
import { DAMM_V2_POOL_AUTHORITY, LAYOUT, PROGRAMS } from "../constants";
import type {
  Base58,
  Dex,
  Fetched,
  Iso,
  LpContext,
  PoolOrigin,
  Provenance,
  QuoteSymbol,
  RemovalEvent,
  RequestDescriptor,
  TxPointers,
  VaultDelta,
  VerificationCheck,
  VerificationStatus,
  VerifiedRemoval,
} from "../types";
import { normalizeMint, quoteSymbolForMint } from "./mints";
import { ptr } from "./stored";

export type { ParsedTransaction, SignatureInfo, TokenBalance, UiTokenAmount };
export { PUBLIC_RPC };

/* ======================================================================
 * Transport and source
 * ==================================================================== */

/** Anything that can make a JSON-RPC call. `SolanaRpcClient` (live) and the fixture transport satisfy it. */
export interface RpcTransport {
  /** Host for request descriptors (never a path/query). */
  host?: string;
  call<T>(method: string, params: unknown[]): Promise<Fetched<T>>;
}

export type RpcOutcome<T> =
  | { status: "OK"; method: string; fetched: Fetched<T> }
  | { status: "ERROR"; method: string; request: RequestDescriptor; reason: string; code: number | null; httpStatus: number | null };

/** JSON-RPC error codes worth retrying (node behind, block/slot not yet available, internal, rate limit). */
const TRANSIENT_RPC_CODES = new Set([-32004, -32005, -32014, -32016, -32603, -32429, 429]);

export interface SolanaRpcSourceOpts {
  transport?: RpcTransport;
  /** RPC URL for the live transport (default SOLANA_RPC_URL or the public mainnet endpoint). */
  url?: string;
  /** Requests per second for the live transport (clamped below 5). Default 4. */
  perSecond?: number;
  /** Extra attempts on transient JSON-RPC errors (HTTP 429/5xx are already retried twice in lib/http). Default 2. */
  retries?: number;
  /** Base backoff for those retries (ms). Default 500. */
  retryBaseMs?: number;
}

export class SolanaRpcSource {
  readonly counter = new CallCounter();
  readonly host: string;
  private readonly transport: RpcTransport;
  private readonly retries: number;
  private readonly retryBaseMs: number;

  constructor(opts: SolanaRpcSourceOpts = {}) {
    const url = opts.url ?? rpcUrl();
    const perSecond = Math.min(opts.perSecond ?? 4, 4.9);
    this.transport = opts.transport ?? new SolanaRpcClient({ url, perSecond });
    this.host = opts.transport ? (opts.transport.host ?? "custom") : rpcHost(url);
    this.retries = opts.retries ?? 2;
    this.retryBaseMs = opts.retryBaseMs ?? 500;
  }

  stats() {
    return { total: this.counter.total, errors: this.counter.errors, byMethod: this.counter.byEndpoint };
  }

  /** One JSON-RPC call with accounting. Never throws for RPC/HTTP errors. */
  async call<T>(method: string, params: unknown[]): Promise<RpcOutcome<T>> {
    const request: RequestDescriptor = { source: "solana-rpc", host: this.host, method, rpcParams: params };
    let last: { reason: string; code: number | null; httpStatus: number | null } = { reason: "unknown", code: null, httpStatus: null };
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        const fetched = await this.transport.call<T>(method, params);
        this.counter.record(method, true, 200);
        return { status: "OK", method, fetched };
      } catch (e) {
        const httpStatus = e instanceof HttpError ? e.status : typeof (e as { status?: unknown }).status === "number" ? (e as { status: number }).status : null;
        const code = e instanceof RpcError ? e.code : null;
        this.counter.record(method, false, httpStatus ?? (code === 429 || code === -32429 ? 429 : undefined));
        last = { reason: rpcReason(e, httpStatus, code), code, httpStatus };
        const transient = code !== null && TRANSIENT_RPC_CODES.has(code);
        if (!transient || attempt === this.retries) break;
        await sleep(this.retryBaseMs * 2 ** attempt + Math.random() * this.retryBaseMs * 0.5);
      }
    }
    return { status: "ERROR", method, request, ...last };
  }

  /** jsonParsed, maxSupportedTransactionVersion 1 (v0 and v1 transactions; legacy is always returned). `data: null` = the node does not have the tx (yet). */
  getTransaction(sig: Base58) {
    return this.call<ParsedTransaction | null>("getTransaction", [sig, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "confirmed" }]);
  }

  /** Onchain balance of a vault now. */
  getTokenAccountBalance(account: Base58) {
    return this.call<{ context: { slot: number }; value: UiTokenAmount }>("getTokenAccountBalance", [account, { commitment: "confirmed" }]);
  }

  /** LP mint supply now. */
  getTokenSupply(mint: Base58) {
    return this.call<{ context: { slot: number }; value: UiTokenAmount }>("getTokenSupply", [mint, { commitment: "confirmed" }]);
  }

  /** Newest first. With `until` = the removal tx, only signatures after the removal are returned. */
  getSignaturesForAddress(address: Base58, p: { limit?: number; before?: Base58; until?: Base58 } = {}) {
    const cfg: Record<string, unknown> = { limit: p.limit ?? 20, commitment: "confirmed" };
    if (p.before) cfg.before = p.before;
    if (p.until) cfg.until = p.until;
    return this.call<SignatureInfo[]>("getSignaturesForAddress", [address, cfg]);
  }

  /** Raw account data (base64), for pool-origin classification. */
  getAccountInfo(address: Base58) {
    return this.call<{ context: { slot: number }; value: { data: [string, string]; owner: string; lamports: number } | null }>("getAccountInfo", [
      address,
      { encoding: "base64", commitment: "confirmed" },
    ]);
  }
}

function rpcReason(e: unknown, httpStatus: number | null, code: number | null): string {
  if (e instanceof HttpError) return httpStatus === 429 ? "429" : `http ${httpStatus}`;
  if (code !== null) return `rpc ${code}: ${(e as Error).message.replace(/^RPC \w+: /, "").slice(0, 160)}`;
  const name = (e as { name?: string })?.name;
  if (name === "AbortError" || name === "TimeoutError") return "timeout";
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/https?:\/\/\S+/g, "<url>").slice(0, 200);
}

/* ======================================================================
 * Amount helpers (exact, base units as bigint)
 * ==================================================================== */

/** "1304.458186956" with 9 decimals → 1304458186956n. Extra fraction digits beyond `decimals` are truncated. */
export function decimalToRaw(s: string, decimals: number): bigint {
  const t = s.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) throw new Error(`not a non-negative decimal: ${s}`);
  const [int, frac = ""] = t.split(".");
  const f = (frac + "0".repeat(decimals)).slice(0, decimals);
  return BigInt(int + f);
}

/** 1304458186962n with 9 decimals → "1304.458186962" (exact; trailing zeros trimmed). */
export function rawToUi(raw: bigint, decimals: number): string {
  const neg = raw < 0n;
  const a = neg ? -raw : raw;
  const s = a.toString().padStart(decimals + 1, "0");
  const int = decimals ? s.slice(0, -decimals) : s;
  const frac = decimals ? s.slice(-decimals).replace(/0+$/, "") : "";
  return (neg ? "-" : "") + int + (frac ? "." + frac : "");
}

const uiNum = (raw: bigint, decimals: number) => Number(rawToUi(raw, decimals));

/** |a - b| / b with 1e-12 resolution; Infinity when b = 0 and a ≠ 0. */
export function relDiffRaw(a: bigint, b: bigint): number {
  if (b === 0n) return a === 0n ? 0 : Infinity;
  const d = a > b ? a - b : b - a;
  return Number((d * 1_000_000_000_000n) / b) / 1e12;
}

/** 100 * (pre - post) / pre, i.e. 100 * (1 - post/pre). Null when pre = 0. */
export function sharePctRaw(pre: bigint, post: bigint): number | null {
  if (pre === 0n) return null;
  return Number(((pre - post) * 1_000_000_000_000n) / pre) / 1e10;
}

/* ======================================================================
 * Transaction parsing
 * ==================================================================== */

/** One token account's balance change in a tx (missing pre/post entry = 0). */
export interface TokenAccountDelta {
  accountIndex: number;
  account: Base58;
  owner: Base58 | null;
  mint: Base58;
  decimals: number;
  preRaw: bigint;
  postRaw: bigint;
  /** Position in meta.preTokenBalances / postTokenBalances (null when absent). */
  preIdx: number | null;
  postIdx: number | null;
}

/** All token-account deltas of a tx, keyed by account index (accountKeys include lookup-table addresses). */
export function tokenDeltas(tx: ParsedTransaction): TokenAccountDelta[] {
  const keys = tx.transaction.message.accountKeys;
  const map = new Map<number, TokenAccountDelta>();
  const touch = (b: TokenBalance) => {
    let d = map.get(b.accountIndex);
    if (!d) {
      d = {
        accountIndex: b.accountIndex,
        account: keys[b.accountIndex]?.pubkey ?? `#${b.accountIndex}`,
        owner: b.owner ?? null,
        mint: normalizeMint(b.mint),
        decimals: b.uiTokenAmount.decimals,
        preRaw: 0n,
        postRaw: 0n,
        preIdx: null,
        postIdx: null,
      };
      map.set(b.accountIndex, d);
    }
    if (!d.owner && b.owner) d.owner = b.owner;
    return d;
  };
  (tx.meta?.preTokenBalances ?? []).forEach((b, i) => {
    const d = touch(b);
    d.preRaw = BigInt(b.uiTokenAmount.amount);
    d.preIdx = i;
  });
  (tx.meta?.postTokenBalances ?? []).forEach((b, i) => {
    const d = touch(b);
    d.postRaw = BigInt(b.uiTokenAmount.amount);
    d.postIdx = i;
  });
  return [...map.values()].sort((a, b) => a.accountIndex - b.accountIndex);
}

/** Every program invoked (top-level and inner), with the pointer to its first occurrence. */
export function programsInvoked(tx: ParsedTransaction): Map<Base58, string> {
  const out = new Map<Base58, string>();
  tx.transaction.message.instructions.forEach((ix, k) => {
    if (!out.has(ix.programId)) out.set(ix.programId, ptr("result", "transaction", "message", "instructions", k, "programId"));
  });
  (tx.meta?.innerInstructions ?? []).forEach((inner, a) =>
    inner.instructions.forEach((ix, b) => {
      if (!out.has(ix.programId)) out.set(ix.programId, ptr("result", "meta", "innerInstructions", a, "instructions", b, "programId"));
    }),
  );
  return out;
}

export function signersOf(tx: ParsedTransaction): Array<{ pubkey: Base58; index: number }> {
  return tx.transaction.message.accountKeys.map((k, index) => ({ pubkey: k.pubkey, index, signer: k.signer })).filter((k) => k.signer).map(({ pubkey, index }) => ({ pubkey, index }));
}

/* ======================================================================
 * verifyRemoval (pure)
 * ==================================================================== */

export interface VerifyOptions {
  dex: Dex;
  /** When omitted, derived from the event's quote mint (SOL/USDC). */
  quoteSymbol?: QuoteSymbol;
  /** The run's logical time (decide() and replay never read the clock). */
  verifiedAt: Iso;
  /** Set when getTransaction failed: the result is PENDING. */
  rpcError?: string | null;
  txProvenance?: Provenance | null;
  txBodyRef?: string | null;
  /**
   * All removal events of the same pool in the same tx, including `event` (one tx can yield several events).
   * When given, the vault deltas are compared with their summed amounts.
   */
  sameTxEvents?: RemovalEvent[];
  /** policy.verification; defaults are the spec's (0.5%, 120 s, the two program ids). */
  vaultDeltaTolerance?: number;
  blockTimeToleranceSec?: number;
  programs?: Record<Dex, Base58>;
}

export const DEFAULT_VERIFICATION = {
  vaultDeltaTolerance: 0.005,
  blockTimeToleranceSec: 120,
  programs: PROGRAMS as Record<Dex, Base58>,
} as const;

export function verifyRemoval(event: RemovalEvent, tx: ParsedTransaction | null, opts: VerifyOptions): VerifiedRemoval {
  const tol = opts.vaultDeltaTolerance ?? DEFAULT_VERIFICATION.vaultDeltaTolerance;
  const timeTol = opts.blockTimeToleranceSec ?? DEFAULT_VERIFICATION.blockTimeToleranceSec;
  const programs = opts.programs ?? DEFAULT_VERIFICATION.programs;
  const remover = event.raw.tx_from_address;
  const baseMint = normalizeMint(event.raw.base_token_address);
  const quoteMint = normalizeMint(event.raw.quote_token_address);
  const quoteSymbol = opts.quoteSymbol ?? quoteSymbolForMint(quoteMint) ?? "SOL";
  const quotePriceUsd = event.quotePriceUsd;
  const cgVolumeUsd = event.volumeUsd;

  const base: VerifiedRemoval = {
    eventId: event.id,
    txSig: event.txSig,
    pool: event.pool,
    dex: opts.dex,
    status: "PENDING",
    reasons: [],
    checks: [],
    signer: null,
    program: null,
    slot: null,
    blockTime: null,
    blockTimeDeltaSec: null,
    baseVault: null,
    quoteVault: null,
    quoteSymbol,
    quoteRemoved: null,
    quotePriceUsd,
    quoteRemovedUsd: null,
    sharePct: null,
    baseSharePct: null,
    lp: null,
    cgVolumeUsd,
    disputeRatio: null,
    txProvenance: opts.txProvenance ?? null,
    txBodyRef: opts.txBodyRef ?? null,
    rpcError: null,
    verifiedAt: opts.verifiedAt,
    pointers: null,
  };

  if (opts.rpcError) {
    return {
      ...base,
      status: "PENDING",
      rpcError: opts.rpcError,
      reasons: [`getTransaction failed: ${opts.rpcError}`],
      checks: [{ id: "tx-found", pass: null, expected: "transaction returned by RPC", actual: `error: ${opts.rpcError}` }],
    };
  }
  if (!tx) {
    return {
      ...base,
      status: "PENDING",
      rpcError: "transaction not available yet",
      reasons: ["getTransaction returned null (not available yet)"],
      checks: [{ id: "tx-found", pass: null, expected: "transaction returned by RPC", actual: "null" }],
    };
  }
  if (!tx.meta) {
    return {
      ...base,
      status: "PENDING",
      rpcError: "transaction meta missing",
      slot: tx.slot ?? null,
      reasons: ["getTransaction returned no meta"],
      checks: [
        { id: "tx-found", pass: true, expected: "transaction returned by RPC", actual: "found" },
        { id: "meta-err-null", pass: null, expected: "null", actual: "meta missing" },
      ],
    };
  }

  const checks: VerificationCheck[] = [{ id: "tx-found", pass: true, expected: "transaction returned by RPC", actual: `found at slot ${tx.slot}` }];

  // 1. meta.err == null
  const errJson = JSON.stringify(tx.meta.err ?? null);
  checks.push({ id: "meta-err-null", pass: tx.meta.err === null || tx.meta.err === undefined, expected: "null", actual: errJson });

  // 2. a signer equals tx_from_address
  const signers = signersOf(tx);
  const matched = signers.find((s) => s.pubkey === remover) ?? null;
  checks.push({
    id: "signer-matches-tx-from",
    pass: matched !== null,
    expected: remover,
    actual: signers.length ? signers.map((s) => s.pubkey).join(",") : "no signer",
  });

  // 3. pool program invoked
  const invoked = programsInvoked(tx);
  const wanted = programs[opts.dex];
  const programPtr = invoked.get(wanted) ?? null;
  const otherPool = (Object.values(programs) as Base58[]).filter((p) => p !== wanted && invoked.has(p));
  checks.push({
    id: "program-invoked",
    pass: programPtr !== null,
    expected: `${wanted} (${opts.dex})`,
    actual: programPtr ? wanted : otherPool.length ? `only ${otherPool.join(",")}` : "not invoked",
  });

  // 4. vault deltas (by mint + owner, never by role)
  const deltas = tokenDeltas(tx);
  const sameTx = (opts.sameTxEvents ?? []).filter((e) => e.txSig === event.txSig && e.pool === event.pool);
  const group = sameTx.some((e) => e.id === event.id) ? sameTx : [event, ...sameTx];
  const baseSide = vaultCheck("base-vault-delta", baseMint, group.map((e) => e.raw.base_token_amount), deltas, remover, event.pool, tol);
  const quoteSide = vaultCheck("quote-vault-delta", quoteMint, group.map((e) => e.raw.quote_token_amount), deltas, remover, event.pool, tol);
  if (group.length > 1) {
    const note = `compared with the sum of ${group.length} events in this tx`;
    baseSide.check.note = baseSide.check.note ? `${baseSide.check.note}; ${note}` : note;
    quoteSide.check.note = quoteSide.check.note ? `${quoteSide.check.note}; ${note}` : note;
  }
  checks.push(baseSide.check, quoteSide.check);

  // 5. blockTime within tolerance of block_timestamp
  const evSec = Date.parse(event.raw.block_timestamp) / 1000;
  const bt = typeof tx.blockTime === "number" ? tx.blockTime : null;
  const delta = bt === null || Number.isNaN(evSec) ? null : bt - evSec;
  checks.push({
    id: "block-time",
    pass: delta === null ? null : Math.abs(delta) <= timeTol,
    expected: `${event.raw.block_timestamp} ±${timeTol}s`,
    actual: bt === null ? "blockTime missing" : `${new Date(bt * 1000).toISOString()} (delta ${delta}s)`,
  });

  const status: VerificationStatus = checks.some((c) => c.pass === false) ? "UNVERIFIED" : checks.some((c) => c.pass === null) ? "PENDING" : "VERIFIED";
  const reasons = checks
    .filter((c) => c.pass !== true)
    .map((c) => `${c.id}: expected ${c.expected}; actual ${c.actual}${c.note ? ` (${c.note})` : ""}`);

  const qv = quoteSide.vault;
  const bv = baseSide.vault;
  const quoteRemoved = qv ? qv.removed : null;
  const quoteRemovedUsd = quoteRemoved !== null && quotePriceUsd !== null ? quoteRemoved * quotePriceUsd : null;
  // The vault delta is matched against the whole group, so CoinGecko's USD side is the group's sum too
  // (comparing one event's volume with the group's chain amount would falsely mark the event disputed).
  const groupVolumes = group.map((e) => e.volumeUsd);
  const cgVolumeTx = group.length > 1 ? (groupVolumes.every((x): x is number => typeof x === "number") ? groupVolumes.reduce((x, y) => x + y, 0) : null) : cgVolumeUsd;
  const disputeRatio = cgVolumeTx !== null && quoteRemovedUsd !== null && quoteRemovedUsd > 0 ? cgVolumeTx / (2 * quoteRemovedUsd) : null;
  const pointers: TxPointers = {
    slot: ptr("result", "slot"),
    blockTime: ptr("result", "blockTime"),
    signer: matched ? ptr("result", "transaction", "message", "accountKeys", matched.index, "pubkey") : null,
    program: programPtr,
    metaErr: ptr("result", "meta", "err"),
  };

  return {
    ...base,
    status,
    reasons,
    checks,
    signer: matched?.pubkey ?? signers[0]?.pubkey ?? null,
    program: programPtr ? wanted : (otherPool[0] ?? null),
    slot: tx.slot,
    blockTime: bt,
    blockTimeDeltaSec: delta,
    baseVault: bv,
    quoteVault: qv,
    quoteRemoved,
    quoteRemovedUsd,
    sharePct: qv ? sharePctRaw(BigInt(qv.preRaw), BigInt(qv.postRaw)) : null,
    baseSharePct: bv ? sharePctRaw(BigInt(bv.preRaw), BigInt(bv.postRaw)) : null,
    lp: lpContextFromTx(tx, remover, [baseMint, quoteMint], opts.dex),
    cgVolumeUsd: cgVolumeTx,
    disputeRatio,
    pointers,
  };
}

/** Is this owner one the pool's vaults are known to use (PumpSwap: the pool; DAMM v2: the pool authority)? */
function poolSideOwner(owner: Base58 | null, pool: Base58): boolean {
  return owner === pool || owner === DAMM_V2_POOL_AUTHORITY;
}

function vaultCheck(
  id: "base-vault-delta" | "quote-vault-delta",
  mint: Base58,
  eventAmounts: string[],
  deltas: TokenAccountDelta[],
  remover: Base58,
  pool: Base58,
  tol: number,
): { check: VerificationCheck; vault: VaultDelta | null } {
  const sample = deltas.find((d) => d.mint === mint);
  const decimals = sample?.decimals ?? null;
  const eventStr = eventAmounts.join(" + ");
  const expected = `a non-remover ${mint} account decreasing by ${eventStr} (±${tol * 100}%)`;
  if (decimals === null) {
    return { check: { id, pass: false, expected, actual: `no token account of mint ${mint} in the tx` }, vault: null };
  }
  let eventRaw: bigint;
  try {
    eventRaw = eventAmounts.reduce((s, a) => s + decimalToRaw(a, decimals), 0n);
  } catch {
    return { check: { id, pass: false, expected, actual: `event amount not parseable: ${eventStr}` }, vault: null };
  }
  const eventUi = rawToUi(eventRaw, decimals);
  const candidates = deltas
    .filter((d) => d.mint === mint && d.owner !== remover && d.preRaw > d.postRaw)
    .map((d) => ({ d, removed: d.preRaw - d.postRaw, rel: relDiffRaw(d.preRaw - d.postRaw, eventRaw) }))
    .sort((a, b) => {
      const ia = a.rel <= tol ? 0 : 1;
      const ib = b.rel <= tol ? 0 : 1;
      if (ia !== ib) return ia - ib;
      const pa = poolSideOwner(a.d.owner, pool) ? 0 : 1;
      const pb = poolSideOwner(b.d.owner, pool) ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return a.rel - b.rel;
    });
  if (eventRaw === 0n && candidates.length === 0) {
    return { check: { id, pass: true, expected, actual: "event amount 0 and no vault decrease", note: "no vault identified for this side" }, vault: null };
  }
  const best = candidates[0];
  if (!best) {
    return { check: { id, pass: false, expected, actual: `no non-remover ${mint} account decreased` }, vault: null };
  }
  const d = best.d;
  const vault: VaultDelta = {
    account: d.account,
    owner: d.owner ?? "unknown",
    mint: d.mint,
    decimals: d.decimals,
    accountIndex: d.accountIndex,
    preRaw: d.preRaw.toString(),
    postRaw: d.postRaw.toString(),
    removedRaw: best.removed.toString(),
    pre: uiNum(d.preRaw, d.decimals),
    post: uiNum(d.postRaw, d.decimals),
    removed: uiNum(best.removed, d.decimals),
    eventAmount: Number(eventUi),
    relDiff: best.rel,
    prePointer: d.preIdx === null ? null : ptr("result", "meta", "preTokenBalances", d.preIdx, "uiTokenAmount", "amount"),
    postPointer: d.postIdx === null ? null : ptr("result", "meta", "postTokenBalances", d.postIdx, "uiTokenAmount", "amount"),
  };
  const pass = best.rel <= tol;
  const notes: string[] = [];
  if (!poolSideOwner(d.owner, pool)) notes.push(`vault owner ${d.owner ?? "unknown"} is neither the pool nor the DAMM v2 authority`);
  if (d.postIdx === null) notes.push("no post entry (closed), counted as 0");
  return {
    check: {
      id,
      pass,
      expected,
      actual: `${d.account} (owner ${d.owner ?? "unknown"}) ${rawToUi(d.preRaw, d.decimals)} → ${rawToUi(d.postRaw, d.decimals)}, decreased ${rawToUi(best.removed, d.decimals)} vs event ${eventUi} (relDiff ${best.rel})`,
      ...(notes.length ? { note: notes.join("; ") } : {}),
    },
    vault,
  };
}

/* ======================================================================
 * LP context
 * ==================================================================== */

/**
 * The remover's LP burned in the tx: a remover-owned token account of a mint other than the pool's two mints
 * whose balance decreased. On DAMM v2 there is no LP mint; the closed position NFT (decimals 0, amount 1) shows
 * instead (`kind: "position-nft"`). `supplyNow`/`burnedSharePct` are filled later by `withLpSupply`.
 */
export function lpContextFromTx(tx: ParsedTransaction, remover: Base58, poolMints: Base58[], dex: Dex): LpContext {
  const exclude = new Set(poolMints.map(normalizeMint));
  const burned = tokenDeltas(tx)
    .filter((d) => d.owner === remover && !exclude.has(d.mint) && d.preRaw > d.postRaw)
    .sort((a, b) => (b.preRaw - b.postRaw > a.preRaw - a.postRaw ? 1 : -1));
  const d = burned[0];
  if (!d) return { kind: "unknown", mint: null, burnedRaw: null, burned: null, removerLpPre: null, removerLpPost: null, supplyNow: null, burnedSharePct: null };
  const isNft = d.decimals === 0 && d.preRaw === 1n;
  return {
    kind: isNft || dex === "meteora-damm-v2" ? "position-nft" : "lp-mint",
    mint: d.mint,
    burnedRaw: (d.preRaw - d.postRaw).toString(),
    burned: uiNum(d.preRaw - d.postRaw, d.decimals),
    removerLpPre: uiNum(d.preRaw, d.decimals),
    removerLpPost: uiNum(d.postRaw, d.decimals),
    supplyNow: null,
    burnedSharePct: null,
  };
}

/**
 * Adds getTokenSupply(lpMint) now: burnedSharePct = 100 * burned / (supplyNow + burned). Only for LP mints;
 * position NFTs keep null (their share needs pool liquidity, see parsePoolAccount).
 */
export function withLpSupply(lp: LpContext, supplyNow: UiTokenAmount | null): LpContext {
  if (lp.kind !== "lp-mint" || !supplyNow || lp.burnedRaw === null) return lp;
  const supply = BigInt(supplyNow.amount);
  const burned = BigInt(lp.burnedRaw);
  const total = supply + burned;
  return {
    ...lp,
    supplyNow: uiNum(supply, supplyNow.decimals),
    burnedSharePct: total === 0n ? null : Number((burned * 1_000_000_000_000n) / total) / 1e10,
  };
}

/* ======================================================================
 * Pool account (origin / creator)
 * ==================================================================== */

export interface PoolAccountInfo {
  dex: Dex;
  creator: Base58;
  /** Program-side mints (roles may be the reverse of CoinGecko's base/quote). */
  mintA: Base58;
  mintB: Base58;
  vaultA: Base58;
  vaultB: Base58;
  /** PumpSwap LP mint; null on DAMM v2 (position NFTs). */
  lpMint: Base58 | null;
  /** DAMM v2 only: pool liquidity and permanently locked liquidity (u128, as decimal strings). */
  liquidity: string | null;
  permanentLockLiquidity: string | null;
}

const key = (buf: Buffer, off: number) => new PublicKey(buf.subarray(off, off + 32)).toBase58();
const u128le = (buf: Buffer, off: number) => (buf.readBigUInt64LE(off) + (buf.readBigUInt64LE(off + 8) << 64n)).toString();

/** Decodes the fields Tripwire reads from a pool account (layout offsets in constants.LAYOUT, verified Day 1). */
export function parsePoolAccount(dex: Dex, data: Buffer): PoolAccountInfo {
  if (dex === "pumpswap") {
    const L = LAYOUT.pumpswap;
    if (data.length < L.quoteVault + 32) throw new Error(`pumpswap pool account too short: ${data.length}`);
    return {
      dex,
      creator: key(data, L.creator),
      mintA: key(data, L.baseMint),
      mintB: key(data, L.quoteMint),
      vaultA: key(data, L.baseVault),
      vaultB: key(data, L.quoteVault),
      lpMint: key(data, L.lpMint),
      liquidity: null,
      permanentLockLiquidity: null,
    };
  }
  const L = LAYOUT.dammV2;
  if (data.length < L.creator + 32) throw new Error(`damm v2 pool account too short: ${data.length}`);
  return {
    dex,
    creator: key(data, L.creator),
    mintA: key(data, L.tokenAMint),
    mintB: key(data, L.tokenBMint),
    vaultA: key(data, L.tokenAVault),
    vaultB: key(data, L.tokenBVault),
    lpMint: null,
    liquidity: u128le(data, L.liquidity),
    permanentLockLiquidity: u128le(data, L.permanentLockLiquidity),
  };
}

/** PumpSwap: PDA creator = canonical pump.fun migration; on-curve creator = user-created. DAMM v2: "damm-v2". */
export function classifyPoolOrigin(dex: Dex, creator: Base58 | null): PoolOrigin {
  if (dex === "meteora-damm-v2") return "damm-v2";
  if (!creator) return "unknown";
  try {
    return PublicKey.isOnCurve(new PublicKey(creator).toBytes()) ? "pumpswap-user" : "pumpfun-canonical";
  } catch {
    return "unknown";
  }
}

export interface PoolOriginResult {
  origin: { kind: PoolOrigin; creator: Base58 | null; lpMint: Base58 | null } | null;
  account: PoolAccountInfo | null;
  fetched: Fetched<unknown> | null;
  error: string | null;
}

/** getAccountInfo(pool) → origin (Pool.origin) and decoded fields. One RPC call. */
export async function fetchPoolOrigin(rpc: SolanaRpcSource, pool: Base58, dex: Dex): Promise<PoolOriginResult> {
  const r = await rpc.getAccountInfo(pool);
  if (r.status !== "OK") return { origin: null, account: null, fetched: null, error: r.reason };
  const v = r.fetched.data?.value;
  if (!v) return { origin: null, account: null, fetched: r.fetched, error: "account not found" };
  try {
    const account = parsePoolAccount(dex, Buffer.from(v.data[0], "base64"));
    return { origin: { kind: classifyPoolOrigin(dex, account.creator), creator: account.creator, lpMint: account.lpMint }, account, fetched: r.fetched, error: null };
  } catch (e) {
    return { origin: null, account: null, fetched: r.fetched, error: (e as Error).message };
  }
}

/* ======================================================================
 * Live convenience
 * ==================================================================== */

/** getTransaction + verifyRemoval. The returned `fetched` is what the caller stores as the tx evidence body. */
export async function fetchAndVerifyRemoval(
  rpc: SolanaRpcSource,
  event: RemovalEvent,
  opts: Omit<VerifyOptions, "rpcError" | "txProvenance">,
): Promise<{ verification: VerifiedRemoval; fetched: Fetched<ParsedTransaction | null> | null }> {
  const r = await rpc.getTransaction(event.txSig);
  if (r.status !== "OK") return { verification: verifyRemoval(event, null, { ...opts, rpcError: r.reason }), fetched: null };
  return { verification: verifyRemoval(event, r.fetched.data, { ...opts, txProvenance: r.fetched.provenance }), fetched: r.fetched };
}
