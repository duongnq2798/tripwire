/**
 * Listing index for the site: index/runs.json and index/alerts.json.
 *
 * raw.githubusercontent.com has no directory listing, so the site cannot discover run slots or alert ids on the
 * data branch by itself. These two files list them. They are rebuilt in full from the files on disk on every
 * publish (no incremental state, no clock): the same data dir always gives byte-identical index files, and a
 * missed publish heals on the next one.
 *
 * The index is a table of contents, not a source of numbers: the site displays numbers only from the alert's
 * evidence rows or the run file itself (each with a receipt). Values copied here are for sorting and filtering.
 */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import type { AlertFile, AnchorStatus, Base58, Dex, Iso, QuoteSymbol, RuleId, RunFile, RunStatus, Severity, Sha256Hex, SlotId } from "../types";
import { DataStore, runRef } from "./store";

export const INDEX_RUNS_REF = "index/runs.json";
export const INDEX_ALERTS_REF = "index/alerts.json";

export interface RunIndexEntry {
  slot: SlotId;
  /** Data-dir-relative path of the run file. */
  ref: string;
  status: RunStatus;
  statusReasons: string[];
  trigger: RunFile["trigger"];
  scheduledAt: Iso;
  startedAt: Iso;
  finishedAt: Iso;
  durationMs: number;
  attempt: number;
  /** Refs of earlier attempts of this slot (runs/.../HHMM.r{n}.json), oldest first. */
  archivedAttempts: string[];
  alerts: number;
  findings: number;
  unverified: number;
  pending: number;
  poolsScanned: number;
  poolsSkipped: number;
  /** Kept-on-watch pools found unchanged on Solana (no CoinGecko call); absent before the quiet gate. */
  poolsQuiet?: number;
  universeSize: number;
  hash: Sha256Hex;
  prevHash: Sha256Hex | null;
  memoSig: Base58 | null;
  anchorStatus: AnchorStatus;
  policyVersion: string;
  /** Measured detection latency per alert (RunFile.latency, same order): CoinGecko block_timestamp → commit. */
  latencySeconds: number[];
}

export interface AlertIndexEntry {
  id: Base58;
  ref: string;
  slot: SlotId;
  createdAt: Iso;
  /** CoinGecko block_timestamp of the removal event. */
  eventAt: Iso;
  severity: Severity;
  rulesFired: RuleId[];
  pool: Base58;
  dex: Dex;
  baseMint: Base58;
  quoteSymbol: QuoteSymbol;
  remover: Base58;
  caseId: string;
  disputed: boolean;
  backfilled: boolean;
  /** For sorting/filtering only; the site renders the share from the alert's `sharePct` evidence row. */
  sharePct: number | null;
  hash: Sha256Hex;
}

export interface RunsIndex {
  schema: "tripwire.index.runs.v1";
  /** Ascending by slot. */
  runs: RunIndexEntry[];
  attribution: "Data by CoinGecko API";
}

export interface AlertsIndex {
  schema: "tripwire.index.alerts.v1";
  /** Newest first (createdAt desc, then id asc), the same order as the feeds. */
  alerts: AlertIndexEntry[];
  attribution: "Data by CoinGecko API";
}

export function runIndexEntry(run: RunFile, archivedAttempts: string[]): RunIndexEntry {
  return {
    slot: run.slot,
    ref: runRef(run.slot),
    status: run.status,
    statusReasons: [...(run.statusReasons ?? [])],
    trigger: run.trigger,
    scheduledAt: run.scheduledAt,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    durationMs: run.durationMs,
    attempt: run.attempt ?? 1,
    archivedAttempts,
    alerts: run.alerts.length,
    findings: run.findings.length,
    unverified: run.unverified.length,
    pending: run.pending.length,
    poolsScanned: run.pools.scanned,
    poolsSkipped: run.pools.skipped.length,
    ...(run.pools.quiet?.length ? { poolsQuiet: run.pools.quiet.length } : {}),
    universeSize: run.pools.universeSize,
    hash: run.hash,
    prevHash: run.prevHash,
    memoSig: run.memoSig,
    anchorStatus: run.anchor?.status ?? "pending",
    policyVersion: run.policyVersion,
    latencySeconds: (run.latency ?? []).map((l) => l.seconds),
  };
}

export function alertIndexEntry(a: AlertFile): AlertIndexEntry {
  return {
    id: a.id,
    ref: `alerts/${a.id}.json`,
    slot: a.slot,
    createdAt: a.createdAt,
    eventAt: a.event.blockTimestamp,
    severity: a.severity,
    rulesFired: [...a.rulesFired],
    pool: a.pool.address,
    dex: a.pool.dex,
    baseMint: a.pool.baseMint,
    quoteSymbol: a.pool.quoteSymbol,
    remover: a.remover,
    caseId: a.caseId,
    disputed: a.disputed,
    backfilled: a.backfilled,
    sharePct: a.verification?.sharePct ?? null,
    hash: a.hash,
  };
}

/** Archived attempts on disk for every slot: "runs/2026-12-03/0407.r1.json" → slot "2026-12-03T04:07". */
function archivedAttemptsBySlot(dir: string): Map<SlotId, string[]> {
  const out = new Map<SlotId, string[]>();
  const runsDir = path.join(dir, "runs");
  if (!existsSync(runsDir)) return out;
  for (const day of readdirSync(runsDir).sort()) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    for (const f of readdirSync(path.join(runsDir, day)).sort()) {
      const m = /^(\d{2})(\d{2})\.r(\d+)\.json$/.exec(f);
      if (!m) continue;
      const slot = `${day}T${m[1]}:${m[2]}`;
      const list = out.get(slot) ?? [];
      list.push(`runs/${day}/${f}`);
      out.set(slot, list);
    }
  }
  for (const [k, v] of out) out.set(k, v.sort((a, b) => attemptNo(a) - attemptNo(b)));
  return out;
}

function attemptNo(ref: string): number {
  return Number(/\.r(\d+)\.json$/.exec(ref)?.[1] ?? 0);
}

export function buildRunsIndex(store: DataStore): RunsIndex {
  const archived = archivedAttemptsBySlot(store.dir);
  const runs: RunIndexEntry[] = [];
  for (const slot of store.listRunSlots()) {
    const run = store.readRun(slot);
    if (run) runs.push(runIndexEntry(run, archived.get(slot) ?? []));
  }
  return { schema: "tripwire.index.runs.v1", runs, attribution: "Data by CoinGecko API" };
}

export function buildAlertsIndex(store: DataStore, alerts: AlertFile[] = store.listAlerts()): AlertsIndex {
  const sorted = [...alerts].sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? 1 : -1));
  return { schema: "tripwire.index.alerts.v1", alerts: sorted.map(alertIndexEntry), attribution: "Data by CoinGecko API" };
}

/** Rebuilds index/runs.json and index/alerts.json from the data dir. Returns the refs written. */
export function writeIndex(store: DataStore): { refs: string[]; runs: number; alerts: number } {
  const runs = buildRunsIndex(store);
  const alerts = buildAlertsIndex(store);
  store.writeJson(INDEX_RUNS_REF, runs);
  store.writeJson(INDEX_ALERTS_REF, alerts);
  return { refs: [INDEX_RUNS_REF, INDEX_ALERTS_REF], runs: runs.runs.length, alerts: alerts.alerts.length };
}
