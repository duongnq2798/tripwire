/**
 * CoinGecko API client for the agent (copied from apps/thin-ice/src/lib/coingecko.ts and adapted).
 *
 * Differences from Thin Ice:
 *  - Every call returns `Fetched<T>`: parsed JSON plus provenance (request without key, fetched_at,
 *    sha256 of the full body, the full body text). That is what evidence rows and fixtures are built from.
 *  - Calls are paced (< 4 req/s by default) and counted per endpoint template (for run files and the budget cap).
 *  - No keyless fallback: the agent always runs with a key (or offline from fixtures).
 *  - Endpoint helpers are the ones the Tripwire spec uses (section 6).
 *
 * Server-only. Never log `headers()` or the full URL with the key: the key is sent as a header, never in the URL.
 */
import { fetchRaw, pacer, type RawResponse } from "./http";
import type { Fetched, RequestDescriptor } from "../types";

export type CoinGeckoTier = "pro" | "demo";

export function cgTier(): CoinGeckoTier {
  return process.env.COINGECKO_API_TIER?.trim().toLowerCase() === "demo" ? "demo" : "pro";
}

export function cgHost(tier: CoinGeckoTier = cgTier()): string {
  return tier === "pro" ? "pro-api.coingecko.com" : "api.coingecko.com";
}

export function hasCoinGeckoKey(): boolean {
  return !!process.env.COINGECKO_API_KEY?.trim();
}

function headers(tier: CoinGeckoTier): Record<string, string> {
  const key = process.env.COINGECKO_API_KEY?.trim() ?? "";
  if (!key) throw new Error("COINGECKO_API_KEY is not set");
  return tier === "pro"
    ? { accept: "application/json", "x-cg-pro-api-key": key }
    : { accept: "application/json", "x-cg-demo-api-key": key };
}

/* ---------------- Call accounting ---------------- */

export interface CallStat {
  count: number;
  errors: number;
  status429: number;
}

/** Counts calls per endpoint template (e.g. "/onchain/networks/solana/pools/{pool}/liquidity_events"). */
export class CallCounter {
  byEndpoint: Record<string, CallStat> = {};
  get total(): number {
    return Object.values(this.byEndpoint).reduce((s, c) => s + c.count, 0);
  }
  get errors(): number {
    return Object.values(this.byEndpoint).reduce((s, c) => s + c.errors, 0);
  }
  record(endpoint: string, ok: boolean, status?: number) {
    const s = (this.byEndpoint[endpoint] ??= { count: 0, errors: 0, status429: 0 });
    s.count++;
    if (!ok) s.errors++;
    if (status === 429) s.status429++;
  }
}

export class BudgetExceededError extends Error {
  constructor(public cap: number) {
    super(`CoinGecko call cap of ${cap} per run reached`);
    this.name = "BudgetExceededError";
  }
}

export interface CoinGeckoClientOpts {
  /** Max calls this client may make (spec: 150 per run). Infinity for probes. */
  maxCalls?: number;
  /** Requests per second (spec: < 4). */
  perSecond?: number;
  counter?: CallCounter;
}

/* ---------------- Client ---------------- */

export class CoinGeckoClient {
  readonly counter: CallCounter;
  private readonly maxCalls: number;
  private readonly pace: () => Promise<void>;
  private readonly tier: CoinGeckoTier;

  constructor(opts: CoinGeckoClientOpts = {}) {
    this.counter = opts.counter ?? new CallCounter();
    this.maxCalls = opts.maxCalls ?? Infinity;
    this.pace = pacer(opts.perSecond ?? 3.5);
    this.tier = cgTier();
  }

  /**
   * GET `/api/v3{path}?{query}`. `path` starts with "/" (e.g. "/onchain/networks/solana/pools/X").
   * `endpoint` is the template used for accounting (defaults to `path`).
   */
  async get<T>(path: string, query: Record<string, string | number | undefined> = {}, endpoint = path): Promise<Fetched<T>> {
    if (this.counter.total >= this.maxCalls) throw new BudgetExceededError(this.maxCalls);
    const q: Record<string, string> = {};
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") q[k] = String(v);
    const qs = new URLSearchParams(q).toString();
    const host = cgHost(this.tier);
    const url = `https://${host}/api/v3${path}${qs ? `?${qs}` : ""}`;
    const request: RequestDescriptor = { source: "coingecko", host, method: "GET", path, query: q };
    await this.pace();
    let raw: RawResponse;
    try {
      raw = await fetchRaw(url, { headers: headers(this.tier) });
    } catch (e) {
      const status = (e as { status?: number }).status;
      this.counter.record(endpoint, false, status);
      throw e;
    }
    this.counter.record(endpoint, true, raw.status);
    return {
      data: JSON.parse(raw.bodyText) as T,
      provenance: { request, fetchedAt: raw.fetchedAt, bodySha256: raw.bodySha256 },
      bodyText: raw.bodyText,
    };
  }

  /* ----- Endpoint helpers (spec section 6) ----- */

  /** Hourly universe. `dexes` comma-joined, e.g. "pumpswap,meteora-damm-v2". */
  megafilter(p: {
    networks?: string;
    dexes: string;
    reserveUsdMin?: number;
    h24VolumeUsdMin?: number;
    sort?: string;
    page?: number;
  }) {
    return this.get<JsonApiList<PoolAttrs>>(
      "/onchain/pools/megafilter",
      {
        networks: p.networks ?? "solana",
        dexes: p.dexes,
        reserve_in_usd_min: p.reserveUsdMin,
        h24_volume_usd_min: p.h24VolumeUsdMin,
        sort: p.sort ?? "h24_volume_usd_desc",
        page: p.page ?? 1,
      },
      "/onchain/pools/megafilter",
    );
  }

  /** Liquidity events for one pool; page with `cursor` from `meta.next_cursor`. */
  liquidityEvents(pool: string, p: { kind?: "add" | "remove"; volumeInUsdGreaterThan?: number; cursor?: string } = {}) {
    return this.get<LiquidityEventsResponse>(
      `/onchain/networks/solana/pools/${pool}/liquidity_events`,
      { kind: p.kind, volume_in_usd_greater_than: p.volumeInUsdGreaterThan, cursor: p.cursor },
      "/onchain/networks/solana/pools/{pool}/liquidity_events",
    );
  }

  pool(pool: string) {
    return this.get<JsonApiOne<PoolAttrs>>(`/onchain/networks/solana/pools/${pool}`, {}, "/onchain/networks/solana/pools/{pool}");
  }

  /** Up to 30 pools per call. */
  poolsMulti(pools: string[]) {
    return this.get<JsonApiList<PoolAttrs>>(
      `/onchain/networks/solana/pools/multi/${pools.join(",")}`,
      {},
      "/onchain/networks/solana/pools/multi/{pools}",
    );
  }

  /** timeframe minute|hour|day; aggregate e.g. 5 for minute. */
  poolOhlcv(pool: string, p: { timeframe?: "minute" | "hour" | "day"; aggregate?: number; beforeTimestamp?: number; limit?: number; currency?: "usd" | "token" } = {}) {
    const tf = p.timeframe ?? "minute";
    return this.get<OhlcvResponse>(
      `/onchain/networks/solana/pools/${pool}/ohlcv/${tf}`,
      { aggregate: p.aggregate ?? 5, before_timestamp: p.beforeTimestamp, limit: p.limit, currency: p.currency ?? "usd" },
      `/onchain/networks/solana/pools/{pool}/ohlcv/${tf}`,
    );
  }

  /** Last 300 trades (24h) for a pool. */
  poolTrades(pool: string, p: { tradeVolumeInUsdGreaterThan?: number } = {}) {
    return this.get<JsonApiList<TradeAttrs>>(
      `/onchain/networks/solana/pools/${pool}/trades`,
      { trade_volume_in_usd_greater_than: p.tradeVolumeInUsdGreaterThan },
      "/onchain/networks/solana/pools/{pool}/trades",
    );
  }

  tokenInfo(mint: string) {
    return this.get<JsonApiOne<Record<string, unknown>>>(
      `/onchain/networks/solana/tokens/${mint}/info`,
      {},
      "/onchain/networks/solana/tokens/{mint}/info",
    );
  }

  topHolders(mint: string) {
    return this.get<JsonApiOne<Record<string, unknown>>>(
      `/onchain/networks/solana/tokens/${mint}/top_holders`,
      {},
      "/onchain/networks/solana/tokens/{mint}/top_holders",
    );
  }

  simplePrice(ids: string, vs = "usd") {
    return this.get<Record<string, Record<string, number>>>("/simple/price", { ids, vs_currencies: vs }, "/simple/price");
  }
}

/* ---------------- Response shapes (JSON:API) ---------------- */

export interface JsonApiResource<A> {
  id: string;
  type: string;
  attributes: A;
  relationships?: Record<string, { data?: { id: string; type: string } | null }>;
}
export interface JsonApiOne<A> {
  data: JsonApiResource<A>;
  included?: JsonApiResource<Record<string, unknown>>[];
}
export interface JsonApiList<A> {
  data: JsonApiResource<A>[];
  included?: JsonApiResource<Record<string, unknown>>[];
  meta?: Record<string, unknown>;
}

/** Pool attributes (only the fields Tripwire reads are typed; the rest are kept in raw bodies). */
export interface PoolAttrs {
  address: string;
  name: string;
  pool_created_at: string | null;
  base_token_price_usd: string | null;
  quote_token_price_usd: string | null;
  reserve_in_usd: string | null;
  locked_liquidity_percentage?: string | null;
  volume_usd?: Record<string, string | null>;
  [k: string]: unknown;
}

/** One `liquidity_events` row exactly as CoinGecko returns it (all amounts are decimal strings). */
export interface LiquidityEventAttrs {
  block_number: number;
  tx_hash: string;
  tx_from_address: string;
  block_timestamp: string;
  kind: "add" | "remove";
  base_token_address: string;
  base_token_amount: string;
  quote_token_address: string;
  quote_token_amount: string;
  base_token_price_in_usd: string | null;
  quote_token_price_in_usd: string | null;
  volume_in_usd: string | null;
}

export interface LiquidityEventsResponse {
  data: JsonApiResource<LiquidityEventAttrs>[];
  meta?: { next_cursor?: string | null };
}

export interface TradeAttrs {
  block_number: number;
  tx_hash: string;
  tx_from_address: string;
  from_token_amount: string;
  to_token_amount: string;
  price_from_in_usd: string | null;
  price_to_in_usd: string | null;
  block_timestamp: string;
  kind: "buy" | "sell";
  volume_in_usd: string | null;
  from_token_address: string;
  to_token_address: string;
  [k: string]: unknown;
}

/** ohlcv_list rows: [unix_s, open, high, low, close, volume]. */
export interface OhlcvResponse {
  data: { id?: string; type?: string; attributes: { ohlcv_list: Array<[number, number, number, number, number, number]> } };
  meta?: Record<string, unknown>;
}

/** Parses a CoinGecko decimal string; null for missing/non-finite. */
export function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Strips the "solana_" prefix from JSON:API ids. */
export function addrFromId(id: string | undefined | null): string | null {
  if (!id) return null;
  const i = id.indexOf("_");
  return i >= 0 ? id.slice(i + 1) : id;
}
