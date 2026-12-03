/**
 * CoinGeckoSource over recorded bodies (no network): parsing, cursor stop, backfill window, paging, the
 * per-run cap (SKIPPED, never a throw), error accounting, and provenance without a key.
 * Paging over several pages needs a cursor that the recorded bodies do not have: those tests split a real
 * recorded page in two and add a cursor, and are labelled synthetic.
 */
import { describe, expect, it } from "vitest";
import { HttpError } from "../../agent/lib/http";
import { CoinGeckoSource, type CgTransport, type LiquidityEventsResponse } from "../../agent/sources/coingecko";
import { fetchedFromStored, fixtureCgTransport } from "../../agent/sources/fixtures";
import { toStoredBody } from "../../agent/sources/stored";
import type { Fetched } from "../../agent/types";
import { POOLS, clone, removals, store } from "./helpers";

const fixtures = () => new CoinGeckoSource({ transport: fixtureCgTransport(store) });

describe("liquidity events parsing", () => {
  it("BUFFET: one removal with raw fields, parsed numbers and a pointer into the stored body", () => {
    const [e] = removals("buffet-events-remove.json", POOLS.buffet);
    expect(e.kind).toBe("remove");
    expect(e.txSig.startsWith("2mnybb1M")).toBe(true);
    expect(e.from).toBe("28o6bRSrhTeXz1oHBw1bUfgm4YC1tukmxv6PYmYsu5tR");
    expect(e.blockTimestamp).toBe("2026-12-02T06:12:01Z");
    expect(e.raw.quote_token_amount).toBe("1304.458186956");
    expect(e.quoteAmount).toBe(1304.458186956);
    expect(e.volumeUsd!).toBeCloseTo(189382.11, 1);
    expect(e.jsonPointer).toBe("/data/0/attributes");
    expect(e.bodyRef).toBe("fixtures/buffet-events-remove.json");
    expect(e.id.startsWith("solana_476463142_")).toBe(true);
  });
});

describe("scanLiquidityEvents", () => {
  it("first sight with a 24h backfill window returns both recent ZOTH removals, newest first", async () => {
    const cg = fixtures();
    const r = await cg.scanLiquidityEvents(POOLS.zoth, { kind: "remove", minVolumeUsd: 2000, backfillSinceIso: "2026-12-02T03:29:00Z" });
    expect(r.status).toBe("OK");
    expect(r.complete).toBe(true);
    expect(r.stopReason).toBe("last-page");
    expect(r.events.map((e) => e.txSig.slice(0, 8))).toEqual(["gXZD1Rqj", "3tFSu3WV"]);
    expect(r.pages).toHaveLength(1);
    expect(r.events[0].provenance.bodySha256).toBe(r.pages[0].provenance.bodySha256);
    expect(cg.stats().total).toBe(1);
  });

  it("stops at the stored cursor tx (only events newer than it are new)", async () => {
    const r = await fixtures().scanLiquidityEvents(POOLS.zoth, {
      kind: "remove",
      minVolumeUsd: 2000,
      stopAtTxSig: removals("zoth-events-remove.json", POOLS.zoth).find((e) => e.txSig.startsWith("3tFSu3WV"))!.txSig,
    });
    expect(r.stopReason).toBe("cursor");
    expect(r.events.map((e) => e.txSig.slice(0, 8))).toEqual(["gXZD1Rqj"]);
  });

  it("cursor at the newest tx → nothing new", async () => {
    const r = await fixtures().scanLiquidityEvents(POOLS.buffet, { kind: "remove", minVolumeUsd: 2000, stopAtTxSig: removals("buffet-events-remove.json", POOLS.buffet)[0].txSig });
    expect(r.status).toBe("OK");
    expect(r.events).toEqual([]);
  });

  it("backfill window excludes old events (canonical pool removals are from June–Sept)", async () => {
    const r = await fixtures().scanLiquidityEvents(POOLS.ansem, { kind: "remove", minVolumeUsd: 2000, backfillSinceIso: "2026-12-02T03:29:00Z" });
    expect(r.status).toBe("OK");
    expect(r.events).toEqual([]);
    expect(r.stopReason).toBe("backfill-window");
  });

  it("add events are requested with kind=add and no volume filter", async () => {
    const r = await fixtures().scanLiquidityEvents(POOLS.zoth, { kind: "add" });
    expect(r.status).toBe("OK");
    expect(r.events).toHaveLength(1);
    expect(r.events[0].kind).toBe("add");
    expect(r.events[0].quoteAmount).toBe(0.009993315);
  });

  it("a request with no recorded body is an ERROR outcome with no events, not a throw", async () => {
    const r = await fixtures().scanLiquidityEvents(POOLS.tit, { kind: "add" });
    expect(r.status).toBe("ERROR");
    expect(r.events).toEqual([]);
    expect(r.complete).toBe(false);
  });

  // synthetic: the real canonical page (20 rows) split into two pages joined by a made-up cursor.
  const sb = store.byName("canonical-events-remove.json");
  const full = sb.body as LiquidityEventsResponse;
  const page1 = { ...clone(full), data: full.data.slice(0, 10), meta: { next_cursor: "synthetic-cursor-2" } };
  const page2 = { ...clone(full), data: full.data.slice(10), meta: { next_cursor: null } };
  const pagedTransport = (): CgTransport & { cursors: Array<string | undefined> } => {
    const cursors: Array<string | undefined> = [];
    return {
      cursors,
      async get<T>(_p: string, q: Record<string, string>): Promise<Fetched<T>> {
        cursors.push(q.cursor);
        const body = q.cursor === "synthetic-cursor-2" ? page2 : page1;
        return { ...fetchedFromStored<T>({ ...sb, body }), bodyText: JSON.stringify(body) };
      },
    };
  };

  it("synthetic paging: follows meta.next_cursor and stops at the cursor tx on page 2", async () => {
    const t = pagedTransport();
    const cg = new CoinGeckoSource({ transport: t });
    const stopAt = full.data[14].attributes.tx_hash;
    const r = await cg.scanLiquidityEvents(POOLS.ansem, { kind: "remove", minVolumeUsd: 2000, stopAtTxSig: stopAt });
    expect(r.status).toBe("OK");
    expect(r.stopReason).toBe("cursor");
    expect(t.cursors).toEqual([undefined, "synthetic-cursor-2"]);
    expect(r.events.map((e) => e.txSig)).toEqual(full.data.slice(0, 14).map((d) => d.attributes.tx_hash));
    expect(r.events[12].jsonPointer).toBe("/data/2/attributes"); // pointer into its own page
  });

  it("synthetic paging: maxPages ends an incomplete scan", async () => {
    const r = await new CoinGeckoSource({ transport: pagedTransport() }).scanLiquidityEvents(POOLS.ansem, { kind: "remove", maxPages: 1 });
    expect(r.status).toBe("OK");
    expect(r.complete).toBe(false);
    expect(r.stopReason).toBe("max-pages");
    expect(r.events).toHaveLength(10);
  });

  it("synthetic paging: the cap hit on page 2 makes the whole scan SKIPPED (no partial events)", async () => {
    const cg = new CoinGeckoSource({ transport: pagedTransport(), maxCalls: 1 });
    const r = await cg.scanLiquidityEvents(POOLS.ansem, { kind: "remove" });
    expect(r.status).toBe("SKIPPED");
    expect(r.events).toEqual([]);
    expect(r.pages).toHaveLength(1);
    expect(cg.stats().capped).toBe(true);
  });
});

describe("budget cap and accounting", () => {
  it("returns SKIPPED past the cap instead of throwing, and counts by endpoint template", async () => {
    const cg = new CoinGeckoSource({ transport: fixtureCgTransport(store), maxCalls: 2 });
    const a = await cg.pool(POOLS.buffet);
    const b = await cg.liquidityEventsPage(POOLS.buffet, { kind: "remove", volumeInUsdGreaterThan: 2000 });
    const c = await cg.pool(POOLS.buffet);
    expect([a.status, b.status, c.status]).toEqual(["OK", "OK", "SKIPPED"]);
    const s = cg.stats();
    expect(s.total).toBe(2);
    expect(s.capped).toBe(true);
    expect(s.skippedByCap).toBe(1);
    expect(s.byEndpoint["/onchain/networks/solana/pools/{pool}"].count).toBe(1);
    expect(s.byEndpoint["/onchain/networks/solana/pools/{pool}/liquidity_events"].count).toBe(1);
    expect(cg.remaining).toBe(0);
  });

  it("default cap is 150", () => {
    expect(new CoinGeckoSource({ transport: fixtureCgTransport(store) }).maxCalls).toBe(150);
  });

  it("synthetic: a 429 after retries is an ERROR outcome counted as error and 429", async () => {
    const cg = new CoinGeckoSource({
      transport: {
        async get() {
          throw new HttpError(429, "https://pro-api.coingecko.com/api/v3/x", "rate limited");
        },
      },
    });
    const r = await cg.pool(POOLS.buffet);
    expect(r.status).toBe("ERROR");
    if (r.status === "ERROR") {
      expect(r.reason).toBe("429");
      expect(r.httpStatus).toBe(429);
      expect(r.request.path).toBe(`/onchain/networks/solana/pools/${POOLS.buffet}`);
    }
    const s = cg.stats();
    expect(s.errors).toBe(1);
    expect(s.status429).toBe(1);
    expect(s.errorRate).toBe(1);
  });

  it("provenance carries the request without any key; toStoredBody keeps the full-body hash", async () => {
    const r = await fixtures().megafilter({ dexes: ["pumpswap", "meteora-damm-v2"], reserveUsdMin: 25000, h24VolumeUsdMin: 50000, page: 1 });
    expect(r.status).toBe("OK");
    if (r.status !== "OK") return;
    expect(JSON.stringify(r.fetched.provenance)).not.toMatch(/key|x-cg|CG-/i);
    const stored = toStoredBody(r.fetched, "universe/megafilter-p1.json");
    expect(stored.bodySha256).toBe(r.fetched.provenance.bodySha256);
    expect(stored.request.query).toEqual({
      networks: "solana",
      dexes: "pumpswap,meteora-damm-v2",
      reserve_in_usd_min: "25000",
      h24_volume_usd_min: "50000",
      sort: "h24_volume_usd_desc",
      page: "1",
    });
  });
});
