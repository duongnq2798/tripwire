/**
 * Builders for act/ tests.
 *
 * SYNTHETIC: run files and alert files below are constructed by hand for storage/hash/outbox tests. Where an
 * alert needs a removal event, the event row is the REAL BUFFET row from test/fixtures/buffet-events-remove.json;
 * every other alert field (severity, text, verification stub) is synthetic and labelled as such.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { afterAll } from "vitest";
import { ATTRIBUTION_TEXT } from "../../agent/types";
import type { AlertFile, LiquidityEventRaw, RemovalEvent, RunFile, StoredBody, VerifiedRemoval } from "../../agent/types";
import { sealAlert, sealRun } from "../../agent/act/store";

const APP = path.resolve(__dirname, "..", "..");
const TMP_ROOT = path.join(APP, ".data", "test-tmp");
const made: string[] = [];

/** Fresh temp data dir under apps/tripwire/.data/test-tmp (gitignored); removed after the file's tests. */
export function tempDataDir(): string {
  mkdirSync(TMP_ROOT, { recursive: true });
  const d = mkdtempSync(path.join(TMP_ROOT, "act-"));
  made.push(d);
  return d;
}

afterAll(() => {
  for (const d of made) {
    // Only ever delete directories this file created under .data/test-tmp.
    if (path.relative(TMP_ROOT, d).startsWith("..")) continue;
    rmSync(d, { recursive: true, force: true });
  }
});

/* ---------------- Real fixture data ---------------- */

const buffetEvents = JSON.parse(readFileSync(path.join(APP, "test", "fixtures", "buffet-events-remove.json"), "utf8")) as StoredBody;
const buffetRow = (buffetEvents.body as { data: Array<{ id: string; attributes: LiquidityEventRaw }> }).data[0];

export const BUFFET_POOL = "7ubHeKYycMAPennvz9HQwjrNxzcQr8Khz3SxHdih5G1X";
export const BUFFET_SIG = buffetRow.attributes.tx_hash;
export const BUFFET_REMOVER = buffetRow.attributes.tx_from_address;

/** The real BUFFET removal event (fixture), as a RemovalEvent. */
export function buffetEvent(): RemovalEvent {
  const r = buffetRow.attributes;
  return {
    id: buffetRow.id,
    pool: BUFFET_POOL,
    kind: "remove",
    raw: r,
    provenance: { request: buffetEvents.request, fetchedAt: buffetEvents.fetchedAt, bodySha256: buffetEvents.bodySha256 },
    jsonPointer: "/data/0/attributes",
    bodyRef: buffetEvents.ref,
    txSig: r.tx_hash,
    from: r.tx_from_address,
    blockNumber: r.block_number,
    blockTimestamp: r.block_timestamp,
    baseAmount: Number(r.base_token_amount),
    quoteAmount: Number(r.quote_token_amount),
    basePriceUsd: r.base_token_price_in_usd == null ? null : Number(r.base_token_price_in_usd),
    quotePriceUsd: r.quote_token_price_in_usd == null ? null : Number(r.quote_token_price_in_usd),
    volumeUsd: r.volume_in_usd == null ? null : Number(r.volume_in_usd),
  };
}

/* ---------------- SYNTHETIC builders ---------------- */

/** SYNTHETIC alert (storage/outbox/feed tests only). `id` defaults to the real BUFFET tx signature. */
export function syntheticAlert(over: Partial<Omit<AlertFile, "hash">> = {}): AlertFile {
  const event = buffetEvent();
  const verification = { txSig: event.txSig, status: "VERIFIED", note: "SYNTHETIC stub" } as unknown as VerifiedRemoval;
  return sealAlert({
    schema: "tripwire.alert.v1",
    id: event.txSig,
    slot: "2026-12-02T06:22",
    createdAt: "2026-12-02T06:24:10.000Z",
    pool: { address: BUFFET_POOL, dex: "pumpswap", name: "BUFFET / SOL", baseMint: event.raw.base_token_address, quoteMint: event.raw.quote_token_address, quoteSymbol: "SOL", poolCreatedAt: null, origin: null },
    remover: event.from,
    caseId: "synthetic-case-1",
    severity: "CRITICAL",
    rulesFired: ["V", "R2"],
    hits: [],
    disputed: false,
    backfilled: true,
    event,
    verification,
    removerActivity: null,
    poolNow: { reportedReserveUsdEvidenceId: null, quoteVaultNowEvidenceId: null, baseVaultNowEvidenceId: null },
    evidence: { schema: "tripwire.evidence.v1", id: event.txSig, createdAt: "2026-12-02T06:24:10.000Z", rows: [], bodies: [] },
    text: {
      headline: { templateId: "synthetic", source: "SYNTHETIC headline {{e1}}", text: "SYNTHETIC headline text", narrator: "template" },
      body: { templateId: "synthetic", source: "SYNTHETIC body", text: "SYNTHETIC body text", narrator: "template" },
    },
    policyVersion: "v1",
    attribution: ATTRIBUTION_TEXT,
    ...over,
  });
}

/** SYNTHETIC run file for chain tests, sealed with `prevHash`. */
export function syntheticRun(slot: string, prevHash: string | null, over: Partial<RunFile> = {}): RunFile {
  const at = `${slot}:00.000Z`;
  return sealRun(
    {
      schema: "tripwire.run.v1",
      slot,
      scheduledAt: at,
      startedAt: at,
      finishedAt: at,
      durationMs: 1234,
      trigger: "fixtures",
      status: "OK",
      statusReasons: [],
      policyVersion: "v1",
      agentCommit: null,
      calls: { coingecko: { total: 0, byEndpoint: {}, capped: false }, rpc: { total: 0, byMethod: {} } },
      pools: { universeSize: 0, scanned: 0, skipped: [], rollover: [] },
      inputs: { observationsRef: "", observationsSha256: "", prevStateRef: "", prevStateSha256: "" },
      findings: [],
      alerts: [],
      unverified: [],
      pending: [],
      errors: [],
      latency: [],
      memoSig: null,
      anchor: { status: "not-configured", memo: null, attempts: 0, lastError: null },
      attribution: ATTRIBUTION_TEXT,
      ...over,
    },
    prevHash,
  );
}
