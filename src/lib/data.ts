/**
 * Typed, cached loaders for the agent's data branch. Server only.
 *
 * Source (decided per request from the environment):
 *  - DATA_BRANCH_RAW_BASE set (e.g. https://raw.githubusercontent.com/duongnq2798/tripwire/data): files are
 *    fetched from GitHub raw.
 *  - unset: files are read from DATA_DIR (default ./.data, the agent's local output).
 *
 * Caching (Cache Components, `use cache`):
 *  - live files (state/, chain/head.json, index/, feed.json, runs/*.json that can be re-run or get an anchor):
 *    revalidated every 15 min (the agent's own cadence);
 *  - write-once files (alerts/, evidence/, aftermath/, archived attempts runs/*.rN.json): cached for good once
 *    found; a 404 is cached for 5 min only (aftermath appears later).
 *
 * Listing: raw.githubusercontent has no directory listing, so runs and alerts are discovered from
 * index/runs.json and index/alerts.json (written by agent/act/index.ts in the publish phase). When an index is
 * missing, local mode lists the directories; remote mode falls back to chain/head.json (runs) and feed.json
 * (alerts) and says so via `IndexResult.source`.
 *
 * The site never calls CoinGecko and holds no key.
 */
import "server-only";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { cacheLife } from "next/cache";
import type { AlertIndexEntry, AlertsIndex, RunIndexEntry, RunsIndex } from "../../agent/act/index";
import { alertIndexEntry, runIndexEntry } from "../../agent/act/index";
import type {
  AftermathFile,
  AlertFile,
  Base58,
  Case,
  ChainHead,
  DigestFile,
  EvidencePack,
  PendingVerification,
  PoolCursor,
  RunFile,
  SeenTx,
  SlotId,
  StoredBody,
  Universe,
} from "../../agent/types";

export type { AlertIndexEntry, RunIndexEntry } from "../../agent/act/index";

/* ======================================================================
 * Source
 * ==================================================================== */

export type DataSource = { kind: "remote"; base: string } | { kind: "local"; dir: string };

export function dataSource(): DataSource {
  const raw = process.env.DATA_BRANCH_RAW_BASE?.trim();
  if (raw) return { kind: "remote", base: raw.replace(/\/+$/, "") };
  const dir = process.env.DATA_DIR?.trim() || path.join(/*turbopackIgnore: true*/ process.cwd(), ".data");
  return { kind: "local", dir: path.resolve(/*turbopackIgnore: true*/ dir) };
}

/**
 * Public URL of a data-branch file, for receipts ("stored body") and the browser Verify.
 * Remote: the raw GitHub URL. Local: this site's /data/{ref} route, which serves the same bytes.
 */
export function publicDataUrl(ref: string): string {
  assertRef(ref);
  const src = dataSource();
  return src.kind === "remote" ? `${src.base}/${ref}` : `/data/${ref}`;
}

/** Base for client components that build data URLs themselves (Verify). */
export function publicDataBase(): string {
  const src = dataSource();
  return src.kind === "remote" ? src.base : "/data";
}

const REF_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.\/-]*\.(json|xml)$/;

/** Data-branch refs are relative, forward-slash, no "..", .json or .xml. Throws otherwise. */
export function assertRef(ref: string): void {
  if (!REF_RE.test(ref) || ref.split("/").some((p) => p === ".." || p === "." || p === "")) {
    throw new Error(`invalid data ref "${ref.slice(0, 120)}"`);
  }
}

export function isValidRef(ref: string): boolean {
  try {
    assertRef(ref);
    return true;
  } catch {
    return false;
  }
}

/** Thrown when the data source cannot be reached (network, 5xx). A missing file is `null`, not an error. */
export class DataUnreachableError extends Error {
  constructor(public ref: string, detail: string) {
    super(`data unreachable for ${ref}: ${detail}`);
    this.name = "DataUnreachableError";
  }
}

/** One read of a data-branch file; exported for tests only (pages go through the cached readers below). */
export async function fetchText(ref: string, timeoutMs: number = FETCH_TIMEOUT_MS): Promise<string | null> {
  assertRef(ref);
  const src = dataSource();
  if (src.kind === "local") {
    try {
      return await readFile(path.join(/*turbopackIgnore: true*/ src.dir, ...ref.split("/")), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new DataUnreachableError(ref, (e as Error).message);
    }
  }
  // A stalled data branch must reach the designed "unreachable" state, not hang the page or the API: the whole
  // request, body included, is bounded by FETCH_TIMEOUT_MS and a timeout is reported as unreachable.
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const res = await fetch(`${src.base}/${ref}`, { headers: { accept: "application/json, text/plain" }, signal });
    if (res.status === 404) return null;
    if (!res.ok) throw new DataUnreachableError(ref, `HTTP ${res.status}`);
    return await res.text();
  } catch (e) {
    if (e instanceof DataUnreachableError) throw e;
    const name = (e as Error)?.name;
    if (name === "TimeoutError" || name === "AbortError") throw new DataUnreachableError(ref, `no answer within ${timeoutMs / 1000} s`);
    throw new DataUnreachableError(ref, (e as Error).message);
  }
}

/** Upper bound for one data-branch read (request and body). */
export const FETCH_TIMEOUT_MS = 8_000;

/** Raw text of a live file (revalidated every 15 min). */
export async function readLiveText(ref: string): Promise<string | null> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 900, expire: 86_400 });
  return fetchText(ref);
}

/** Raw text of a write-once file (cached for good once found; a 404 is retried after 5 min). */
export async function readImmutableText(ref: string): Promise<string | null> {
  "use cache";
  const text = await fetchText(ref);
  if (text === null) cacheLife({ stale: 60, revalidate: 300, expire: 3600 });
  else cacheLife("max");
  return text;
}

function parse<T>(ref: string, text: string | null): T | null {
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch (e) {
    throw new Error(`corrupt JSON in ${ref}: ${(e as Error).message}`);
  }
}

export async function readLiveJson<T>(ref: string): Promise<T | null> {
  return parse<T>(ref, await readLiveText(ref));
}

export async function readImmutableJson<T>(ref: string): Promise<T | null> {
  return parse<T>(ref, await readImmutableText(ref));
}

/* ======================================================================
 * Paths
 * ==================================================================== */

const SLOT_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/;
const SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{32,90}$/;

export function isSlot(s: string): s is SlotId {
  return SLOT_RE.test(s);
}
export function isSig(s: string): boolean {
  return SIG_RE.test(s);
}

/** "2026-12-03T04:37" → "runs/2026-12-03/0437.json". */
export function runRefFor(slot: SlotId): string {
  const m = SLOT_RE.exec(slot);
  if (!m) throw new Error(`invalid slot "${slot}"`);
  return `runs/${m[1]}/${m[2]}${m[3]}.json`;
}
export const alertRefFor = (sig: Base58) => {
  if (!isSig(sig)) throw new Error("invalid signature");
  return `alerts/${sig}.json`;
};

/* ======================================================================
 * Single files
 * ==================================================================== */

export const getChainHead = () => readLiveJson<ChainHead>("chain/head.json");
export const getUniverse = () => readLiveJson<Universe>("state/universe.json");
export const getCases = async () => (await readLiveJson<Record<string, Case>>("state/cases.json")) ?? {};
export const getSeen = async () => (await readLiveJson<Record<Base58, SeenTx>>("state/seen.json")) ?? {};
export const getPending = async () => (await readLiveJson<PendingVerification[]>("state/pending.json")) ?? [];
export const getCursors = async () => (await readLiveJson<Record<Base58, PoolCursor>>("state/cursors.json")) ?? {};
export const getAnchorPending = async () => (await readLiveJson<SlotId[]>("state/anchor-pending.json")) ?? [];
export const getFeed = () => readLiveJson<FeedJson>("feed.json");

/** A run file (live: a re-run or an anchor update rewrites it). */
export async function getRun(slot: SlotId): Promise<RunFile | null> {
  if (!isSlot(slot)) return null;
  return readLiveJson<RunFile>(runRefFor(slot));
}

/** An archived attempt (runs/.../HHMM.rN.json), write-once. */
export async function getRunAttempt(ref: string): Promise<RunFile | null> {
  if (!/^runs\/\d{4}-\d{2}-\d{2}\/\d{4}\.r\d+\.json$/.test(ref)) return null;
  return readImmutableJson<RunFile>(ref);
}

export async function getAlert(sig: Base58): Promise<AlertFile | null> {
  if (!isSig(sig)) return null;
  return readImmutableJson<AlertFile>(alertRefFor(sig));
}

/** evidence/{packId}/pack.json (alert packs are frozen once the alert exists). */
export async function getEvidencePack(packId: string): Promise<EvidencePack | null> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,90}(-(1h|24h))?$/.test(packId)) return null;
  return readImmutableJson<EvidencePack>(`evidence/${packId}/pack.json`);
}

/** A stored response body by its ref (e.g. "evidence/<sig>/tx.json"). */
export async function getStoredBody(ref: string): Promise<StoredBody | null> {
  if (!ref.startsWith("evidence/") || !isValidRef(ref)) return null;
  return readImmutableJson<StoredBody>(ref);
}

/**
 * Which field of a stored body hashes to its bodySha256: "text" (bodyText), "gzip" (bodyTextGzipBase64, gunzipped)
 * or "none" (stored before the 3 Dec storage fix without the raw response; the hash cannot be recomputed from the
 * file). null when the body is missing or unreadable. Cached as a small value so receipts can say it cheaply.
 */
export async function storedBodyRawKind(ref: string): Promise<"text" | "gzip" | "none" | null> {
  "use cache";
  try {
    const sb = await getStoredBody(ref);
    if (!sb) {
      cacheLife({ stale: 60, revalidate: 300, expire: 3600 });
      return null;
    }
    cacheLife("max");
    return typeof sb.bodyText === "string" ? "text" : typeof sb.bodyTextGzipBase64 === "string" ? "gzip" : "none";
  } catch {
    cacheLife({ stale: 60, revalidate: 300, expire: 300 });
    return null;
  }
}

export async function getAftermath(sig: Base58, horizon: "1h" | "24h"): Promise<AftermathFile | null> {
  if (!isSig(sig)) return null;
  return readImmutableJson<AftermathFile>(`aftermath/${sig}-${horizon}.json`);
}

export async function getDigest(day: string): Promise<DigestFile | null> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  return readLiveJson<DigestFile>(`digests/${day}.json`);
}

/* ======================================================================
 * Listings (index)
 * ==================================================================== */

export interface IndexResult<T> {
  items: T[];
  /** Where the list came from: the agent's index, a local directory listing, or a partial remote fallback. */
  source: "index" | "local-listing" | "fallback-head" | "fallback-feed" | "empty";
}

/** Every run, ascending by slot. */
export async function listRuns(): Promise<IndexResult<RunIndexEntry>> {
  const idx = await readLiveJson<RunsIndex>("index/runs.json");
  const head = await getChainHead();
  if (idx) {
    const items = [...idx.runs];
    // The head is written in phase 1, the index in phase 2: a FAILED run (no publish) may be newer than the index.
    const last = items[items.length - 1];
    if (head && (!last || head.slot > last.slot)) {
      const run = await getRun(head.slot);
      if (run) items.push(runIndexEntry(run, (run.rerunOf ?? []).map((r) => r.ref)));
    }
    return { items, source: "index" };
  }
  return listRunsWithoutIndex(head);
}

async function listRunsWithoutIndex(head: ChainHead | null): Promise<IndexResult<RunIndexEntry>> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 900, expire: 86_400 });
  const src = dataSource();
  if (src.kind === "local") {
    const runsDir = path.join(/*turbopackIgnore: true*/ src.dir, "runs");
    let days: string[] = [];
    try {
      days = (await readdir(runsDir)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
    } catch {
      return { items: [], source: "empty" };
    }
    const items: RunIndexEntry[] = [];
    for (const day of days) {
      for (const f of (await readdir(path.join(/*turbopackIgnore: true*/ runsDir, day))).sort()) {
        const m = /^(\d{2})(\d{2})\.json$/.exec(f);
        if (!m) continue;
        const run = await getRun(`${day}T${m[1]}:${m[2]}`);
        if (run) items.push(runIndexEntry(run, (run.rerunOf ?? []).map((r) => r.ref)));
      }
    }
    return { items, source: "local-listing" };
  }
  if (!head) return { items: [], source: "empty" };
  const run = await getRun(head.slot);
  return { items: run ? [runIndexEntry(run, (run.rerunOf ?? []).map((r) => r.ref))] : [], source: "fallback-head" };
}

/**
 * Event time of an index entry (CoinGecko block_timestamp), NaN-safe. The index itself is sorted by createdAt (the
 * run's write time, identical for every alert of one run), which is not the order in which removals happened.
 */
function eventMs(a: AlertIndexEntry): number {
  const t = Date.parse(a.eventAt);
  return Number.isFinite(t) ? t : 0;
}

/** Newest removal first: event time descending, then id ascending (stable across runs). */
export function byEventDesc(a: AlertIndexEntry, b: AlertIndexEntry): number {
  const d = eventMs(b) - eventMs(a);
  if (d !== 0) return d;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Every alert, newest removal first (event time desc, then id). Every "newest" on the site reads this order. */
export async function listAlerts(): Promise<IndexResult<AlertIndexEntry>> {
  const idx = await readLiveJson<AlertsIndex>("index/alerts.json");
  if (idx) return { items: [...idx.alerts].sort(byEventDesc), source: "index" };
  return listAlertsWithoutIndex();
}

async function listAlertsWithoutIndex(): Promise<IndexResult<AlertIndexEntry>> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 900, expire: 86_400 });
  const src = dataSource();
  const ids: string[] = [];
  let source: IndexResult<AlertIndexEntry>["source"] = "empty";
  if (src.kind === "local") {
    try {
      for (const f of await readdir(path.join(/*turbopackIgnore: true*/ src.dir, "alerts"))) {
        const m = /^(.+)\.json$/.exec(f);
        if (m && isSig(m[1])) ids.push(m[1]);
      }
      source = "local-listing";
    } catch {
      return { items: [], source: "empty" };
    }
  } else {
    const feed = await getFeed();
    for (const it of feed?.items ?? []) if (isSig(it.id)) ids.push(it.id);
    source = ids.length ? "fallback-feed" : "empty";
  }
  const items: AlertIndexEntry[] = [];
  for (const id of ids) {
    const a = await getAlert(id);
    if (a) items.push(alertIndexEntry(a));
  }
  items.sort(byEventDesc);
  return { items, source };
}

/* ======================================================================
 * Feed shape (agent/act/feeds.ts JsonFeed, the fields the site reads)
 * ==================================================================== */

export interface FeedJson {
  items: Array<{ id: string; date_published: string; _tripwire: { severity: string; pool: string; backfilled: boolean; disputed: boolean } }>;
}
