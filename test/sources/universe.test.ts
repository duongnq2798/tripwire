/**
 * Universe over the recorded megafilter page 1 (no network). Only page 1 is recorded, so a 5-page build sees
 * page 2 fail: that exercises the "missing data is never a change" path. Cases and previous universes are
 * built in the test from recorded pools and are labelled synthetic.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { WSOL } from "../../agent/constants";
import { CoinGeckoSource, type CgTransport } from "../../agent/sources/coingecko";
import { fetchedFromStored, fixtureCgTransport } from "../../agent/sources/fixtures";
import { DEFAULT_UNIVERSE_SCOPE, NEVER, PINNED_FILE, buildUniverse, loadPinned, universeIsFresh, type UniverseScope } from "../../agent/universe";
import type { Case, Fetched } from "../../agent/types";
import { POOLS, store } from "./helpers";

const NOW = "2026-12-03T04:07:00.000Z";
const ONE_PAGE: UniverseScope = { ...DEFAULT_UNIVERSE_SCOPE, universe: { ...DEFAULT_UNIVERSE_SCOPE.universe, pages: 1 } };
const HOMOGLYPH_POOL = "EDJdCNijPJwEL28mHWQteNDoRC1RfZG1iqB5XezW9bp7";

const cgFixtures = () => new CoinGeckoSource({ transport: fixtureCgTransport(store) });

function openCase(pool: string, watchUntil: string, state: Case["state"] = "open"): Case {
  // synthetic case record (decide() owns real ones)
  return {
    id: `case-${pool.slice(0, 6)}`,
    pool,
    remover: "2qRUBgTcDRpFDz5zQ5rbzS6KGxvMtGeqb2Qe4YiG3gsX",
    state,
    severity: "CRITICAL",
    openedAt: "2026-12-02T18:40:00.000Z",
    updatedAt: "2026-12-02T18:40:00.000Z",
    lastAlertAt: null,
    lastAlertSeverity: null,
    cooldownUntil: null,
    watchUntil,
    removals: [],
    refills: [],
    history: [],
  };
}

describe("buildUniverse from megafilter page 1", () => {
  it("keeps the 19 SOL-quoted pools and drops the homoglyph 'USDT / USDT' pool by quote MINT", async () => {
    const cg = cgFixtures();
    const { universe, report } = await buildUniverse({ cg, prev: null, cases: {}, pinned: [], now: NOW, policyVersion: "v1", scope: ONE_PAGE });
    expect(report.refreshed).toBe(true);
    expect(report.pages).toEqual([expect.objectContaining({ page: 1, status: "OK", rows: 20 })]);
    expect(universe.pools).toHaveLength(19);
    expect(universe.outOfScope).toEqual([expect.objectContaining({ address: HOMOGLYPH_POOL, reason: "quote-token", dex: "meteora-damm-v2" })]);
    expect(universe.pools.every((p) => p.quoteMint === WSOL && p.quoteSymbol === "SOL")).toBe(true);
    expect(universe.builtAt).toBe(NOW);
    expect(universe.sources).toHaveLength(1);
    expect(cg.stats().total).toBe(1);
  });

  it("records why each pool is included (page, overall rank, reserve, volume) and its CoinGecko metadata", async () => {
    const { universe } = await buildUniverse({ cg: cgFixtures(), prev: null, cases: {}, pinned: [], now: NOW, policyVersion: "v1", scope: ONE_PAGE });
    const buffet = universe.pools.find((p) => p.address === POOLS.buffet)!;
    expect(buffet.dex).toBe("pumpswap");
    expect(buffet.name).toBe("BUFFET / SOL");
    expect(buffet.baseMint).toBe("Hk4oEyDLMYNnJNvpNEiEtYzxWXKEuadUUVpEPLjzfPEn");
    expect(buffet.inclusion).toEqual([{ kind: "megafilter", page: 1, rank: 2, reserveUsd: 88108.6121, volume24hUsd: 17765279.8884572, at: NOW }]);
    expect(buffet.firstSeenAt).toBe(NOW);
    expect(buffet.lastSeenInMegafilterAt).toBe(NOW);
    expect(universe.pools[0].address).toBe(POOLS.buffet); // rank 1 was out of scope
  });

  it("a failed page 2 (not recorded) is reported; nothing is dropped and builtAt is not advanced", async () => {
    const { universe, report } = await buildUniverse({ cg: cgFixtures(), prev: null, cases: {}, pinned: [], now: NOW, policyVersion: "v1" });
    expect(report.pages.map((p) => p.status)).toEqual(["OK", "ERROR"]);
    expect(report.errors[0]).toContain("megafilter page 2");
    expect(universe.pools).toHaveLength(19);
    expect(universe.builtAt).toBe(NEVER);
    expect(universeIsFresh(universe, NOW, 60)).toBe(false);
  });

  it("synthetic: previous megafilter pools not re-confirmed because a page failed are carried over", async () => {
    const first = await buildUniverse({ cg: cgFixtures(), prev: null, cases: {}, pinned: [], now: NOW, policyVersion: "v1", scope: ONE_PAGE });
    const extra = { ...first.universe.pools[0], address: POOLS.tit, name: "TIT / SOL" }; // synthetic previous entry
    const prev = { ...first.universe, builtAt: "2026-12-03T02:00:00.000Z", pools: [...first.universe.pools, extra] };
    const failing = new CoinGeckoSource({
      transport: {
        async get() {
          throw Object.assign(new Error("HTTP 503"), { status: 503 });
        },
      },
    });
    const { universe, report } = await buildUniverse({ cg: failing, prev, cases: {}, pinned: [], now: NOW, policyVersion: "v1", scope: ONE_PAGE });
    expect(report.pages[0]).toEqual(expect.objectContaining({ status: "ERROR", reason: "http 503" }));
    expect(report.carriedOver).toHaveLength(20);
    expect(universe.pools.map((p) => p.address)).toContain(POOLS.tit);
    expect(universe.builtAt).toBe(prev.builtAt);
    expect(universe.outOfScope.map((o) => o.address)).toEqual([HOMOGLYPH_POOL]);
  });

  it("synthetic: a full refresh drops pools that left the megafilter", async () => {
    const first = await buildUniverse({ cg: cgFixtures(), prev: null, cases: {}, pinned: [], now: NOW, policyVersion: "v1", scope: ONE_PAGE });
    const extra = { ...first.universe.pools[0], address: POOLS.tit, name: "TIT / SOL" };
    const prev = { ...first.universe, builtAt: "2026-12-03T02:00:00.000Z", pools: [...first.universe.pools, extra] };
    const { universe, report } = await buildUniverse({ cg: cgFixtures(), prev, cases: {}, pinned: [], now: NOW, policyVersion: "v1", scope: ONE_PAGE });
    expect(report.dropped).toEqual([POOLS.tit]);
    expect(universe.pools.map((p) => p.address)).not.toContain(POOLS.tit);
    expect(universe.pools.find((p) => p.address === POOLS.buffet)!.firstSeenAt).toBe(NOW);
  });
});

describe("freshness, open cases and pinned pools", () => {
  it("a universe built < 60 min ago is reused with no CoinGecko call", async () => {
    const first = await buildUniverse({ cg: cgFixtures(), prev: null, cases: {}, pinned: [], now: NOW, policyVersion: "v1", scope: ONE_PAGE });
    const cg = cgFixtures();
    const later = "2026-12-03T04:52:00.000Z";
    const { universe, report } = await buildUniverse({ cg, prev: first.universe, cases: {}, pinned: [], now: later, policyVersion: "v1", scope: ONE_PAGE });
    expect(report.refreshed).toBe(false);
    expect(cg.stats().total).toBe(0);
    expect(universe.pools).toHaveLength(19);
    expect(universe.builtAt).toBe(NOW);
    expect(universe.outOfScope).toHaveLength(1);
  });

  it("synthetic: an open case keeps its pool watched after it leaves the megafilter, until watchUntil", async () => {
    const first = await buildUniverse({ cg: cgFixtures(), prev: null, cases: {}, pinned: [], now: NOW, policyVersion: "v1", scope: ONE_PAGE });
    const tit = { ...first.universe.pools[0], address: POOLS.tit, name: "TIT / SOL" };
    const prev = { ...first.universe, pools: [...first.universe.pools, { ...tit, inclusion: [] }] };
    const cases = { a: openCase(POOLS.tit, "2026-12-05T18:40:00.000Z") };
    const { universe } = await buildUniverse({ cg: cgFixtures(), prev, cases, pinned: [], now: NOW, policyVersion: "v1", scope: ONE_PAGE, force: true });
    const p = universe.pools.find((x) => x.address === POOLS.tit)!;
    expect(p.inclusion).toEqual([{ kind: "open-case", caseId: "case-FHP4A6", until: "2026-12-05T18:40:00.000Z" }]);
    expect(universe.pools[universe.pools.length - 1].address).toBe(POOLS.tit); // open-case pools sort last

    const expired = { a: openCase(POOLS.tit, "2026-12-03T04:00:00.000Z") };
    const r2 = await buildUniverse({ cg: cgFixtures(), prev, cases: expired, pinned: [], now: NOW, policyVersion: "v1", scope: ONE_PAGE, force: true });
    expect(r2.universe.pools.map((x) => x.address)).not.toContain(POOLS.tit);
    const closed = { a: openCase(POOLS.tit, "2026-12-05T18:40:00.000Z", "closed") };
    const r3 = await buildUniverse({ cg: cgFixtures(), prev, cases: closed, pinned: [], now: NOW, policyVersion: "v1", scope: ONE_PAGE, force: true });
    expect(r3.universe.pools.map((x) => x.address)).not.toContain(POOLS.tit);
  });

  it("pinned pools add a reason; unknown ones are looked up with pools/multi (recorded body)", async () => {
    // The recorded pools/multi body covers the 5 fixture pools; serve it for the lookup request.
    const multi = store.byName("pools-multi.json");
    const base = fixtureCgTransport(store);
    const transport: CgTransport = {
      get<T>(p: string, q: Record<string, string>, e: string): Promise<Fetched<T>> {
        if (p.startsWith("/onchain/networks/solana/pools/multi/")) return Promise.resolve(fetchedFromStored<T>(multi));
        return base.get<T>(p, q, e);
      },
    };
    const cg = new CoinGeckoSource({ transport });
    const pinned = [
      { address: POOLS.buffet, note: "demo pool" },
      { address: POOLS.ansem, note: "canonical control" },
    ];
    const { universe, report } = await buildUniverse({ cg, prev: null, cases: {}, pinned, now: NOW, policyVersion: "v1", scope: ONE_PAGE });
    const buffet = universe.pools.find((p) => p.address === POOLS.buffet)!;
    expect(buffet.inclusion.map((i) => i.kind)).toEqual(["megafilter", "pinned"]);
    const ansem = universe.pools.find((p) => p.address === POOLS.ansem)!;
    expect(ansem.inclusion).toEqual([{ kind: "pinned", note: "canonical control" }]);
    expect(ansem.quoteSymbol).toBe("SOL");
    expect(report.lookups).toEqual([expect.objectContaining({ status: "OK", addresses: 1 })]);
    expect(cg.stats().byEndpoint["/onchain/networks/solana/pools/multi/{pools}"].count).toBe(1);
  });

  it("config/pinned.json exists and is empty; loadPinned validates addresses", () => {
    expect(loadPinned(PINNED_FILE)).toEqual([]);
    const dir = mkdtempSync(path.join(tmpdir(), "tripwire-pinned-"));
    const ok = path.join(dir, "ok.json");
    writeFileSync(ok, JSON.stringify({ pools: [{ address: POOLS.buffet }, { address: POOLS.buffet, note: "dup" }] }));
    expect(loadPinned(ok)).toEqual([{ address: POOLS.buffet, note: "pinned" }]);
    const bad = path.join(dir, "bad.json");
    writeFileSync(bad, JSON.stringify({ pools: [{ address: "not-an-address" }] }));
    expect(() => loadPinned(bad)).toThrow(/invalid pool address/);
    expect(loadPinned(path.join(dir, "missing.json"))).toEqual([]);
  });
});
