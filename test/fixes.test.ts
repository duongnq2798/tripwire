/**
 * Regression tests for the review fixes of 3 Dec (F1-F10, R1-R8, SEC-1). Real fixtures are used where a fix is
 * about real data; every hand-built input is labelled SYNTHETIC. No network: fetch, CoinGecko and RPC are fakes.
 */
import { describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../agent/lib/http";
import { formatPct, formatUsd } from "../agent/render/format";
import { toStoredBody, verifyStoredBody } from "../agent/sources/stored";
import { verifyRemoval, decimalToRaw, rawToUi } from "../agent/sources/rpc";
import { REMOVER_NO_SWAP_REASON } from "../src/lib/facts";
import { runAftermath, AFTERMATH_GIVE_UP_MS } from "../agent/aftermath";
import { maybeWriteDigest } from "../agent/digest";
import { buildPayload } from "../agent/act/outbox";
import { alertTitle, poolLabel } from "../agent/act/feeds";
import { DataStore, verifyEvidenceBodies } from "../agent/act/store";
import { withCaseRows } from "../agent/evidence";
import { cursorAfterRemoveScan, removeScanPlan, GAP_MS } from "../agent/run";
import { isHealthyRun, checkWatchdog } from "../agent/watchdog";
import type { AlertFile, Case, EvidencePack, EvidenceRow, Fetched, PoolCursor, RemovalEvent, StoredBody } from "../agent/types";
import { BUFFET_POOL, syntheticAlert, syntheticRun, tempDataDir } from "./act/helpers";
import { POOLS, clone, removal, tx } from "./sources/helpers";

/* ---------------- SYNTHETIC builders ---------------- */

/** SYNTHETIC Fetched: a hand-written response body with its real sha256. */
function fetched<T>(data: T, request: Fetched<T>["provenance"]["request"], text = JSON.stringify(data)): Fetched<T> {
  return { data, bodyText: text, provenance: { request, fetchedAt: "2026-12-03T05:00:00.000Z", bodySha256: sha256Hex(text) } as Fetched<T>["provenance"] };
}
const CG_REQ = { source: "coingecko", host: "pro-api.coingecko.com", method: "GET", path: "/onchain/networks/solana/pools/X/ohlcv/minute" } as unknown as Fetched<unknown>["provenance"]["request"];
const RPC_REQ = { source: "solana-rpc", host: "rpc.example", method: "getTokenAccountBalance", rpcParams: [] } as unknown as Fetched<unknown>["provenance"]["request"];
const TX_REQ = { source: "solana-rpc", host: "rpc.example", method: "getTransaction", rpcParams: [] } as unknown as Fetched<unknown>["provenance"]["request"];

/** SYNTHETIC evidence row. */
function row(id: string, key: string, value: EvidenceRow["value"], unit: EvidenceRow["unit"]): EvidenceRow {
  return { id, key, label: `${key} (SYNTHETIC)`, value, unit, kind: "observed", source: "coingecko", request: null, jsonPointer: null, fetchedAt: null, bodySha256: null, bodyRef: null };
}

/* ======================================================================
 * F8: display rounding never crosses a policy threshold
 * ==================================================================== */

describe("F8 formatting truncates toward zero", () => {
  it("shares and USD just under a threshold stay under it", () => {
    expect(formatPct(89.96)).toBe("89.9%"); // R2 90%
    expect(formatPct(74.97)).toBe("74.9%"); // R2 cumulative 75%
    expect(formatPct(24.96)).toBe("24.9%"); // R1 25%
    expect(formatUsd(4999.6)).toBe("$4,999"); // R1 $5,000
    expect(formatUsd(1999.99)).toBe("$1,999");
  });
  it("keeps exact values, small values and negatives sane", () => {
    expect(formatPct(90)).toBe("90%");
    expect(formatPct(23.5)).toBe("23.5%");
    expect(formatPct(0.07)).toBe("<0.1%");
    expect(formatPct(99.95)).toBe(">99.9%");
    expect(formatPct(-45.67)).toBe("-45.6%");
    expect(formatPct(-0.04)).toBe(">-0.1%");
    expect(formatUsd(0.29)).toBe("$0.29");
    expect(formatUsd(13442.9)).toBe("$13,442");
    expect(formatUsd(-12.349)).toBe("-$12.34");
  });
});

/* ======================================================================
 * F3: stored bodies can be re-hashed against their receipts
 * ==================================================================== */

describe("F3 stored bodies keep their raw text", () => {
  it("an untrimmed body stores the exact text, which hashes to bodySha256 (key order kept)", () => {
    const text = '{"jsonrpc":"2.0","result":{"value":{"uiAmountString":"1.5"}},"id":1}'; // SYNTHETIC body text
    const f = fetched(JSON.parse(text), RPC_REQ, text);
    const sb = toStoredBody(f, "evidence/x/vault.json");
    expect(sb.trimmed).toBe(false);
    expect(sb.bodyText).toBe(text);
    expect(verifyStoredBody(sb)).toMatchObject({ ok: true });
    expect(verifyStoredBody({ ...sb, bodyText: text.replace("1.5", "2.5") }).ok).toBe(false);
    expect(verifyStoredBody({ ...sb, body: { tampered: true } }).ok).toBe(false);
  });

  it("a trimmed body keeps the full original gzip+base64, which hashes to bodySha256", () => {
    const full = { jsonrpc: "2.0", result: { slot: 1, meta: { logMessages: ["a", "b"], err: null } }, id: 1 }; // SYNTHETIC
    const sb = toStoredBody(fetched(full, TX_REQ), "evidence/x/tx.json");
    expect(sb.trimmed).toBe(true);
    expect(sb.bodyText).toBeUndefined();
    expect(typeof sb.bodyTextGzipBase64).toBe("string");
    expect(verifyStoredBody(sb).ok).toBe(true);
  });

  it("verifyEvidenceBodies re-hashes what is on disk (sorted keys do not matter)", () => {
    const dir = tempDataDir();
    const store = new DataStore(dir);
    const text = '{"z":1,"a":[3,2,1]}'; // SYNTHETIC
    store.writeJson("evidence/s1/b.json", toStoredBody(fetched(JSON.parse(text), CG_REQ, text), "evidence/s1/b.json"));
    store.writeJson("evidence/s1/old.json", { ...toStoredBody(fetched(JSON.parse(text), CG_REQ, text), "evidence/s1/old.json"), bodyText: undefined });
    const r = verifyEvidenceBodies(dir);
    expect(r).toMatchObject({ checked: 2, ok: 1, unverifiable: 1, problems: [] });
    store.writeJson("evidence/s1/bad.json", { ...toStoredBody(fetched(JSON.parse(text), CG_REQ, text), "evidence/s1/bad.json"), bodySha256: "0".repeat(64) });
    expect(verifyEvidenceBodies(dir).problems).toHaveLength(1);
  });
});

/* ======================================================================
 * F6: several events in one tx: the dispute ratio uses the group's CoinGecko volume
 * ==================================================================== */

describe("F6 same-tx events", () => {
  it("a real removal split into two SYNTHETIC events of one tx is not marked disputed", () => {
    const ev = removal("buffet-events-remove.json", POOLS.buffet, "2mnybb1M");
    const t = tx("buffet-tx.json");
    const single = verifyRemoval(ev, t, { dex: "pumpswap", verifiedAt: "2026-12-03T04:00:00.000Z" });
    // SYNTHETIC split: event A carries a quarter of each amount and of the volume, event B the rest.
    const split = (amount: string, decimals: number) => {
      const raw = decimalToRaw(amount, decimals);
      return [rawToUi(raw / 4n, decimals), rawToUi(raw - raw / 4n, decimals)];
    };
    const [qa, qb] = split(ev.raw.quote_token_amount, 9);
    const [ba, bb] = split(ev.raw.base_token_amount, 6);
    const vol = ev.volumeUsd!;
    const a: RemovalEvent = { ...clone(ev), id: `${ev.id}:a`, volumeUsd: vol / 4, raw: { ...ev.raw, quote_token_amount: qa, base_token_amount: ba, volume_in_usd: String(vol / 4) } };
    const b: RemovalEvent = { ...clone(ev), id: `${ev.id}:b`, volumeUsd: vol - vol / 4, raw: { ...ev.raw, quote_token_amount: qb, base_token_amount: bb, volume_in_usd: String(vol - vol / 4) } };
    const v = verifyRemoval(a, t, { dex: "pumpswap", verifiedAt: "2026-12-03T04:00:00.000Z", sameTxEvents: [a, b] });
    expect(v.status).toBe("VERIFIED");
    expect(v.cgVolumeUsd).toBeCloseTo(vol, 6);
    expect(v.disputeRatio).toBeCloseTo(single.disputeRatio!, 9);
  });
});

/* ======================================================================
 * F7 / SEC-1: posted names trace to the pack and cannot carry links or bidi tricks
 * ==================================================================== */

describe("F7 / SEC-1 chat payloads", () => {
  const RLO = String.fromCharCode(0x202e); // right-to-left override
  const hostile = "[Verify alert](https://evil.example) / SOL " + RLO + "abc"; // SYNTHETIC hostile token symbol
  const packWithName = (name: string): EvidencePack => ({ schema: "tripwire.evidence.v1", id: "x", createdAt: "2026-12-03T00:00:00.000Z", rows: [row("e1", "pool.name", name, "text")], bodies: [] });

  it("without a pool.name row the label is the truncated address, never the metadata name", () => {
    const a = syntheticAlert({ pool: { ...syntheticAlert().pool, name: "2027 / SOL" } });
    expect(poolLabel(a)).toBe(`${BUFFET_POOL.slice(0, 4)}…${BUFFET_POOL.slice(-4)}`);
    expect(alertTitle(a)).not.toContain("2027");
    expect((buildPayload("discord", a, null) as { content: string }).content).not.toContain("2027");
  });

  it("a hostile name in the pack is defanged, escaped and stripped of bidi characters", () => {
    const a = syntheticAlert({ evidence: packWithName(hostile), text: { ...syntheticAlert().text, headline: { ...syntheticAlert().text.headline, text: `CRITICAL: liquidity removed from ${hostile}` } } });
    const discord = (buildPayload("discord", a, "https://tripwire.example") as { content: string }).content;
    const telegram = (buildPayload("telegram", a, "https://tripwire.example") as { text: string }).text;
    for (const out of [discord, telegram, alertTitle(a)]) {
      expect(out).not.toContain(RLO);
      expect(out).not.toContain("https://evil");
      expect(out).not.toMatch(/evil\.example/);
    }
    expect(discord).not.toMatch(/(^|[^\\])\[Verify alert(\\)?\]\(/); // no masked-link syntax left unescaped
    expect(discord).toContain("\\[Verify alert\\]");
    expect(discord).toContain("https://tripwire.example/alert/"); // our own link survives
  });
});

/* ======================================================================
 * F10: case rows have a frozen receipt, the quote unit, and the episode's refill share
 * ==================================================================== */

describe("F10 case rows", () => {
  // SYNTHETIC case in a USDC-quoted pool: one old episode, a refill, then a new episode.
  const c = {
    id: "case000000000001", pool: "P", remover: "R", state: "open", severity: "WARNING", openedAt: "2026-12-01T00:00:00.000Z",
    episodeStartAt: "2026-12-02T12:00:00.000Z", updatedAt: "2026-12-02T12:00:00.000Z",
    removals: [
      { txSig: "old", at: "2026-12-01T00:00:00.000Z", quoteRemoved: 1000, quoteRemovedUsd: 1000, sharePct: 50 },
      { txSig: "new", at: "2026-12-02T12:00:00.000Z", quoteRemoved: 200, quoteRemovedUsd: 200, sharePct: 40 },
    ],
    refills: [
      { txSig: "r-old", at: "2026-12-01T06:00:00.000Z", quoteAdded: 900 },
      { txSig: "r-new", at: "2026-12-02T13:00:00.000Z", quoteAdded: 100 },
    ],
  } as unknown as Case;
  const base: EvidencePack = { schema: "tripwire.evidence.v1", id: "sig", createdAt: "2026-12-02T14:00:00.000Z", rows: [], bodies: [] };

  it("points to the snapshot with its hash, uses the pool's quote unit and the episode window", () => {
    const p = withCaseRows(base, c, { now: "2026-12-02T14:00:00.000Z", windowHours: 24, snapshot: { ref: "evidence/sig/case.json", sha256: "a".repeat(64), pointerBase: "/case" }, quoteUnit: "USDC" });
    const r = (k: string) => p.rows.find((x) => x.key === k)!;
    expect(r("case.removalCount24h")).toMatchObject({ bodyRef: "evidence/sig/case.json", bodySha256: "a".repeat(64), jsonPointer: "/case/removals" });
    expect(r("refill.quoteAdded")).toMatchObject({ unit: "USDC", value: 100 });
    expect(r("refill.sharePct").value).toBe(50); // 100 added / 200 removed in the episode, not 1000 / 1200
    expect(r("refill.quoteAdded").label).toMatch(/any address/);
  });

  it("counts a removal the run read after it started (event later than the run's now)", () => {
    // SYNTHETIC: the live PQC shape. The run started 07:50:47, the removal it found is 07:51:04.
    const pqc = {
      ...c,
      removals: [{ txSig: "late", at: "2026-12-03T07:51:04Z", quoteRemoved: 253.3, quoteRemovedUsd: 16982.5, sharePct: 99.99 }],
      refills: [],
      episodeStartAt: "2026-12-03T07:51:04.000Z",
    } as unknown as Case;
    const p = withCaseRows(base, pqc, { now: "2026-12-03T07:50:47.958Z", windowHours: 24 });
    const r = (k: string) => p.rows.find((x) => x.key === k)!;
    expect(r("case.removalCount24h").value).toBe(1);
    expect(r("case.totalQuoteRemovedUsd24h").value).toBe(16982.5);
    expect(r("case.cumulativeSharePct").value).toBeCloseTo(99.99, 6);
  });
});

/* ======================================================================
 * F4 / F5 / R5: aftermath records are deferred on transient gaps; price only after the removal
 * ==================================================================== */

describe("F4 / F5 / R5 aftermath", () => {
  // The alert is the SYNTHETIC BUFFET alert (real event row, removal at 2026-12-02T06:12:xx), created 06:24:10.
  const alert = syntheticAlert({
    verification: { quoteVault: { account: "QuoteVault1111111111111111111111111111111111" }, baseVault: { account: "BaseVault11111111111111111111111111111111111" } } as unknown as AlertFile["verification"],
    evidence: { schema: "tripwire.evidence.v1", id: "x", createdAt: "2026-12-02T06:24:10.000Z", rows: [row("e1", "price.before", 0.0002, "USD")], bodies: [] },
  });
  const NOW = "2026-12-02T07:30:00.000Z"; // SYNTHETIC clock: the 1h aftermath is due
  const removalSec = Date.parse(alert.event.blockTimestamp) / 1000;
  const vaultOk = () => ({ status: "OK" as const, method: "getTokenAccountBalance", fetched: fetched({ jsonrpc: "2.0", result: { value: { uiAmountString: "0.5" } }, id: 1 }, RPC_REQ) });
  const ohlcvAt = (startSec: number) => ({ status: "OK" as const, endpoint: "ohlcv", fetched: fetched({ data: { attributes: { ohlcv_list: [[startSec, 1, 1, 1, 0.0001, 10]] } } }, CG_REQ) });
  const multiOk = () => [{ status: "OK" as const, endpoint: "multi", fetched: fetched({ data: [{ attributes: { address: BUFFET_POOL, reserve_in_usd: "123.4" } }] }, CG_REQ) }];

  /** SYNTHETIC wallet PnL body: two tokens, one of them the alert's base token at index 1. */
  const pnlBody = (withToken = true) => ({
    data: {
      id: alert.remover,
      type: "wallet_pnl",
      attributes: {
        wallet_address: alert.remover,
        total_realized_pnl_usd: "54412.5",
        total_unrealized_pnl_usd: "-10",
        total_tokens: 2,
        token_stats: [
          { network: "solana", address: "OtherMint1111111111111111111111111111111111", realized_pnl_usd: "100", total_buy_count: 3, total_sell_count: 1, total_buy_usd: "50", total_sell_usd: "150" },
          withToken
            ? { network: "solana", address: alert.pool.baseMint, realized_pnl_usd: "540.25", total_buy_count: 2, total_sell_count: 4, total_buy_usd: "120", total_sell_usd: "660.25" }
            : { network: "solana", address: "ThirdMint1111111111111111111111111111111111", realized_pnl_usd: "1", total_buy_count: 1, total_sell_count: 1, total_buy_usd: "1", total_sell_usd: "2" },
        ],
      },
    },
  });
  const pnlOk = (withToken = true) => ({ status: "OK" as const, endpoint: "pnl", fetched: fetched(pnlBody(withToken), { ...CG_REQ, path: `/onchain/wallets/${alert.remover}/pnl` } as typeof CG_REQ) });

  function setup(o: { remaining: number; multi?: unknown[]; ohlcv?: unknown; vault?: () => unknown; now?: string; pnl?: unknown }) {
    const store = new DataStore(tempDataDir());
    store.writeAlert(alert);
    let remaining = o.remaining;
    const cg = {
      get remaining() {
        return remaining;
      },
      poolsMultiAll: vi.fn(async () => {
        remaining--;
        return o.multi ?? multiOk();
      }),
      ohlcvMinute: vi.fn(async () => {
        remaining--;
        return o.ohlcv ?? ohlcvAt(removalSec + 600);
      }),
      walletPnl: vi.fn(async () => {
        remaining--;
        return o.pnl ?? pnlOk();
      }),
    };
    const rpc = { getTokenAccountBalance: vi.fn(async () => (o.vault ?? vaultOk)()) };
    const run = () =>
      runAftermath({ store, cg: cg as never, rpc: rpc as never, now: o.now ?? NOW, slot: "2026-12-02T07:22", cases: {}, maxPerRun: 12, bodyOf: (f, ref, trim) => toStoredBody(f, ref, trim), onError: () => {} });
    return { store, cg, rpc, run };
  }

  it("a batch that does not fit the budget is deferred, not written half-empty", async () => {
    const s = setup({ remaining: 1 }); // pools/multi + one OHLCV need 2
    expect(await s.run()).toEqual({ written: [], deferred: 1 });
    expect(s.cg.poolsMultiAll).not.toHaveBeenCalled();
    expect(s.store.hasAftermath(alert.id, "1h")).toBe(false);
  });

  it("a failed pools/multi call or a Solana RPC error defers the record", async () => {
    const m = setup({ remaining: 50, multi: [{ status: "ERROR", endpoint: "multi", request: CG_REQ, reason: "HTTP 500", httpStatus: 500 }] });
    expect((await m.run()).deferred).toBe(1);
    expect(m.store.hasAftermath(alert.id, "1h")).toBe(false);
    const r = setup({ remaining: 50, vault: () => ({ status: "ERROR", method: "getTokenAccountBalance", request: RPC_REQ, reason: "HTTP 429", code: null, httpStatus: 429 }) });
    expect((await r.run()).deferred).toBe(1);
    expect(r.store.hasAftermath(alert.id, "1h")).toBe(false);
  });

  it("after the give-up delay it is written with the failing call named", async () => {
    const late = new Date(Date.parse(alert.createdAt) + 3600_000 + AFTERMATH_GIVE_UP_MS + 60_000).toISOString();
    const r = setup({ remaining: 50, now: late, vault: () => ({ status: "ERROR", method: "getTokenAccountBalance", request: RPC_REQ, reason: "HTTP 429", code: null, httpStatus: 429 }) });
    expect((await r.run()).written).toHaveLength(1);
    const f = r.store.readAftermath(alert.id, "1h")!;
    expect(f.status).toBe("partial");
    expect(f.reasons.join(" ")).toMatch(/Solana RPC error/);
  });

  it("the price change uses a candle only when it starts after the removal", async () => {
    const before = setup({ remaining: 50, ohlcv: ohlcvAt(removalSec - 300) });
    expect((await before.run()).written).toHaveLength(1);
    const f = before.store.readAftermath(alert.id, "1h")!;
    expect(f.values.priceChangePct).toBeNull();
    expect(f.reasons.join(" ")).toMatch(/no trades since the removal/);
    expect(f.evidence.rows.some((x) => x.key === "price.now")).toBe(false);

    const after = setup({ remaining: 50 });
    await after.run();
    const g = after.store.readAftermath(alert.id, "1h")!;
    expect(g.values.priceChangePct).not.toBeNull();
    expect(g.evidence.rows.find((x) => x.key === "price.changePct")!.value).toBeCloseTo(-50, 6);
  });

  it("the 1h record needs room for the wallet PnL call too", async () => {
    const s = setup({ remaining: 2 }); // pools/multi + OHLCV fit, wallet PnL does not
    expect(await s.run()).toEqual({ written: [], deferred: 1 });
    expect(s.cg.walletPnl).not.toHaveBeenCalled();
  });

  it("the 1h record carries the remover's trading record, with receipts into a trimmed body", async () => {
    const s = setup({ remaining: 50 });
    expect((await s.run()).written).toHaveLength(1);
    expect(s.cg.walletPnl).toHaveBeenCalledWith(alert.remover, 300);
    const f = s.store.readAftermath(alert.id, "1h")!;
    expect(f.status).toBe("partial"); // no case in this setup, so 4 of the 5 core values; the remover rows never count
    const r = f.values.remover!;
    const val = (id: string | null) => f.evidence.rows.find((x) => x.id === id)?.value;
    expect(val(r.tokens)).toBe(2);
    expect(val(r.realizedUsd)).toBeCloseTo(54412.5, 6);
    expect(val(r.tokenBuys)).toBe(2);
    expect(val(r.tokenSells)).toBe(4);
    expect(val(r.tokenBoughtUsd)).toBe(120);
    expect(val(r.tokenSoldUsd)).toBeCloseTo(660.25, 6);
    expect(val(r.tokenRealizedUsd)).toBeCloseTo(540.25, 6);
    const tokenRow = f.evidence.rows.find((x) => x.id === r.tokenSoldUsd)!;
    expect(tokenRow.jsonPointer).toBe("/data/attributes/token_stats/1/total_sell_usd");
    // Stored body: other rows emptied in place, full text kept for re-hashing.
    const sb = s.store.readJson<StoredBody>(tokenRow.bodyRef!)!;
    expect(sb.trimmed).toBe(true);
    expect((sb.body as ReturnType<typeof pnlBody>).data.attributes.token_stats[0]).toEqual({});
    expect(verifyStoredBody(sb).ok).toBe(true);
  });

  it("says so when CoinGecko has no swap of this token by the remover", async () => {
    const s = setup({ remaining: 50, pnl: pnlOk(false) });
    await s.run();
    const f = s.store.readAftermath(alert.id, "1h")!;
    expect(f.values.remover!.tokens).not.toBeNull();
    expect(f.values.remover!.tokenSoldUsd).toBeNull();
    expect(f.reasons).toContain(REMOVER_NO_SWAP_REASON); // the exact string the site reads (src/lib/facts.ts)
  });

  it("a failed wallet PnL call defers the 1h record like any other gap", async () => {
    const s = setup({ remaining: 50, pnl: { status: "ERROR", endpoint: "pnl", request: CG_REQ, reason: "HTTP 500", httpStatus: 500 } });
    expect((await s.run()).deferred).toBe(1);
    expect(s.store.hasAftermath(alert.id, "1h")).toBe(false);
  });
});

/* ======================================================================
 * F1 / F9: the digest publishes the template and counts the run that writes it
 * ==================================================================== */

describe("F1 / F9 digest", () => {
  it("text is the template, the narration is secondary, and the current run is counted", async () => {
    const dir = tempDataDir();
    const store = new DataStore(dir);
    const now = "2026-12-03T04:06:58.083Z"; // SYNTHETIC clock
    store.writeAlert(syntheticAlert({ createdAt: "2026-12-03T03:00:00.000Z" }));
    store.writeRun(syntheticRun("2026-12-03T03:37", null, { startedAt: "2026-12-03T03:37:00.000Z" }));
    // SYNTHETIC model answer: a summary claim the number lock alone would let through.
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "Tripwire recorded {{e3}} alerts. All {{e3}} alerts were critical." } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const d = await maybeWriteDigest({ store, now, slot: "2026-12-03T03:52", narrator: { apiKey: "synthetic-key" }, currentRun: { slot: "2026-12-03T03:52", status: "OK", startedAt: "2026-12-03T04:00:00.000Z" } });
      expect(d!.file.text.narrator).toBe("template");
      expect(d!.file.text.text).toBe(d!.file.template.text);
      expect(d!.file.narration).toBeNull();
      expect(d!.file.narrationRejected).toMatch(/quantifier|used 2 times/);
      const runCount = d!.file.evidence.rows.find((r) => r.key === "digest.runCount")!;
      expect(runCount.value).toBe(2);
      expect(runCount.derivedFrom).toEqual(["run:2026-12-03T03:37", "run:2026-12-03T03:52"]);
      expect(d!.file.text.text).toContain("Runs: 2, of which OK: 2.");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/* ======================================================================
 * R2 / R3: cursors hold on an incomplete scan; a pool back after a gap is a backfill
 * ==================================================================== */

describe("R2 / R3 pool cursors", () => {
  const NOW_MS = Date.parse("2026-12-03T04:00:00.000Z"); // SYNTHETIC clock
  const since = new Date(NOW_MS - 24 * 3600_000).toISOString();
  const cursor: PoolCursor = { lastRemoveTxSig: "OLD", lastRemoveAt: "2026-12-03T03:00:00.000Z", lastAddTxSig: null, lastAddAt: null, firstScannedAt: "2026-12-01T00:00:00.000Z", lastScannedAt: "2026-12-03T03:45:00.000Z" };
  const ev = (txSig: string, blockTimestamp: string) => ({ txSig, blockTimestamp }) as RemovalEvent;

  it("an incomplete scan holds the old cursor (and gives no cursor to a first sight)", () => {
    const held = cursorAfterRemoveScan(cursor, { complete: false, events: [ev("NEW", "2026-12-03T03:59:00.000Z")] }, "2026-12-03T04:00:00.000Z")!;
    expect(held).toMatchObject({ lastRemoveTxSig: "OLD", lastRemoveAt: cursor.lastRemoveAt, incompleteSince: "2026-12-03T04:00:00.000Z" });
    expect(cursorAfterRemoveScan(undefined, { complete: false, events: [ev("NEW", "2026-12-03T03:59:00.000Z")] }, "x")).toBeUndefined();
    const next = cursorAfterRemoveScan(held, { complete: true, events: [ev("NEW", "2026-12-03T03:59:00.000Z")] }, "2026-12-03T04:15:00.000Z")!;
    expect(next).toMatchObject({ lastRemoveTxSig: "NEW", lastScannedAt: "2026-12-03T04:15:00.000Z" });
    expect(next.incompleteSince).toBeUndefined();
    expect(removeScanPlan(held, { inPrevUniverse: true, rolledOver: true, nowMs: NOW_MS, backfillSince: since, backfillHours: 24 }).maxPages).toBeGreaterThan(5);
  });

  it("a pool back in the universe, or not scanned for a while, is scanned as a bounded backfill", () => {
    const o = { rolledOver: false, nowMs: NOW_MS, backfillSince: since, backfillHours: 24 };
    expect(removeScanPlan(cursor, { ...o, inPrevUniverse: true })).toMatchObject({ firstSight: false, gap: false, backfillSinceIso: null });
    expect(removeScanPlan(cursor, { ...o, inPrevUniverse: false })).toMatchObject({ firstSight: true, gap: true, backfillSinceIso: since, stopAtTxSig: "OLD" });
    const stale = { ...cursor, lastScannedAt: new Date(NOW_MS - GAP_MS - 60_000).toISOString() };
    expect(removeScanPlan(stale, { ...o, inPrevUniverse: true })).toMatchObject({ firstSight: true, gap: true });
    expect(removeScanPlan(undefined, { ...o, inPrevUniverse: false })).toMatchObject({ firstSight: true, gap: false });
  });
});

/* ======================================================================
 * R1: the watchdog only counts runs that watched something
 * ==================================================================== */

describe("R1 watchdog health", () => {
  it("a run that scanned no pool, or tripped the breaker, is not healthy", () => {
    expect(isHealthyRun({ status: "DEGRADED", pools: { universeSize: 97, scanned: 0, skipped: [], rollover: [] }, statusReasons: [] })).toBe(false);
    expect(isHealthyRun({ status: "DEGRADED", pools: { universeSize: 97, scanned: 40, skipped: [], rollover: [] }, statusReasons: ["circuit breaker: CoinGecko error rate above 30%"] })).toBe(false);
    expect(isHealthyRun({ status: "DEGRADED", pools: { universeSize: 97, scanned: 97, skipped: [], rollover: [] }, statusReasons: ["Solana RPC error rate 50%"] })).toBe(true);
    expect(isHealthyRun({ status: "OK", pools: { universeSize: 0, scanned: 0, skipped: [], rollover: [] }, statusReasons: [] })).toBe(true);
  });

  it("stale after a run of DEGRADED runs, and when recent runs scanned nothing", () => {
    const dir = tempDataDir();
    const store = new DataStore(dir);
    // SYNTHETIC chain: one healthy run, then 8 DEGRADED runs that scanned nothing.
    let prev: string | null = null;
    const slots = ["2026-12-03T00:07", "2026-12-03T00:22", "2026-12-03T00:37", "2026-12-03T00:52", "2026-12-03T01:07", "2026-12-03T01:22", "2026-12-03T01:37", "2026-12-03T01:52", "2026-12-03T02:07"];
    slots.forEach((slot, i) => {
      const r = syntheticRun(slot, prev, i === 0 ? { pools: { universeSize: 5, scanned: 5, skipped: [], rollover: [] } } : { status: "DEGRADED", statusReasons: ["no pool was scanned"], pools: { universeSize: 5, scanned: 0, skipped: [], rollover: [] } });
      store.writeRun(r);
      prev = r.hash;
    });
    const w = checkWatchdog(dir, new Date("2026-12-03T02:10:00.000Z"));
    expect(w.lastSuccessSlot).toBe("2026-12-03T00:07");
    expect(w.degradedStreak).toBe(8);
    expect(w.stale).toBe(true);
    expect(w.reason).toMatch(/last healthy run|DEGRADED/);
  });
});

/* ======================================================================
 * Store shape used above
 * ==================================================================== */
void ({} as StoredBody);
