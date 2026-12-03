/**
 * UNIVERSE (spec section 3.1): which pools a run watches, and why.
 *
 *  - Hourly (policy.scope.universe.refreshMinutes): megafilter pages 1–5 with the spec's params
 *    (networks=solana, dexes=pumpswap,meteora-damm-v2, reserve ≥ $25k, 24h volume ≥ $50k, sort by 24h volume).
 *    Between refreshes the previous universe's megafilter pools are reused with no CoinGecko call.
 *  - Scope: the quote token must be SOL or USDC, matched by MINT address (Day 1 found a "USDT / USDT"
 *    homoglyph pool), and the DEX must be in scope. Everything else is logged in `outOfScope`.
 *  - Pinned pools come from config/pinned.json.
 *  - Pools with an open case stay watched until the case's `watchUntil` (72h after its last activity), even
 *    after they drop out of the megafilter.
 *  - Missing data is never a change: if a megafilter page fails or hits the call cap, the previous universe's
 *    megafilter pools that were not re-confirmed are carried over (and reported), not dropped.
 * Every pool records its inclusion reasons.
 */
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { APP_ROOT } from "./config";
import { QUOTE_MINTS } from "./constants";
import { addrFromId, num } from "./lib/coingecko";
import type { Base58, Case, Dex, InclusionReason, Iso, OutOfScopePool, Policy, Pool, Provenance, Universe } from "./types";
import type { CoinGeckoSource, JsonApiList, JsonApiResource, PoolAttrs } from "./sources/coingecko";
import { isValidBase58Address, normalizeMint, quoteSymbolForMint } from "./sources/mints";

export type UniverseScope = Pick<Policy["scope"], "dexes" | "quoteMints" | "universe" | "openCaseWatchHours">;

/** The spec's values; the runner passes `policy.scope` (same shape). */
export const DEFAULT_UNIVERSE_SCOPE: UniverseScope = {
  dexes: ["pumpswap", "meteora-damm-v2"],
  quoteMints: { ...QUOTE_MINTS },
  universe: { reserveUsdMin: 25000, volume24hUsdMin: 50000, pages: 5, sort: "h24_volume_usd_desc", refreshMinutes: 60 },
  openCaseWatchHours: 72,
};

/** Megafilter returns 20 rows per page (Day 1); a shorter page is the last one. */
export const MEGAFILTER_PAGE_SIZE = 20;

/** builtAt of a universe whose megafilter refresh never completed (always stale). */
export const NEVER: Iso = "1970-01-01T00:00:00.000Z";

export const PINNED_FILE = path.join(APP_ROOT, "config", "pinned.json");

export interface PinnedEntry {
  address: Base58;
  note: string;
}

/** Reads config/pinned.json: `{ "pools": [{ "address": "...", "note": "..." }] }`. Missing file → []. */
export function loadPinned(file = PINNED_FILE): PinnedEntry[] {
  if (!existsSync(file)) return [];
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { pools?: Array<{ address?: unknown; note?: unknown }> };
  const out: PinnedEntry[] = [];
  for (const p of parsed?.pools ?? []) {
    if (!isValidBase58Address(p?.address)) throw new Error(`config/pinned.json: invalid pool address ${JSON.stringify(p?.address)}`);
    if (out.some((x) => x.address === p.address)) continue;
    out.push({ address: p.address, note: typeof p.note === "string" && p.note ? p.note : "pinned" });
  }
  return out;
}

/** True when `prev` was built from the megafilter less than `refreshMinutes` before `now`. */
export function universeIsFresh(prev: Universe | null, now: Iso, refreshMinutes: number): boolean {
  if (!prev) return false;
  const age = Date.parse(now) - Date.parse(prev.builtAt);
  return Number.isFinite(age) && age >= 0 && age < refreshMinutes * 60_000;
}

/* ---------------- Parsing ---------------- */

export interface ParsedPoolResource {
  address: Base58;
  name: string;
  dex: string;
  baseMint: Base58 | null;
  quoteMint: Base58 | null;
  poolCreatedAt: Iso | null;
  reserveUsd: number | null;
  volume24hUsd: number | null;
}

export function parsePoolResource(res: JsonApiResource<PoolAttrs>): ParsedPoolResource | null {
  const a = res?.attributes;
  const address = a?.address ?? addrFromId(res?.id);
  if (!a || !isValidBase58Address(address)) return null;
  const rel = res.relationships ?? {};
  const base = addrFromId(rel.base_token?.data?.id);
  const quote = addrFromId(rel.quote_token?.data?.id);
  return {
    address,
    name: typeof a.name === "string" ? a.name : "",
    dex: rel.dex?.data?.id ?? "",
    baseMint: base ? normalizeMint(base) : null,
    quoteMint: quote ? normalizeMint(quote) : null,
    poolCreatedAt: typeof a.pool_created_at === "string" ? a.pool_created_at : null,
    reserveUsd: num(a.reserve_in_usd),
    volume24hUsd: num(a.volume_usd?.h24),
  };
}

/** Scope check by DEX id and quote MINT. Returns the out-of-scope record, or null when in scope. */
export function scopeCheck(p: ParsedPoolResource, scope: UniverseScope): OutOfScopePool | null {
  const oos = (reason: OutOfScopePool["reason"]): OutOfScopePool => ({ address: p.address, name: p.name, dex: p.dex, reason, ...(p.quoteMint ? { quoteMint: p.quoteMint } : {}) });
  if (!p.baseMint || !p.quoteMint || !isValidBase58Address(p.baseMint) || !isValidBase58Address(p.quoteMint)) return oos("invalid");
  if (!(scope.dexes as string[]).includes(p.dex)) return oos("dex");
  if (!quoteSymbolForMint(p.quoteMint, scope.quoteMints)) return oos("quote-token");
  return null;
}

/* ---------------- Build ---------------- */

export interface UniverseReport {
  /** True when the megafilter was fetched this run (hourly). */
  refreshed: boolean;
  pages: Array<{ page: number; status: "OK" | "SKIPPED" | "ERROR"; rows: number; reason: string | null; provenance: Provenance | null }>;
  /** Previous megafilter pools kept because a page failed (not re-confirmed this run). */
  carriedOver: Base58[];
  /** Pools that left the megafilter on a full refresh and are no longer watched. */
  dropped: Base58[];
  /** Pinned/open-case pools whose metadata could not be found (not watched this run). */
  unresolved: Array<{ address: Base58; reason: string }>;
  /** Metadata lookups (pools/multi) made for pinned/open-case pools. */
  lookups: Array<{ status: "OK" | "SKIPPED" | "ERROR"; addresses: number; reason: string | null; provenance: Provenance | null }>;
  errors: string[];
}

export interface BuildUniverseInput {
  cg: CoinGeckoSource;
  prev: Universe | null;
  /** State cases; open ones keep their pool watched until `watchUntil`. */
  cases: Record<string, Case>;
  pinned: PinnedEntry[];
  /** The run's logical time. */
  now: Iso;
  policyVersion: string;
  scope?: UniverseScope;
  /** Refresh from the megafilter even when the previous universe is fresh. */
  force?: boolean;
}

interface Meta {
  address: Base58;
  name: string;
  dex: string;
  baseMint: Base58 | null;
  quoteMint: Base58 | null;
  poolCreatedAt: Iso | null;
}

export async function buildUniverse(input: BuildUniverseInput): Promise<{ universe: Universe; report: UniverseReport }> {
  const { cg, prev, now } = input;
  const scope = input.scope ?? DEFAULT_UNIVERSE_SCOPE;
  const prevByAddr = new Map((prev?.pools ?? []).map((p) => [p.address, p]));
  const report: UniverseReport = { refreshed: false, pages: [], carriedOver: [], dropped: [], unresolved: [], lookups: [], errors: [] };
  const outOfScope = new Map<Base58, OutOfScopePool>();
  /** In-scope pools and their inclusion reasons, in insertion order. */
  const included = new Map<Base58, { meta: Meta; inclusion: InclusionReason[]; seenInMegafilter: boolean }>();
  const metaCache = new Map<Base58, Meta>();
  for (const p of prev?.pools ?? []) metaCache.set(p.address, { address: p.address, name: p.name, dex: p.dex, baseMint: p.baseMint, quoteMint: p.quoteMint, poolCreatedAt: p.poolCreatedAt });

  const addInclusion = (meta: Meta, reason: InclusionReason, seen = false) => {
    const cur = included.get(meta.address);
    if (cur) {
      cur.inclusion.push(reason);
      cur.seenInMegafilter ||= seen;
    } else included.set(meta.address, { meta, inclusion: [reason], seenInMegafilter: seen });
  };

  const refresh = input.force || !universeIsFresh(prev, now, scope.universe.refreshMinutes);
  const sources: Provenance[] = [];
  /** Time of the last COMPLETE megafilter refresh (a failed or partial refresh keeps the old value, so the next run retries). */
  let builtAt: Iso = prev?.builtAt ?? NEVER;

  if (refresh) {
    report.refreshed = true;
    let rank = 0;
    let allOk = true;
    for (let page = 1; page <= scope.universe.pages; page++) {
      const r = await cg.megafilter({
        dexes: scope.dexes,
        reserveUsdMin: scope.universe.reserveUsdMin,
        h24VolumeUsdMin: scope.universe.volume24hUsdMin,
        sort: scope.universe.sort,
        page,
      });
      if (r.status !== "OK") {
        allOk = false;
        const reason = r.status === "SKIPPED" ? "budget cap" : r.reason;
        report.pages.push({ page, status: r.status, rows: 0, reason, provenance: null });
        report.errors.push(`megafilter page ${page}: ${reason}`);
        break;
      }
      sources.push(r.fetched.provenance);
      const rows = (r.fetched.data as JsonApiList<PoolAttrs>)?.data ?? [];
      report.pages.push({ page, status: "OK", rows: rows.length, reason: null, provenance: r.fetched.provenance });
      for (const res of rows) {
        rank++;
        const p = parsePoolResource(res);
        if (!p) {
          report.errors.push(`megafilter page ${page}: unparseable pool row ${res?.id ?? "?"}`);
          continue;
        }
        const oos = scopeCheck(p, scope);
        if (oos) {
          outOfScope.set(p.address, oos);
          continue;
        }
        const meta: Meta = { address: p.address, name: p.name, dex: p.dex, baseMint: p.baseMint, quoteMint: p.quoteMint, poolCreatedAt: p.poolCreatedAt };
        metaCache.set(p.address, meta);
        if (included.has(p.address)) continue; // duplicate row across pages
        addInclusion(meta, { kind: "megafilter", page, rank, reserveUsd: p.reserveUsd, volume24hUsd: p.volume24hUsd, at: now }, true);
      }
      if (rows.length < MEGAFILTER_PAGE_SIZE) break;
    }
    if (allOk) builtAt = now;
    // Carry over previous megafilter pools that were not re-confirmed because a page failed; drop the rest.
    for (const p of prev?.pools ?? []) {
      if (included.has(p.address) || outOfScope.has(p.address)) continue;
      const mf = p.inclusion.filter((i) => i.kind === "megafilter");
      if (!mf.length) continue;
      if (allOk) report.dropped.push(p.address);
      else {
        report.carriedOver.push(p.address);
        for (const i of mf) addInclusion(metaCache.get(p.address)!, i);
      }
    }
    if (!allOk) {
      sources.push(...(prev?.sources ?? []));
      for (const o of prev?.outOfScope ?? []) if (!outOfScope.has(o.address)) outOfScope.set(o.address, o);
    }
  } else {
    // Fresh: reuse the previous megafilter result without calling CoinGecko.
    for (const p of prev?.pools ?? []) {
      const mf = p.inclusion.filter((i) => i.kind === "megafilter");
      for (const i of mf) addInclusion(metaCache.get(p.address)!, i);
    }
    sources.push(...(prev?.sources ?? []));
    for (const o of prev?.outOfScope ?? []) outOfScope.set(o.address, o);
  }

  // Pinned and open-case pools.
  const extra: Array<{ address: Base58; reason: InclusionReason }> = [];
  for (const pin of input.pinned) extra.push({ address: pin.address, reason: { kind: "pinned", note: pin.note } });
  const nowMs = Date.parse(now);
  for (const c of Object.values(input.cases ?? {}).sort((a, b) => a.id.localeCompare(b.id))) {
    if (c.state === "closed") continue;
    const until = c.watchUntil ?? new Date(Date.parse(c.updatedAt) + scope.openCaseWatchHours * 3600_000).toISOString();
    if (!(Date.parse(until) > nowMs)) continue;
    extra.push({ address: c.pool, reason: { kind: "open-case", caseId: c.id, until } });
  }

  // Metadata for extra pools we have never seen: pools/multi (≤30 per call).
  const missing = [...new Set(extra.map((e) => e.address).filter((a) => !metaCache.has(a) && isValidBase58Address(a)))];
  if (missing.length) {
    const outcomes = await cg.poolsMultiAll(missing);
    outcomes.forEach((r, k) => {
      const n = Math.min(30, missing.length - k * 30);
      if (r.status !== "OK") {
        const reason = r.status === "SKIPPED" ? "budget cap" : r.reason;
        report.lookups.push({ status: r.status, addresses: n, reason, provenance: null });
        report.errors.push(`pools/multi lookup: ${reason}`);
        return;
      }
      sources.push(r.fetched.provenance);
      report.lookups.push({ status: "OK", addresses: n, reason: null, provenance: r.fetched.provenance });
      for (const res of r.fetched.data?.data ?? []) {
        const p = parsePoolResource(res);
        if (p) metaCache.set(p.address, { address: p.address, name: p.name, dex: p.dex, baseMint: p.baseMint, quoteMint: p.quoteMint, poolCreatedAt: p.poolCreatedAt });
      }
    });
  }

  for (const e of extra) {
    const meta = metaCache.get(e.address);
    if (!meta) {
      if (!report.unresolved.some((u) => u.address === e.address)) {
        report.unresolved.push({ address: e.address, reason: isValidBase58Address(e.address) ? "pool metadata not found" : "invalid address" });
      }
      continue;
    }
    const oos = scopeCheck({ ...meta, reserveUsd: null, volume24hUsd: null }, scope);
    if (oos) {
      outOfScope.set(meta.address, oos);
      continue;
    }
    addInclusion(meta, e.reason);
  }

  // Assemble, keeping history fields from the previous universe.
  const kindOrder = { megafilter: 0, pinned: 1, "open-case": 2 } as const;
  const sortKey = (inc: InclusionReason[]) => {
    const first = [...inc].sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind])[0];
    return first.kind === "megafilter" ? [0, first.rank] : [kindOrder[first.kind], 0];
  };
  const pools: Pool[] = [...included.values()]
    .map(({ meta, inclusion, seenInMegafilter }) => {
      const before = prevByAddr.get(meta.address);
      const quoteSymbol = quoteSymbolForMint(meta.quoteMint!, scope.quoteMints)!;
      const pool: Pool = {
        address: meta.address,
        dex: meta.dex as Dex,
        name: meta.name,
        baseMint: meta.baseMint!,
        quoteMint: meta.quoteMint!,
        quoteSymbol,
        poolCreatedAt: meta.poolCreatedAt,
        inclusion,
        firstSeenAt: before?.firstSeenAt ?? now,
        lastSeenInMegafilterAt: seenInMegafilter ? now : (before?.lastSeenInMegafilterAt ?? null),
        origin: before?.origin ?? null,
      };
      return pool;
    })
    .sort((a, b) => {
      const [ka, ra] = sortKey(a.inclusion);
      const [kb, rb] = sortKey(b.inclusion);
      return ka - kb || ra - rb || a.address.localeCompare(b.address);
    });

  for (const p of pools) outOfScope.delete(p.address);

  const universe: Universe = {
    schema: "tripwire.universe.v1",
    builtAt,
    policyVersion: input.policyVersion,
    pools,
    outOfScope: [...outOfScope.values()].sort((a, b) => a.address.localeCompare(b.address)),
    sources: dedupeProvenance(sources),
  };
  return { universe, report };
}

function dedupeProvenance(list: Provenance[]): Provenance[] {
  const seen = new Set<string>();
  return list.filter((p) => {
    const k = `${p.bodySha256}|${p.fetchedAt}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
