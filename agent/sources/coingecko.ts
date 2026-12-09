/**
 * CoinGecko source for the agent: wraps agent/lib/coingecko.ts (pacing < 4 req/s, 2 retries with jitter on
 * 429/5xx in agent/lib/http.ts) and adds what a run needs:
 *  - every call returns a typed outcome instead of throwing: OK (with provenance: request without key,
 *    fetchedAt, sha256 of the full body, body text for trimming/storing), SKIPPED (per-run call cap reached)
 *    or ERROR (HTTP/network failure after retries);
 *  - a per-run counter by endpoint template, with 429s, and a hard cap (150/run by default, configurable);
 *  - liquidity_events paging with `meta.next_cursor` until the stored last tx_hash (or the backfill window);
 *  - a pluggable transport so tests and `--fixtures` runs use recorded bodies with no network and no key.
 */
import {
  CallCounter,
  CoinGeckoClient,
  cgHost,
  num,
  type JsonApiList,
  type JsonApiOne,
  type JsonApiResource,
  type LiquidityEventAttrs,
  type LiquidityEventsResponse,
  type OhlcvResponse,
  type PoolAttrs,
  type TradeAttrs,
} from "../lib/coingecko";
import type { Base58, Fetched, Iso, LiquidityEvent, LiquidityEventRaw, Provenance, RequestDescriptor, StoredBody } from "../types";
import { HttpError } from "../lib/http";
import { ptr } from "./stored";

export type { JsonApiList, JsonApiOne, JsonApiResource, LiquidityEventAttrs, LiquidityEventsResponse, OhlcvResponse, PoolAttrs, TradeAttrs };

/** Default per-run cap (spec section 6). */
export const DEFAULT_MAX_CG_CALLS = 150;
/** Spec: pacing under 4 req/s. */
export const DEFAULT_CG_PER_SECOND = 3.5;
/** pools/multi accepts up to 30 addresses (Day 1). */
export const POOLS_MULTI_MAX = 30;

/** Anything that can GET a CoinGecko path. `CoinGeckoClient` (live) and the fixture transport satisfy it. */
export interface CgTransport {
  get<T>(path: string, query: Record<string, string>, endpoint: string): Promise<Fetched<T>>;
}

export type CgOutcome<T> =
  | { status: "OK"; endpoint: string; fetched: Fetched<T> }
  | { status: "SKIPPED"; endpoint: string; request: RequestDescriptor; reason: "budget-cap" }
  | { status: "ERROR"; endpoint: string; request: RequestDescriptor; reason: string; httpStatus: number | null };

export interface CgStats {
  total: number;
  errors: number;
  status429: number;
  byEndpoint: CallCounter["byEndpoint"];
  /** True when at least one call was refused by the cap (that work rolls over to the next run). */
  capped: boolean;
  skippedByCap: number;
  maxCalls: number;
  /** errors / total (0 when no calls). The run's circuit breaker compares it with policy (0.3). */
  errorRate: number;
}

export interface CoinGeckoSourceOpts {
  /** Defaults to a live CoinGeckoClient (needs COINGECKO_API_KEY). */
  transport?: CgTransport;
  /** Per-run hard cap; calls beyond it return SKIPPED. Default 150. */
  maxCalls?: number;
  /** Live transport pacing, requests per second (clamped below 4). Default 3.5. */
  perSecond?: number;
}

export class CoinGeckoSource {
  readonly counter = new CallCounter();
  readonly maxCalls: number;
  private skipped = 0;
  private readonly transport: CgTransport;

  constructor(opts: CoinGeckoSourceOpts = {}) {
    this.maxCalls = opts.maxCalls && opts.maxCalls > 0 ? opts.maxCalls : DEFAULT_MAX_CG_CALLS;
    const perSecond = Math.min(opts.perSecond ?? DEFAULT_CG_PER_SECOND, 3.9);
    // The live client's own cap is disabled: the cap lives here so it also applies to other transports.
    this.transport = opts.transport ?? new CoinGeckoClient({ maxCalls: Infinity, perSecond });
  }

  /** Calls left before the cap. */
  get remaining(): number {
    return Math.max(0, this.maxCalls - this.counter.total);
  }

  stats(): CgStats {
    const byEndpoint = this.counter.byEndpoint;
    const total = this.counter.total;
    const errors = this.counter.errors;
    const status429 = Object.values(byEndpoint).reduce((s, c) => s + c.status429, 0);
    return {
      total,
      errors,
      status429,
      byEndpoint,
      capped: this.skipped > 0,
      skippedByCap: this.skipped,
      maxCalls: this.maxCalls,
      errorRate: total ? errors / total : 0,
    };
  }

  /** GET with accounting. Never throws for HTTP/network errors or the cap. */
  async get<T>(path: string, query: Record<string, string | number | undefined | null> = {}, endpoint = path): Promise<CgOutcome<T>> {
    const q: Record<string, string> = {};
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== "") q[k] = String(v);
    const request: RequestDescriptor = { source: "coingecko", host: safeHost(), method: "GET", path, query: q };
    if (this.counter.total >= this.maxCalls) {
      this.skipped++;
      return { status: "SKIPPED", endpoint, request, reason: "budget-cap" };
    }
    try {
      const fetched = await this.transport.get<T>(path, q, endpoint);
      this.counter.record(endpoint, true, 200);
      return { status: "OK", endpoint, fetched };
    } catch (e) {
      const httpStatus = typeof (e as { status?: unknown }).status === "number" ? ((e as { status: number }).status as number) : null;
      this.counter.record(endpoint, false, httpStatus ?? undefined);
      return { status: "ERROR", endpoint, request, reason: errorReason(e, httpStatus), httpStatus };
    }
  }

  /* ----- Endpoints (spec section 6) ----- */

  megafilter(p: { dexes: string[] | string; reserveUsdMin: number; h24VolumeUsdMin: number; sort?: string; page: number; networks?: string }) {
    return this.get<JsonApiList<PoolAttrs>>(
      "/onchain/pools/megafilter",
      {
        networks: p.networks ?? "solana",
        dexes: Array.isArray(p.dexes) ? p.dexes.join(",") : p.dexes,
        reserve_in_usd_min: p.reserveUsdMin,
        h24_volume_usd_min: p.h24VolumeUsdMin,
        sort: p.sort ?? "h24_volume_usd_desc",
        page: p.page,
      },
      "/onchain/pools/megafilter",
    );
  }

  /** One page of liquidity events. Use `scanLiquidityEvents` for cursor paging. */
  liquidityEventsPage(pool: Base58, p: { kind: "add" | "remove"; volumeInUsdGreaterThan?: number; cursor?: string | null }) {
    return this.get<LiquidityEventsResponse>(
      `/onchain/networks/solana/pools/${pool}/liquidity_events`,
      { kind: p.kind, volume_in_usd_greater_than: p.volumeInUsdGreaterThan, cursor: p.cursor ?? undefined },
      "/onchain/networks/solana/pools/{pool}/liquidity_events",
    );
  }

  pool(pool: Base58) {
    return this.get<JsonApiOne<PoolAttrs>>(`/onchain/networks/solana/pools/${pool}`, {}, "/onchain/networks/solana/pools/{pool}");
  }

  /** Up to 30 pools per call (Day 1 confirmed). Use `poolsMultiAll` for longer lists. */
  poolsMulti(pools: Base58[]) {
    if (pools.length === 0 || pools.length > POOLS_MULTI_MAX) throw new Error(`poolsMulti takes 1..${POOLS_MULTI_MAX} addresses`);
    return this.get<JsonApiList<PoolAttrs>>(`/onchain/networks/solana/pools/multi/${pools.join(",")}`, {}, "/onchain/networks/solana/pools/multi/{pools}");
  }

  /** Chunks into calls of ≤30 addresses. Returns one outcome per chunk, in order. */
  async poolsMultiAll(pools: Base58[]): Promise<Array<CgOutcome<JsonApiList<PoolAttrs>>>> {
    const out: Array<CgOutcome<JsonApiList<PoolAttrs>>> = [];
    for (let i = 0; i < pools.length; i += POOLS_MULTI_MAX) out.push(await this.poolsMulti(pools.slice(i, i + POOLS_MULTI_MAX)));
    return out;
  }

  /** Last 300 trades (24h) of a pool. */
  trades(pool: Base58, p: { tradeVolumeInUsdGreaterThan?: number } = {}) {
    return this.get<JsonApiList<TradeAttrs>>(
      `/onchain/networks/solana/pools/${pool}/trades`,
      { trade_volume_in_usd_greater_than: p.tradeVolumeInUsdGreaterThan },
      "/onchain/networks/solana/pools/{pool}/trades",
    );
  }

  tokenInfo(mint: Base58) {
    return this.get<JsonApiOne<Record<string, unknown>>>(`/onchain/networks/solana/tokens/${mint}/info`, {}, "/onchain/networks/solana/tokens/{mint}/info");
  }

  topHolders(mint: Base58) {
    return this.get<JsonApiOne<Record<string, unknown>>>(`/onchain/networks/solana/tokens/${mint}/top_holders`, {}, "/onchain/networks/solana/tokens/{mint}/top_holders");
  }

  /** Pool OHLCV, minute timeframe, aggregate 5 by default. Candles exist only where trades happened (Day 1). */
  ohlcvMinute(pool: Base58, p: { aggregate?: number; beforeTimestamp?: number; limit?: number; currency?: "usd" | "token" } = {}) {
    return this.get<OhlcvResponse>(
      `/onchain/networks/solana/pools/${pool}/ohlcv/minute`,
      { aggregate: p.aggregate ?? 5, before_timestamp: p.beforeTimestamp, limit: p.limit, currency: p.currency ?? "usd" },
      "/onchain/networks/solana/pools/{pool}/ohlcv/minute",
    );
  }

  /** Wallet PnL on Solana (Analyst+): per-token swap stats and the all-time realized PnL. */
  walletPnl(address: Base58, perPage: number) {
    return this.get<unknown>(`/onchain/wallets/${address}/pnl`, { networks: "solana", per_page: perPage }, "/onchain/wallets/{address}/pnl");
  }

  simplePrice(ids = "solana", vs = "usd") {
    return this.get<Record<string, Record<string, number>>>("/simple/price", { ids, vs_currencies: vs }, "/simple/price");
  }

  /* ----- Cursor paging ----- */

  /**
   * Pages `liquidity_events` (newest first) following `meta.next_cursor` until one of:
   *  - the row whose tx_hash is `stopAtTxSig` (the pool cursor; that row and older are not returned),
   *  - a row older than `stopBeforeIso` (cursor time; safety net if the cursor tx is not in the feed),
   *  - a row older than `backfillSinceIso` (first sight of a pool: backfill window, 24h by policy),
   *  - the last page (`next_cursor` null), or `maxPages`.
   * Partial results are never returned as OK: a SKIPPED/ERROR page makes the whole scan SKIPPED/ERROR with no
   * events, so cursors are not advanced past events that were never seen.
   */
  async scanLiquidityEvents(pool: Base58, opts: EventScanOpts): Promise<EventScanResult> {
    const maxPages = opts.maxPages ?? 5;
    const pages: Array<Fetched<LiquidityEventsResponse>> = [];
    const events: LiquidityEvent[] = [];
    const invalid: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < maxPages; page++) {
      const r: CgOutcome<LiquidityEventsResponse> = await this.liquidityEventsPage(pool, { kind: opts.kind, volumeInUsdGreaterThan: opts.minVolumeUsd, cursor });
      if (r.status !== "OK") {
        return { status: r.status, reason: r.status === "SKIPPED" ? "budget cap" : r.reason, pool, kind: opts.kind, events: [], pages, invalid, stopReason: null, complete: false };
      }
      pages.push(r.fetched);
      const rows = Array.isArray(r.fetched.data?.data) ? r.fetched.data.data : [];
      for (let i = 0; i < rows.length; i++) {
        const a = rows[i]?.attributes;
        if (opts.stopAtTxSig && a?.tx_hash === opts.stopAtTxSig) return done("cursor");
        if (opts.stopBeforeIso && a?.block_timestamp && a.block_timestamp < opts.stopBeforeIso) return done("cursor-time");
        if (opts.backfillSinceIso && a?.block_timestamp && a.block_timestamp < opts.backfillSinceIso) return done("backfill-window");
        const ev = parseLiquidityEvent(rows[i], pool, r.fetched.provenance, ptr("data", i, "attributes"), null);
        if (!ev) {
          invalid.push(`${ptr("data", i)} in body ${r.fetched.provenance.bodySha256.slice(0, 12)}`);
          continue;
        }
        if (ev.kind !== opts.kind) continue;
        events.push(ev);
      }
      cursor = r.fetched.data?.meta?.next_cursor ?? null;
      if (!cursor) return done("last-page");
    }
    return { ...done("max-pages"), complete: false };

    function done(stopReason: EventScanResult["stopReason"]): EventScanResult {
      return { status: "OK", reason: null, pool, kind: opts.kind, events, pages, invalid, stopReason, complete: true };
    }
  }
}

export interface EventScanOpts {
  kind: "add" | "remove";
  /** volume_in_usd_greater_than (policy.scope.minEventVolumeUsd = 2000 for removals; omit for adds). */
  minVolumeUsd?: number;
  /** PoolCursor.lastRemoveTxSig / lastAddTxSig. */
  stopAtTxSig?: Base58 | null;
  /** PoolCursor.lastRemoveAt / lastAddAt: rows strictly older are not new. */
  stopBeforeIso?: Iso | null;
  /** First sight: now - backfillHours. */
  backfillSinceIso?: Iso | null;
  /** Default 5 pages (100 rows). */
  maxPages?: number;
}

export interface EventScanResult {
  status: "OK" | "SKIPPED" | "ERROR";
  reason: string | null;
  pool: Base58;
  kind: "add" | "remove";
  /** New events, newest first (empty unless OK). Several events can share one tx. */
  events: LiquidityEvent[];
  /** Every page fetched, in order (store them as evidence bodies; events point into them by bodySha256). */
  pages: Array<Fetched<LiquidityEventsResponse>>;
  /** Rows that could not be parsed (logged, never decided on). */
  invalid: string[];
  stopReason: "cursor" | "cursor-time" | "backfill-window" | "last-page" | "max-pages" | null;
  /** False when maxPages ended the scan before the cursor/backfill boundary (older events may be missing). */
  complete: boolean;
}

/** Parses one JSON:API liquidity_event resource. Returns null when a required field is missing or malformed. */
export function parseLiquidityEvent(
  res: JsonApiResource<LiquidityEventAttrs> | undefined,
  pool: Base58,
  provenance: Provenance,
  jsonPointer: string,
  bodyRef: string | null,
): LiquidityEvent | null {
  const a = res?.attributes;
  if (!res || !a) return null;
  const str = (v: unknown) => typeof v === "string" && v.length > 0;
  if (!str(a.tx_hash) || !str(a.tx_from_address) || !str(a.block_timestamp) || !str(a.base_token_address) || !str(a.quote_token_address)) return null;
  if (a.kind !== "add" && a.kind !== "remove") return null;
  if (Number.isNaN(Date.parse(a.block_timestamp))) return null;
  const baseAmount = num(a.base_token_amount);
  const quoteAmount = num(a.quote_token_amount);
  if (baseAmount === null || quoteAmount === null) return null;
  const raw: LiquidityEventRaw = {
    block_number: a.block_number,
    tx_hash: a.tx_hash,
    tx_from_address: a.tx_from_address,
    block_timestamp: a.block_timestamp,
    kind: a.kind,
    base_token_address: a.base_token_address,
    base_token_amount: a.base_token_amount,
    quote_token_address: a.quote_token_address,
    quote_token_amount: a.quote_token_amount,
    base_token_price_in_usd: a.base_token_price_in_usd ?? null,
    quote_token_price_in_usd: a.quote_token_price_in_usd ?? null,
    volume_in_usd: a.volume_in_usd ?? null,
  };
  return {
    id: String(res.id ?? `${a.tx_hash}`),
    pool,
    kind: a.kind,
    raw,
    provenance,
    jsonPointer,
    bodyRef,
    txSig: a.tx_hash,
    from: a.tx_from_address,
    blockNumber: a.block_number,
    blockTimestamp: a.block_timestamp,
    baseAmount,
    quoteAmount,
    basePriceUsd: num(a.base_token_price_in_usd),
    quotePriceUsd: num(a.quote_token_price_in_usd),
    volumeUsd: num(a.volume_in_usd),
  };
}

/** Parses every event in a stored liquidity_events body (fixtures, replay). Pointers are "/data/{i}/attributes". */
export function eventsFromStoredBody(sb: StoredBody, pool: Base58): LiquidityEvent[] {
  const body = sb.body as LiquidityEventsResponse;
  const provenance: Provenance = { request: sb.request, fetchedAt: sb.fetchedAt, bodySha256: sb.bodySha256 };
  const out: LiquidityEvent[] = [];
  (body?.data ?? []).forEach((res, i) => {
    const ev = parseLiquidityEvent(res, pool, provenance, ptr("data", i, "attributes"), sb.ref);
    if (ev) out.push(ev);
  });
  return out;
}

function safeHost(): string {
  try {
    return cgHost();
  } catch {
    return "pro-api.coingecko.com";
  }
}

/** A short reason without URLs (the key is a header, but keep messages URL-free anyway). */
function errorReason(e: unknown, httpStatus: number | null): string {
  // HTTP failures (HttpError, or a plain Error carrying a status) are reported by status; named errors
  // (e.g. FixtureMissingError, BudgetExceededError) keep their message.
  const named = e instanceof Error && !(e instanceof HttpError) && e.name !== "Error";
  if (httpStatus !== null && !named) return httpStatus === 429 ? "429" : `http ${httpStatus}`;
  const name = (e as { name?: string })?.name;
  if (name === "AbortError" || name === "TimeoutError") return "timeout";
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/https?:\/\/\S+/g, "<url>").slice(0, 200);
}
