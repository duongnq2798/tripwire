/**
 * Run verification, in the reader's browser (the /run/[slot] signature interaction). Pure apart from `fetch`
 * and WebCrypto, both injectable, so the same code runs in vitest against the stored files.
 *
 * Steps, each reported as it happens (never ahead of the work):
 *  1. fetch   the run file from the data branch (raw GitHub, or this site's /data route serving the same bytes)
 *  2. hash    sha256(runHashPreimage(run)) with WebCrypto, using agent/act/canonical.ts itself (not a port), and
 *             compare with the stored `hash`
 *  3. memo    when the run has a memo signature: getTransaction on public Solana RPC, find the Memo instruction,
 *             compare its text with "tripwire v1|{slot}|{recomputed hash}|alerts:{n}", the signer with the agent
 *             wallet, and meta.err with null. Without a memo signature: "not anchored yet", said why.
 *  4. chain   walk prev_hash back up to `depth` runs: find the file whose hash is prev_hash (index/runs.json maps
 *             hashes to files; archived attempts are searched too), recompute its hash, repeat. The walk ends at
 *             the first run (prev_hash null), at `depth`, or at the first break.
 *
 * Outcome: "match" when the hash and every walked link recompute (and the memo matches when one exists);
 * "mismatch" when anything recomputes differently; "partial" when something could not be checked (a memo that
 * the RPC could not return, a previous file missing from the index). A missing anchor is reported, not hidden,
 * and does not by itself block "match": the run file and chain are checkable without it.
 */
import { anchorMemo, runHashPreimage } from "../../agent/act/canonical";
import { MEMO_PROGRAM } from "../../agent/constants";
import type { RunFile, SlotId } from "../../agent/types";
import { runRefOf } from "./run-slot";
import { AGENT_WALLET } from "./site";

/**
 * Public Solana RPCs the browser asks for the memo transaction, in order; the first that returns it is used.
 * api.mainnet-beta.solana.com answers HTTP 403 to any request with a browser Origin header (checked 4 Dec 2026),
 * so an RPC that accepts browser calls (CORS, no key) comes first. No key is ever sent from the browser.
 */
export const PUBLIC_SOLANA_RPCS: readonly string[] = ["https://solana-rpc.publicnode.com", "https://api.mainnet-beta.solana.com"];
/** The deprecated v1 Memo program also writes memos; accepted when reading, never used by the agent. */
const MEMO_PROGRAM_V1 = "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo";

export type StepState = "waiting" | "running" | "ok" | "fail" | "unchecked";

export interface RunVerifyStep {
  id: "fetch" | "hash" | "memo" | "chain";
  label: string;
  state: StepState;
  detail: string;
}

export interface ChainLink {
  slot: SlotId;
  ref: string;
  /** The hash the newer run's prev_hash points at. */
  expected: string;
  /** What this browser computed for the file found (null when no file was found). */
  recomputed: string | null;
  state: "ok" | "fail" | "unchecked" | "genesis";
  detail: string;
}

export interface RunVerifySnapshot {
  phase: "fetching" | "hashing" | "memo" | "walking" | "match" | "partial" | "mismatch" | "unreachable";
  /** One short sentence for the live region. */
  note: string;
  steps: RunVerifyStep[];
  links: ChainLink[];
  runHash: { stored: string; recomputed: string } | null;
  memo: { sig: string; expected: string; found: string | null; signer: string | null; blockTime: number | null } | null;
  tamper: { field: string; from: string; to: string } | null;
}

export interface VerifyRunOptions {
  /** Data branch base URL (no trailing slash): raw GitHub, or "/data" on this site. */
  base: string;
  slot: SlotId;
  /** prev_hash links to walk (default 8). */
  depth?: number;
  rpcUrl?: string;
  /** Change one digit of the fetched copy before hashing, to show that a one-byte edit is caught. */
  tamper?: boolean;
  fetchImpl?: typeof fetch;
  onUpdate?: (s: RunVerifySnapshot) => void;
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** sha256 of a run file's canonical preimage, exactly as agent/act/store.ts computes RunFile.hash. */
export async function browserRunHash(run: object): Promise<string> {
  return sha256Hex(runHashPreimage(run));
}

class Unreachable extends Error {}

const short = (h: string) => `${h.slice(0, 12)}…`;

interface IndexRun {
  slot: SlotId;
  ref: string;
  hash: string;
  archivedAttempts?: string[];
}

export async function verifyRun(o: VerifyRunOptions): Promise<RunVerifySnapshot> {
  const f = o.fetchImpl ?? fetch;
  const depth = Math.max(0, Math.min(500, o.depth ?? 8));
  const s: RunVerifySnapshot = {
    phase: "fetching",
    note: "Fetching the run file",
    steps: [
      { id: "fetch", label: "Fetch the run file from the data branch", state: "running", detail: "" },
      { id: "hash", label: "Recompute its hash in your browser", state: "waiting", detail: "" },
      { id: "memo", label: "Compare with the memo on Solana", state: "waiting", detail: "" },
      { id: "chain", label: `Walk prev_hash back up to ${depth} runs`, state: "waiting", detail: "" },
    ],
    links: [],
    runHash: null,
    memo: null,
    tamper: null,
  };
  const step = (id: RunVerifyStep["id"]) => s.steps.find((x) => x.id === id)!;
  const emit = (phase: RunVerifySnapshot["phase"], note: string) => {
    s.phase = phase;
    s.note = note;
    o.onUpdate?.(structuredClone(s));
  };

  const getText = async (ref: string): Promise<string | null> => {
    let res: Response;
    try {
      res = await f(`${o.base}/${ref}`, { cache: "no-store" });
    } catch (e) {
      throw new Unreachable(`${ref}: ${(e as Error).message}`);
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new Unreachable(`${ref}: HTTP ${res.status}`);
    return res.text();
  };

  emit("fetching", "Fetching the run file");

  // 1. fetch
  const ref = runRefOf(o.slot);
  let run: RunFile;
  try {
    const text = await getText(ref);
    if (text === null) {
      step("fetch").state = "fail";
      step("fetch").detail = `${ref} is not on the data branch`;
      emit("unreachable", "The run file is not on the data branch. Nothing was concluded.");
      return s;
    }
    run = JSON.parse(text) as RunFile;
  } catch (e) {
    step("fetch").state = "fail";
    step("fetch").detail = e instanceof Error ? e.message : String(e);
    emit("unreachable", "Could not fetch the run file. Nothing was concluded.");
    return s;
  }
  step("fetch").state = "ok";
  step("fetch").detail = `${o.base}/${ref}`;

  if (o.tamper) {
    const from = run.durationMs;
    const to = typeof from === "number" ? from + 1 : 1;
    run = { ...run, durationMs: to };
    s.tamper = { field: "durationMs", from: String(from), to: String(to) };
  }

  // 2. hash
  step("hash").state = "running";
  emit("hashing", "Hashing the run file in your browser");
  const recomputed = await browserRunHash(run);
  s.runHash = { stored: run.hash, recomputed };
  const hashOk = recomputed === run.hash;
  step("hash").state = hashOk ? "ok" : "fail";
  step("hash").detail = hashOk ? "sha256 of the canonical JSON equals the stored hash" : "sha256 of the canonical JSON differs from the stored hash";
  if (!hashOk) {
    step("memo").state = "unchecked";
    step("memo").detail = "not checked: the run file does not match its own hash";
    step("chain").state = "unchecked";
    step("chain").detail = "not walked: the run file does not match its own hash";
    emit("mismatch", s.tamper ? "Does not match: the one-digit edit changed the hash, as it should" : "Does not match: the run file's hash recomputes differently");
    return s;
  }

  // 3. memo
  step("memo").state = "running";
  const expectedMemo = anchorMemo(run.slot, recomputed, run.alerts.length);
  let memoState: StepState;
  if (!run.memoSig) {
    memoState = "unchecked";
    const st = run.anchor?.status ?? "pending";
    step("memo").detail =
      st === "not-configured"
        ? "not anchored yet: anchoring is not configured (the agent wallet is not funded yet). The run file and the chain are still checked."
        : st === "failed"
          ? `not anchored: the memo failed${run.anchor?.lastError ? ` (${run.anchor.lastError})` : ""}; it is retried on later runs`
          : "anchor pending: the memo has not landed yet; it is retried on later runs";
    emit("memo", "No Solana memo to compare yet");
  } else {
    emit("memo", "Fetching the memo transaction from Solana");
    s.memo = { sig: run.memoSig, expected: expectedMemo, found: null, signer: null, blockTime: null };
    const m = await checkMemo(f, o.rpcUrl ?? PUBLIC_SOLANA_RPCS, run.memoSig, expectedMemo);
    if (m.found !== undefined) s.memo = { sig: run.memoSig, expected: expectedMemo, found: m.found, signer: m.signer, blockTime: m.blockTime };
    memoState = m.state;
    step("memo").detail = m.detail;
  }
  step("memo").state = memoState;

  // 4. chain
  step("chain").state = "running";
  emit("walking", "Walking the hash chain back");
  let index: IndexRun[] | null = null;
  try {
    const t = await getText("index/runs.json");
    index = t ? ((JSON.parse(t) as { runs: IndexRun[] }).runs ?? []) : null;
  } catch {
    index = null;
  }
  const byHash = new Map<string, { slot: SlotId; ref: string }>();
  for (const r of index ?? []) byHash.set(r.hash, { slot: r.slot, ref: r.ref });
  let archivedLoaded = false;
  const loadArchived = async () => {
    if (archivedLoaded) return;
    archivedLoaded = true;
    for (const r of index ?? []) {
      for (const a of r.archivedAttempts ?? []) {
        const t = await getText(a).catch(() => null);
        if (!t) continue;
        const ar = JSON.parse(t) as RunFile;
        byHash.set(ar.hash, { slot: ar.slot, ref: a });
      }
    }
  };

  let cur = run;
  let chainState: StepState = "ok";
  try {
    for (let i = 0; i < depth; i++) {
      if (cur.prevHash === null) {
        s.links.push({ slot: cur.slot, ref: "", expected: "", recomputed: null, state: "genesis", detail: `${cur.slot} is the first run: prev_hash is null` });
        break;
      }
      let hit = byHash.get(cur.prevHash);
      if (!hit) {
        await loadArchived();
        hit = byHash.get(cur.prevHash);
      }
      if (!hit) {
        s.links.push({
          slot: "",
          ref: "",
          expected: cur.prevHash,
          recomputed: null,
          state: "unchecked",
          detail: index ? `no file in index/runs.json has hash ${short(cur.prevHash)}` : "index/runs.json is not on the data branch yet, so earlier files cannot be found",
        });
        chainState = "unchecked";
        break;
      }
      const t = await getText(hit.ref);
      if (t === null) {
        s.links.push({ slot: hit.slot, ref: hit.ref, expected: cur.prevHash, recomputed: null, state: "unchecked", detail: `${hit.ref} is listed but missing` });
        chainState = "unchecked";
        break;
      }
      const prev = JSON.parse(t) as RunFile;
      const h = await browserRunHash(prev);
      const ok = h === cur.prevHash && prev.hash === cur.prevHash && prev.slot <= cur.slot;
      s.links.push({
        slot: prev.slot,
        ref: hit.ref,
        expected: cur.prevHash,
        recomputed: h,
        state: ok ? "ok" : "fail",
        detail: ok ? `${prev.slot} recomputes to ${short(h)} = prev_hash of ${cur.slot}` : `${prev.slot} recomputes to ${short(h)}, prev_hash of ${cur.slot} is ${short(cur.prevHash)}`,
      });
      emit("walking", `Link ${i + 1}: ${prev.slot} ${ok ? "matches" : "does not match"}`);
      if (!ok) {
        chainState = "fail";
        break;
      }
      cur = prev;
    }
  } catch (e) {
    chainState = "unchecked";
    s.links.push({ slot: "", ref: "", expected: cur.prevHash ?? "", recomputed: null, state: "unchecked", detail: `could not fetch an earlier run: ${(e as Error).message}` });
  }
  const okLinks = s.links.filter((l) => l.state === "ok").length;
  const reachedGenesis = s.links.some((l) => l.state === "genesis");
  step("chain").state = chainState;
  step("chain").detail =
    chainState === "ok"
      ? `${okLinks} ${okLinks === 1 ? "link" : "links"} recomputed${reachedGenesis ? ", back to the first run" : depth === 0 ? "" : `, ${depth} back`}`
      : chainState === "fail"
        ? "a link does not recompute: the chain is broken there"
        : `${okLinks} ${okLinks === 1 ? "link" : "links"} recomputed, then stopped: ${s.links[s.links.length - 1]?.detail ?? "unknown"}`;

  const states = [step("hash").state, memoState, chainState];
  const memoMissing = !run.memoSig;
  if (states.includes("fail")) {
    emit("mismatch", `Does not match: ${s.steps.filter((x) => x.state === "fail").map((x) => x.id === "memo" ? "the Solana memo" : x.id === "chain" ? "the hash chain" : "the run hash").join(", ")}`);
  } else if (states.includes("unchecked") && !(memoMissing && chainState === "ok")) {
    emit("partial", "Matches what could be checked; see which step could not be checked");
  } else {
    const linkWord =
      okLinks === 0 && reachedGenesis ? "no earlier run (this is the first)" : `${okLinks} earlier ${okLinks === 1 ? "run" : "runs"}`;
    emit("match", memoMissing ? `Matches: run hash and ${linkWord}. Not anchored on Solana yet.` : `Matches: run hash, Solana memo and ${linkWord}`);
  }
  return s;
}

/* ---------------- Solana memo check (shared with the alert Verify) ---------------- */

export interface MemoCheck {
  /** ok: the memo text, signer and success all match; fail: something differs; unchecked: the RPC gave no answer. */
  state: "ok" | "fail" | "unchecked";
  detail: string;
  /** Present once the transaction was read (null when it has no memo instruction). */
  found?: string | null;
  signer: string | null;
  blockTime: number | null;
}

/**
 * Reads the memo transaction from Solana (getTransaction, jsonParsed) and compares its memo text with `expected`,
 * its fee payer with the agent wallet, and meta.err with null.
 */
export async function checkMemo(f: typeof fetch, rpcUrls: string | readonly string[], memoSig: string, expected: string): Promise<MemoCheck> {
  const urls = typeof rpcUrls === "string" ? [rpcUrls] : rpcUrls;
  const misses: string[] = [];
  let notFound = 0;
  for (const url of urls) {
    let tx: ParsedTx | null;
    try {
      tx = await getTransaction(f, url, memoSig);
    } catch (e) {
      misses.push(`${hostOf(url)}: ${(e as Error).message}`);
      continue;
    }
    if (!tx) {
      notFound++;
      misses.push(`${hostOf(url)}: not found`);
      continue;
    }
    return compareMemo(tx, expected, hostOf(url));
  }
  const detail =
    notFound === urls.length
      ? `the RPC did not return transaction ${memoSig} (not found or not confirmed yet)`
      : `could not reach the Solana RPC (${misses.join("; ")})`;
  return { state: "unchecked", detail, signer: null, blockTime: null };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Compares a fetched memo transaction with the expected memo, the agent wallet and success. */
function compareMemo(tx: ParsedTx, expected: string, host: string): MemoCheck {
  const found = memoText(tx);
  const signer = feePayer(tx);
  const problems: string[] = [];
  if (found !== expected) problems.push(found === null ? "no memo instruction in the transaction" : `memo says "${found}"`);
  if (signer !== AGENT_WALLET) problems.push(`signed by ${signer ?? "unknown"}, not the agent wallet`);
  if (tx.meta?.err) problems.push("the transaction failed on chain");
  return {
    state: problems.length ? "fail" : "ok",
    detail: `${problems.length ? problems.join("; ") : `memo "${found}" signed by the agent wallet`} (read from ${host})`,
    found,
    signer,
    blockTime: tx.blockTime ?? null,
  };
}

/* ---------------- Solana RPC (getTransaction, jsonParsed) ---------------- */

interface ParsedIx {
  programId?: string;
  program?: string;
  parsed?: unknown;
}
interface ParsedTx {
  blockTime?: number | null;
  meta?: { err?: unknown; logMessages?: string[] | null } | null;
  transaction?: { message?: { accountKeys?: Array<string | { pubkey: string; signer?: boolean }>; instructions?: ParsedIx[] } };
}

async function getTransaction(f: typeof fetch, rpcUrl: string, sig: string): Promise<ParsedTx | null> {
  const res = await f(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getTransaction",
      params: [sig, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "confirmed" }],
    }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { result?: ParsedTx | null; error?: { message?: string } };
  if (body.error) throw new Error(body.error.message ?? "RPC error");
  return body.result ?? null;
}

/** The memo text: the parsed Memo instruction, or the Memo program's log line as a fallback. */
export function memoText(tx: ParsedTx): string | null {
  for (const ix of tx.transaction?.message?.instructions ?? []) {
    if ((ix.programId === MEMO_PROGRAM || ix.programId === MEMO_PROGRAM_V1) && typeof ix.parsed === "string") return ix.parsed;
  }
  for (const line of tx.meta?.logMessages ?? []) {
    const m = /^Program log: Memo \(len \d+\): (".*")$/.exec(line);
    if (m) {
      try {
        return JSON.parse(m[1]) as string;
      } catch {
        return m[1].slice(1, -1);
      }
    }
  }
  return null;
}

function feePayer(tx: ParsedTx): string | null {
  const k = tx.transaction?.message?.accountKeys?.[0];
  if (!k) return null;
  return typeof k === "string" ? k : k.pubkey;
}
