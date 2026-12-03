/**
 * The data store: State and every file under DATA_DIR (the `data` branch checkout in Actions).
 *
 * Layout (spec section 8):
 *   state/universe.json  state/cursors.json  state/cases.json  state/outbox.json
 *   state/pending.json   state/anchor-pending.json  state/seen.json  (the rest of State)
 *   runs/YYYY-MM-DD/HHMM.json                                  (RunFile, hash-chained)
 *   runs/YYYY-MM-DD/HHMM.observations.json / HHMM.prev-state.json   (decide() inputs for replay)
 *   alerts/{sig}.json                                          (immutable once written)
 *   evidence/{packId}/pack.json + bodies at their StoredBody.ref
 *   aftermath/{sig}-{1h|24h}.json                              (immutable once written)
 *   chain/head.json
 *
 * Hashes: RunFile.hash = sha256(canonicalJson(run without hash, memoSig, anchor)); prevHash = hash of the run
 * with the greatest slot before this one. AlertFile.hash = sha256(canonicalJson(alert without hash)).
 * Files are written pretty-printed with sorted keys (stable diffs); hashes never depend on file formatting.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, unlinkSync } from "node:fs";
import path from "node:path";
import { sha256Hex } from "../lib/http";
import { alertHashPreimage, anchorMemo, canonicalJson, runHashPreimage, sortKeysDeep } from "./canonical";
import { verifyStoredBody } from "../sources/stored";
import type {
  AftermathFile,
  AlertFile,
  AnchorStatus,
  Base58,
  Case,
  ChainHead,
  DecideState,
  EvidencePack,
  Iso,
  Observations,
  OutboxItem,
  PendingVerification,
  PoolCursor,
  RunFile,
  SeenTx,
  Sha256Hex,
  SlotId,
  State,
  StoredBody,
  Universe,
} from "../types";

export { canonicalJson } from "./canonical";

/* ======================================================================
 * Errors
 * ==================================================================== */

/** Writing a different body for an alert (or aftermath / frozen evidence) that already exists. */
export class ImmutableFileError extends Error {
  constructor(public ref: string) {
    super(`${ref} already exists with different content; it is immutable`);
    this.name = "ImmutableFileError";
  }
}
/** Kept as a named alias: alerts are the main immutable record. */
export const AlertImmutableError = ImmutableFileError;

/** A run write that would break the hash chain (bad hash, wrong prevHash, or rewriting an older slot). */
export class ChainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChainError";
  }
}

/* ======================================================================
 * Hashes and paths (pure)
 * ==================================================================== */

const SLOT_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/;
/** Base58 signature / address (alert ids are removal tx signatures). */
const SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{32,90}$/;
/** Evidence pack ids: "{sig}" or "{sig}-1h" / "{sig}-24h". */
const PACK_ID_RE = /^[1-9A-HJ-NP-Za-km-z]{32,90}(-(1h|24h))?$/;

export function hashCanonical(value: unknown): Sha256Hex {
  return sha256Hex(canonicalJson(value));
}

export function runHash(run: Omit<RunFile, "hash" | "memoSig" | "anchor"> & Partial<RunFile>): Sha256Hex {
  return sha256Hex(runHashPreimage(run));
}

export function alertHash(alert: Omit<AlertFile, "hash"> & Partial<Pick<AlertFile, "hash">>): Sha256Hex {
  return sha256Hex(alertHashPreimage(alert));
}

/** Sets prevHash and hash on a run (memoSig/anchor are outside the hash and may be filled later). */
export function sealRun(run: Omit<RunFile, "hash" | "prevHash"> & Partial<Pick<RunFile, "hash" | "prevHash">>, prevHash: Sha256Hex | null): RunFile {
  const withPrev = { ...run, prevHash } as RunFile;
  return { ...withPrev, hash: runHash(withPrev) };
}

export function sealAlert(alert: Omit<AlertFile, "hash"> & Partial<Pick<AlertFile, "hash">>): AlertFile {
  const a = { ...alert } as AlertFile;
  return { ...a, hash: alertHash(a) };
}

export function assertSlot(slot: string): asserts slot is SlotId {
  if (!SLOT_RE.test(slot)) throw new Error(`invalid slot id "${slot}" (expected YYYY-MM-DDTHH:MM)`);
}

/** "2026-12-06T14:22" → "runs/2026-12-06/1422" (no extension). */
function runBase(slot: SlotId): string {
  assertSlot(slot);
  const m = SLOT_RE.exec(slot)!;
  return `runs/${m[1]}/${m[2]}${m[3]}`;
}

/** Data-dir-relative path of a slot's run file, e.g. "runs/2026-12-06/1422.json". */
export function runRef(slot: SlotId): string {
  return `${runBase(slot)}.json`;
}

export function alertRef(sig: Base58): string {
  assertSig(sig);
  return `alerts/${sig}.json`;
}

export function aftermathRef(sig: Base58, horizon: "1h" | "24h"): string {
  assertSig(sig);
  return `aftermath/${sig}-${horizon}.json`;
}

export function evidencePackRef(packId: string): string {
  if (!PACK_ID_RE.test(packId)) throw new Error(`invalid evidence pack id "${packId}"`);
  return `evidence/${packId}/pack.json`;
}

function assertSig(sig: string) {
  if (!SIG_RE.test(sig)) throw new Error(`invalid signature/id "${sig.slice(0, 100)}"`);
}

export function emptyState(): State {
  return { schema: "tripwire.state.v1", universe: null, cursors: {}, cases: {}, seen: {}, outbox: [], pending: [], anchorPending: [], chainHead: null };
}

/* ======================================================================
 * File helpers
 * ==================================================================== */

function serialize(value: unknown): string {
  return JSON.stringify(sortKeysDeep(value), null, 2) + "\n";
}

/** Write via temp file + rename so a crash never leaves a half-written JSON file. */
function writeFileAtomic(abs: string, text: string): void {
  mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, text, "utf8");
  try {
    renameSync(tmp, abs);
  } catch (e) {
    // Windows can refuse a rename over a file another process holds open (EPERM/EBUSY): fall back.
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") throw e;
    writeFileSync(abs, text, "utf8");
    try {
      unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  }
}

function readJsonFile<T>(abs: string): T | null {
  if (!existsSync(abs)) return null;
  const text = readFileSync(abs, "utf8");
  try {
    return JSON.parse(text) as T;
  } catch (e) {
    throw new Error(`corrupt JSON in ${abs}: ${(e as Error).message}`);
  }
}

/* ======================================================================
 * DataStore
 * ==================================================================== */

export type WriteOnceResult = "created" | "unchanged";

export class DataStore {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = path.resolve(dir);
  }

  /** Absolute path of a data-dir-relative ref; refuses anything that escapes the data dir. */
  resolveRef(ref: string): string {
    if (path.isAbsolute(ref) || ref.includes("\\")) throw new Error(`ref must be relative with forward slashes: ${ref}`);
    const abs = path.resolve(this.dir, ref);
    const rel = path.relative(this.dir, abs);
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`ref escapes the data dir: ${ref}`);
    return abs;
  }

  readJson<T>(ref: string): T | null {
    return readJsonFile<T>(this.resolveRef(ref));
  }

  writeJson(ref: string, value: unknown): void {
    writeFileAtomic(this.resolveRef(ref), serialize(value));
  }

  /** Non-JSON file (feed.xml). Same path checks and atomic write. */
  writeText(ref: string, text: string): void {
    writeFileAtomic(this.resolveRef(ref), text);
  }

  exists(ref: string): boolean {
    return existsSync(this.resolveRef(ref));
  }

  /** Write a file that may never change once it exists: identical content is a no-op, different content throws. */
  writeOnce(ref: string, value: unknown): WriteOnceResult {
    const existing = this.readJson<unknown>(ref);
    if (existing !== null) {
      if (canonicalJson(existing) === canonicalJson(value)) return "unchanged";
      throw new ImmutableFileError(ref);
    }
    this.writeJson(ref, value);
    return "created";
  }

  /* ---------------- State ---------------- */

  /** Loads state/*.json and chain/head.json. Missing files give empty defaults; corrupt files throw. */
  loadState(): State {
    const s = emptyState();
    s.universe = this.readJson<Universe | null>("state/universe.json") ?? null;
    s.cursors = this.readJson<Record<Base58, PoolCursor>>("state/cursors.json") ?? {};
    s.cases = this.readJson<Record<string, Case>>("state/cases.json") ?? {};
    s.seen = this.readJson<Record<Base58, SeenTx>>("state/seen.json") ?? {};
    s.outbox = this.readJson<OutboxItem[]>("state/outbox.json") ?? [];
    s.pending = this.readJson<PendingVerification[]>("state/pending.json") ?? [];
    s.anchorPending = this.readJson<SlotId[]>("state/anchor-pending.json") ?? [];
    s.chainHead = this.readChainHead();
    return s;
  }

  /**
   * Writes state/*.json. Does NOT write chain/head.json: the head is owned by writeRun()/updateRunAnchor(),
   * so a stale in-memory head can never overwrite a newer one.
   */
  saveState(state: State): void {
    this.writeJson("state/universe.json", state.universe);
    this.writeJson("state/cursors.json", state.cursors);
    this.writeJson("state/cases.json", state.cases);
    this.writeJson("state/seen.json", state.seen ?? {});
    this.writeOutbox(state.outbox);
    this.writeJson("state/pending.json", state.pending);
    this.writeJson("state/anchor-pending.json", state.anchorPending);
  }

  /** Outbox alone (written before and after each send: write-ahead). */
  writeOutbox(outbox: OutboxItem[]): void {
    this.writeJson("state/outbox.json", outbox);
  }

  readChainHead(): ChainHead | null {
    return this.readJson<ChainHead>("chain/head.json");
  }

  /* ---------------- Runs ---------------- */

  /** All run slots on disk, ascending. */
  listRunSlots(): SlotId[] {
    const runsDir = path.join(this.dir, "runs");
    if (!existsSync(runsDir)) return [];
    const slots: SlotId[] = [];
    for (const day of readdirSync(runsDir)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      for (const f of readdirSync(path.join(runsDir, day))) {
        const m = /^(\d{2})(\d{2})\.json$/.exec(f);
        if (m) slots.push(`${day}T${m[1]}:${m[2]}`);
      }
    }
    return slots.sort();
  }

  readRun(slot: SlotId): RunFile | null {
    return this.readJson<RunFile>(runRef(slot));
  }

  /**
   * Keeps an earlier attempt of a slot before a re-run overwrites runs/.../HHMM.json: the file is copied
   * unchanged (its hash stays valid) to runs/.../HHMM.r{attempt}.json. Returns that ref.
   */
  archiveRunAttempt(run: RunFile): string {
    const ref = `${runBase(run.slot)}.r${run.attempt ?? 1}.json`;
    this.writeOnce(ref, run);
    return ref;
  }

  /**
   * The prevHash a run for `slot` must carry: the stored hash of the run with the greatest slot before it,
   * or null when there is none. Throws if a newer slot already exists (an old slot cannot be rewritten
   * without breaking every later link).
   */
  prevHashFor(slot: SlotId): Sha256Hex | null {
    assertSlot(slot);
    const slots = this.listRunSlots();
    const newer = slots.filter((s) => s > slot);
    if (newer.length) throw new ChainError(`cannot write run ${slot}: newer run ${newer[newer.length - 1]} exists`);
    const older = slots.filter((s) => s < slot);
    if (!older.length) return null;
    const prev = this.readRun(older[older.length - 1]);
    if (!prev) throw new ChainError(`run ${older[older.length - 1]} unreadable`);
    return prev.hash;
  }

  /**
   * Writes runs/YYYY-MM-DD/HHMM.json and advances chain/head.json. Re-running the same slot overwrites only
   * that slot's file (its prevHash is the same predecessor). Throws ChainError when the run's hash does not
   * match its content, its prevHash is not the predecessor's hash, or a newer slot exists.
   */
  writeRun(run: RunFile, now: Iso = new Date().toISOString()): { ref: string; overwritten: boolean; head: ChainHead } {
    const ref = runRef(run.slot);
    const computed = runHash(run);
    if (run.hash !== computed) throw new ChainError(`run ${run.slot}: hash ${run.hash} does not match content (${computed}); use sealRun()`);
    const expectedPrev = this.prevHashFor(run.slot);
    if (run.prevHash !== expectedPrev) {
      throw new ChainError(`run ${run.slot}: prevHash ${run.prevHash} but predecessor hash is ${expectedPrev}`);
    }
    const overwritten = this.exists(ref);
    this.writeJson(ref, run);
    const head = this.writeHeadFor(run, now);
    return { ref, overwritten, head };
  }

  /**
   * Records the memo result on a stored run. Only memoSig and anchor change (both outside the hash).
   * Updates chain/head.json when the run is the head.
   */
  updateRunAnchor(slot: SlotId, patch: { memoSig: Base58 | null; anchor: RunFile["anchor"] }, now: Iso = new Date().toISOString()): RunFile {
    const run = this.readRun(slot);
    if (!run) throw new Error(`no run file for slot ${slot}`);
    const next: RunFile = { ...run, memoSig: patch.memoSig, anchor: patch.anchor };
    if (runHash(next) !== run.hash) throw new ChainError(`run ${slot}: stored hash does not match content; refusing to update`);
    this.writeJson(runRef(slot), next);
    const slots = this.listRunSlots();
    if (slots[slots.length - 1] === slot) this.writeHeadFor(next, now);
    return next;
  }

  private writeHeadFor(run: RunFile, now: Iso): ChainHead {
    const head: ChainHead = {
      slot: run.slot,
      hash: run.hash,
      memoSig: run.memoSig,
      anchorStatus: run.anchor?.status ?? ("pending" as AnchorStatus),
      updatedAt: now,
    };
    this.writeJson("chain/head.json", head);
    return head;
  }

  /**
   * Stores decide() inputs for `pnpm replay` beside the run file and returns RunFile.inputs.
   * The sha256 values are over canonicalJson of each value.
   */
  writeRunInputs(slot: SlotId, observations: Observations, prevState: DecideState, attempt = 1): RunFile["inputs"] {
    // A re-run of a slot (attempt 2, 3, ...) stores its inputs beside the earlier attempt's, never over them.
    const base = attempt > 1 ? `${runBase(slot)}.a${attempt}` : runBase(slot);
    const observationsRef = `${base}.observations.json`;
    const prevStateRef = `${base}.prev-state.json`;
    this.writeJson(observationsRef, observations);
    this.writeJson(prevStateRef, prevState);
    return {
      observationsRef,
      observationsSha256: hashCanonical(observations),
      prevStateRef,
      prevStateSha256: hashCanonical(prevState),
    };
  }

  /** Reads a run's stored decide() inputs and checks their hashes. */
  readRunInputs(run: RunFile): { observations: Observations; prevState: DecideState } {
    const observations = this.readJson<Observations>(run.inputs.observationsRef);
    const prevState = this.readJson<DecideState>(run.inputs.prevStateRef);
    if (!observations || !prevState) throw new Error(`run ${run.slot}: stored inputs missing`);
    if (hashCanonical(observations) !== run.inputs.observationsSha256) throw new Error(`run ${run.slot}: observations hash mismatch`);
    if (hashCanonical(prevState) !== run.inputs.prevStateSha256) throw new Error(`run ${run.slot}: prev-state hash mismatch`);
    return { observations, prevState };
  }

  /* ---------------- Alerts ---------------- */

  hasAlert(sig: Base58): boolean {
    return this.exists(alertRef(sig));
  }

  readAlert(sig: Base58): AlertFile | null {
    return this.readJson<AlertFile>(alertRef(sig));
  }

  /**
   * Writes alerts/{sig}.json once. Same content again → "unchanged"; different content → ImmutableFileError.
   * The alert's `hash` must match its content (use sealAlert()).
   */
  writeAlert(alert: AlertFile): WriteOnceResult {
    if (alert.hash !== alertHash(alert)) throw new Error(`alert ${alert.id}: hash does not match content; use sealAlert()`);
    return this.writeOnce(alertRef(alert.id), alert);
  }

  /** Every alert on disk, newest first (createdAt desc, then id). */
  listAlerts(): AlertFile[] {
    const dir = path.join(this.dir, "alerts");
    if (!existsSync(dir)) return [];
    const out: AlertFile[] = [];
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".json")) continue;
      const a = readJsonFile<AlertFile>(path.join(dir, f));
      if (a) out.push(a);
    }
    return out.sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? 1 : -1));
  }

  /* ---------------- Evidence ---------------- */

  /**
   * Writes evidence/{pack.id}/pack.json and each body at its `ref` (which must be under evidence/{pack.id}/).
   * Before the alert (or aftermath) that owns the pack exists, a re-run may replace the files; once it exists
   * the pack is frozen and only identical content is accepted.
   */
  writeEvidence(pack: EvidencePack, bodies: StoredBody[]): string[] {
    const packRef = evidencePackRef(pack.id);
    const prefix = `evidence/${pack.id}/`;
    const frozen = this.isPackFrozen(pack.id);
    const refs: string[] = [];
    for (const b of bodies) {
      if (!b.ref.startsWith(prefix) || b.ref === packRef) throw new Error(`body ref ${b.ref} must be under ${prefix}`);
      this.resolveRef(b.ref);
    }
    for (const b of bodies) {
      if (frozen) this.writeOnce(b.ref, b);
      else this.writeJson(b.ref, b);
      refs.push(b.ref);
    }
    if (frozen) this.writeOnce(packRef, pack);
    else this.writeJson(packRef, pack);
    refs.push(packRef);
    return refs;
  }

  readEvidencePack(packId: string): EvidencePack | null {
    return this.readJson<EvidencePack>(evidencePackRef(packId));
  }

  private isPackFrozen(packId: string): boolean {
    const m = /^(.+)-(1h|24h)$/.exec(packId);
    if (m) return this.exists(aftermathRef(m[1], m[2] as "1h" | "24h"));
    return this.hasAlert(packId);
  }

  /* ---------------- Aftermath ---------------- */

  hasAftermath(sig: Base58, horizon: "1h" | "24h"): boolean {
    return this.exists(aftermathRef(sig, horizon));
  }

  readAftermath(sig: Base58, horizon: "1h" | "24h"): AftermathFile | null {
    return this.readJson<AftermathFile>(aftermathRef(sig, horizon));
  }

  /** aftermath/{sig}-{horizon}.json, written once (a separate record; the alert is never edited). */
  writeAftermath(file: AftermathFile): WriteOnceResult {
    return this.writeOnce(aftermathRef(file.alertId, file.horizon), file);
  }
}

/* ======================================================================
 * Chain verification
 * ==================================================================== */

export interface ChainProblem {
  slot: SlotId | null;
  ref: string;
  problem: string;
}

export interface ChainVerification {
  ok: boolean;
  runs: number;
  firstSlot: SlotId | null;
  lastSlot: SlotId | null;
  /** Recomputed hash of the last run. */
  headHash: Sha256Hex | null;
  /** Anything here makes ok=false. */
  problems: ChainProblem[];
  /** Informational (e.g. decide() inputs not stored, head memo not yet recorded). */
  warnings: ChainProblem[];
  /** Evidence receipts re-hashed (bodies and case snapshots). */
  bodies: { checked: number; ok: number; unverifiable: number };
}

/**
 * Walks every run file under `dir` in slot order and checks: the stored hash equals the recomputed hash, each
 * prevHash equals the recomputed hash of the previous run (the first run's prevHash is null), the anchor memo
 * (when set) names this slot and hash, stored decide() inputs match their hashes, and chain/head.json points at
 * the last run.
 */
export function verifyChain(dir: string): ChainVerification {
  const store = new DataStore(dir);
  const problems: ChainProblem[] = [];
  const warnings: ChainProblem[] = [];
  const slots = store.listRunSlots();
  let prevComputed: Sha256Hex | null = null;
  let lastComputed: Sha256Hex | null = null;

  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const ref = runRef(slot);
    let run: RunFile | null;
    try {
      run = store.readRun(slot);
    } catch (e) {
      problems.push({ slot, ref, problem: (e as Error).message });
      prevComputed = null;
      continue;
    }
    if (!run) continue;
    if (run.slot !== slot) problems.push({ slot, ref, problem: `file is at ${slot} but says slot ${run.slot}` });
    const computed = runHash(run);
    if (computed !== run.hash) problems.push({ slot, ref, problem: `hash mismatch: content hashes to ${computed}, file says ${run.hash}` });
    if (i === 0) {
      if (run.prevHash !== null) problems.push({ slot, ref, problem: `first run has prevHash ${run.prevHash} but no predecessor` });
    } else if (run.prevHash !== prevComputed) {
      problems.push({ slot, ref, problem: `prevHash ${run.prevHash} does not match previous run's hash ${prevComputed}` });
    }
    if (run.anchor?.memo != null) {
      const expected = anchorMemo(run.slot, computed, run.alerts?.length ?? 0);
      if (run.anchor.memo !== expected) problems.push({ slot, ref, problem: `anchor memo "${run.anchor.memo}" does not match "${expected}"` });
    }
    if (run.inputs) {
      for (const [r, h, label] of [
        [run.inputs.observationsRef, run.inputs.observationsSha256, "observations"],
        [run.inputs.prevStateRef, run.inputs.prevStateSha256, "prev-state"],
      ] as const) {
        if (!r) continue;
        let v: unknown;
        try {
          v = store.readJson<unknown>(r);
        } catch (e) {
          problems.push({ slot, ref: r, problem: (e as Error).message });
          continue;
        }
        if (v === null) warnings.push({ slot, ref: r, problem: `${label} input not stored` });
        else if (hashCanonical(v) !== h) problems.push({ slot, ref: r, problem: `${label} input hash mismatch` });
      }
    }
    prevComputed = computed;
    lastComputed = computed;
  }

  let head: ChainHead | null = null;
  try {
    head = store.readChainHead();
  } catch (e) {
    problems.push({ slot: null, ref: "chain/head.json", problem: (e as Error).message });
  }
  const lastSlot = slots.length ? slots[slots.length - 1] : null;
  if (head) {
    if (head.slot !== lastSlot) problems.push({ slot: head.slot, ref: "chain/head.json", problem: `head slot ${head.slot} but last run is ${lastSlot}` });
    else if (head.hash !== lastComputed) problems.push({ slot: head.slot, ref: "chain/head.json", problem: `head hash ${head.hash} does not match last run ${lastComputed}` });
  } else if (lastSlot) {
    warnings.push({ slot: null, ref: "chain/head.json", problem: "no chain head file" });
  }

  // Evidence receipts: every stored body's raw text must hash to its bodySha256; case snapshots to their hash.
  const bodies = verifyEvidenceBodies(dir);
  problems.push(...bodies.problems);
  if (bodies.unverifiable) {
    warnings.push({ slot: null, ref: "evidence/", problem: `${bodies.unverifiable} stored bodies carry no raw response text (written before it was stored, or recorded fixtures): their bodySha256 cannot be re-hashed` });
  }

  // Alerts whose slot has no run file (e.g. a job killed between writing the alert and the run file).
  const runSlots = new Set(slots);
  for (const a of store.listAlerts()) {
    if (!runSlots.has(a.slot)) warnings.push({ slot: a.slot, ref: alertRef(a.id), problem: `alert names slot ${a.slot}, which has no run file` });
  }

  return {
    ok: problems.length === 0,
    runs: slots.length,
    firstSlot: slots[0] ?? null,
    lastSlot,
    headHash: lastComputed,
    problems,
    warnings,
    bodies: { checked: bodies.checked, ok: bodies.ok, unverifiable: bodies.unverifiable },
  };
}

/** Re-hashes every evidence body (tripwire.body.v1) and case snapshot under dir/evidence. */
export function verifyEvidenceBodies(dir: string): { checked: number; ok: number; unverifiable: number; problems: ChainProblem[] } {
  const root = path.join(dir, "evidence");
  const out = { checked: 0, ok: 0, unverifiable: 0, problems: [] as ChainProblem[] };
  if (!existsSync(root)) return out;
  for (const packDir of readdirSync(root, { withFileTypes: true })) {
    if (!packDir.isDirectory()) continue;
    for (const f of readdirSync(path.join(root, packDir.name))) {
      if (!f.endsWith(".json") || f === "pack.json") continue;
      const ref = `evidence/${packDir.name}/${f}`;
      let v: { schema?: string; case?: unknown; caseSha256?: string };
      try {
        v = JSON.parse(readFileSync(path.join(root, packDir.name, f), "utf8"));
      } catch (e) {
        out.problems.push({ slot: null, ref, problem: `unreadable: ${(e as Error).message}` });
        continue;
      }
      if (v.schema === "tripwire.case-snapshot.v1") {
        out.checked++;
        if (hashCanonical(v.case) === v.caseSha256) out.ok++;
        else out.problems.push({ slot: null, ref, problem: "case snapshot does not hash to its caseSha256" });
        continue;
      }
      if (v.schema !== "tripwire.body.v1") continue;
      out.checked++;
      const c = verifyStoredBody(v as unknown as StoredBody);
      if (c.ok === true) out.ok++;
      else if (c.ok === null) out.unverifiable++;
      else out.problems.push({ slot: null, ref, problem: `receipt check failed: ${c.reason}` });
    }
  }
  return out;
}
