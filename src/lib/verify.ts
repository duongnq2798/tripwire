/**
 * Browser verification of an alert (the signature interaction). Runs entirely in the reader's browser with
 * WebCrypto, against the same files the agent committed to the data branch. No trust in this site's server is
 * needed when `base` is the raw GitHub URL of the data branch.
 *
 * What a self-hash cannot prove: anyone who edits an alert file can recompute its own `hash`. So the alert is
 * also tied to things an editor cannot recompute alone:
 *
 *  1. alert hash     sha256(canonicalJson(alert without `hash`)) === alert.hash (catches an edit that forgot to
 *                    rehash; says nothing on its own about an edit that rehashed)
 *  2. stored bodies  sha256(raw response text) === bodySha256 (gunzipped when trimmed), and every evidence row
 *                    that cites the body carries the same bodySha256
 *  3. values         every observed evidence row's value equals what its JSON pointer reads in that stored body
 *                    (the raw response when stored; otherwise the stored parsed body, which is not hash-checked)
 *  4. computations   every Tripwire computation with a plain formula over rows of this alert recomputes
 *  5. run record     the run file of the alert's slot lists the alert id, and the run's own hash recomputes
 *  6. decision       the run record's finding for this transaction (covered by the run hash, hash-chained, and
 *                    anchored once anchoring runs) has the same severity, rules, flags and rule inputs as the
 *                    alert, and those rule inputs equal the alert's evidence rows
 *  7. Solana anchor  when the run has a memo signature: the memo is read from Solana and compared with
 *                    "tripwire v1|{slot}|{run hash}|alerts:{n}". Otherwise reported as not anchored, said why.
 *
 * Outcome: "mismatch" when anything differs; "partial" when something could not be checked (a body stored
 * without raw text, a memo the RPC did not return); "match" only when everything checked matches.
 */
import { alertHashPreimage, anchorMemo, canonicalJson, runHashPreimage } from "../../agent/act/canonical";
import type { AlertFile, EvidenceRow, Finding, RunFile, StoredBody } from "../../agent/types";
import { checkMemo, PUBLIC_SOLANA_RPCS } from "./verify-run";
import { utcDateTime } from "./time";

export type VerifyPhase = "idle" | "fetching" | "hashing" | "comparing" | "match" | "partial" | "mismatch" | "unreachable";

export interface VerifyCheck {
  id: string;
  label: string;
  /** true = matches, false = does not match, null = could not be checked (said why in `detail`). */
  ok: boolean | null;
  detail: string;
}

export interface VerifyResult {
  outcome: "match" | "partial" | "mismatch";
  /** One sentence for the live region, saying exactly what was compared. */
  summary: string;
  checks: VerifyCheck[];
  bodies: { total: number; matched: number; uncheckable: number; mismatched: number };
  /** Observed rows re-read from their stored body (`raw`: against hash-checked raw text). */
  values: { checked: number; raw: number; mismatched: number; skipped: number };
  runRef: string | null;
  memoSig: string | null;
  anchorStatus: string | null;
}

export interface VerifyAlertOptions {
  fetchImpl?: typeof fetch;
  rpcUrl?: string;
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function gunzipBase64(b64: string): Promise<string> {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

const runRefFor = (slot: string) => {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(slot);
  if (!m) throw new Error(`invalid slot ${slot}`);
  return `runs/${m[1]}/${m[2]}${m[3]}.json`;
};

/** RFC 6901 pointer resolution; undefined when the path does not exist. */
export function resolvePointer(doc: unknown, pointer: string): unknown {
  if (pointer === "") return doc;
  if (!pointer.startsWith("/")) return undefined;
  let cur: unknown = doc;
  for (const raw of pointer.slice(1).split("/")) {
    const k = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (cur === null || typeof cur !== "object") return undefined;
    if (Array.isArray(cur)) {
      if (!/^(0|[1-9]\d*)$/.test(k)) return undefined;
      cur = cur[Number(k)];
    } else {
      if (!Object.prototype.hasOwnProperty.call(cur, k)) return undefined;
      cur = (cur as Record<string, unknown>)[k];
    }
  }
  return cur;
}

/** A row value against the value its pointer reads: exact, as text, as a number, or as the same instant. */
export function sameValue(body: unknown, row: Pick<EvidenceRow, "value" | "unit">): boolean {
  const v = row.value;
  if (body === v) return true;
  if (body === undefined || body === null || v === null) return false;
  if (typeof body === "object") return false;
  if (String(body) === String(v)) return true;
  const a = Number(body);
  const b = Number(v);
  if (Number.isFinite(a) && Number.isFinite(b) && typeof body !== "boolean" && typeof v !== "boolean" && String(body).trim() !== "" && String(v).trim() !== "") {
    if (a === b) return true;
  }
  if (row.unit === "iso" && typeof body === "string" && typeof v === "string") {
    const ta = Date.parse(body);
    return Number.isFinite(ta) && ta === Date.parse(v);
  }
  return false;
}

/** Equal up to float noise; tol is relative to `scale` (defaults to the larger magnitude). */
function close(x: number, y: number, scale = Math.max(Math.abs(x), Math.abs(y))): boolean {
  if (x === y) return true;
  return Math.abs(x - y) <= 1e-9 * Math.max(scale, 1e-12);
}

/** Rule inputs that also exist as evidence rows (input name → evidence key). */
const INPUT_ROW: Record<string, string> = {
  sharePct: "sharePct",
  quoteRemovedUsd: "quoteRemovedUsd",
  chainQuoteRemoved: "quoteRemoved",
  chainQuoteRemovedUsd: "quoteRemovedUsd",
  cumulativeSharePct: "case.cumulativeSharePct",
  removalsInWindow: "case.removalCount24h",
  totalQuoteRemovedUsd: "case.totalQuoteRemovedUsd24h",
  disputeRatio: "disputeRatio",
  cgVolumeUsd: "event.volumeUsd",
  quotePriceUsd: "event.quotePriceUsd",
  blockTimeDeltaSec: "tx.blockTimeDeltaSec",
  signer: "tx.signer",
  program: "tx.program",
  status: "verification.status",
};

/**
 * Recomputes a computed row whose formula is one of the plain shapes the agent writes over rows of the same pack.
 * Returns null when the formula is not one of them (it is then not counted, not guessed).
 */
export function recompute(row: EvidenceRow, rows: EvidenceRow[]): { value: number; scale: number } | null {
  if (row.kind !== "computed" || typeof row.value !== "number" || !row.formula) return null;
  const num = (id: string) => {
    const r = rows.find((x) => x.id === id);
    return r && typeof r.value === "number" ? r.value : null;
  };
  const f = row.formula.trim();
  let m: RegExpExecArray | null;
  if ((m = /^(e\d+) - (e\d+)(?: \(exact, from raw amounts\))?$/.exec(f))) {
    const [a, b] = [num(m[1]), num(m[2])];
    return a === null || b === null ? null : { value: a - b, scale: Math.max(Math.abs(a), Math.abs(b)) };
  }
  if ((m = /^100 \* \(1 - (e\d+) \/ (e\d+)\)$/.exec(f))) {
    const [a, b] = [num(m[1]), num(m[2])];
    return a === null || b === null || b === 0 ? null : { value: 100 * (1 - a / b), scale: 100 };
  }
  if ((m = /^(e\d+) \* (e\d+)$/.exec(f))) {
    const [a, b] = [num(m[1]), num(m[2])];
    return a === null || b === null ? null : { value: a * b, scale: Math.abs(a * b) };
  }
  if ((m = /^(e\d+) \/ \(2 \* (e\d+)\)$/.exec(f))) {
    const [a, b] = [num(m[1]), num(m[2])];
    return a === null || b === null || b === 0 ? null : { value: a / (2 * b), scale: Math.abs(a / (2 * b)) };
  }
  return null;
}

/** The fields of the run's finding that the alert repeats, compared one by one. */
function decisionDiff(alert: AlertFile, f: Finding): string[] {
  const diff: string[] = [];
  if (f.severity !== alert.severity) diff.push(`severity (run: ${f.severity}, alert: ${alert.severity})`);
  if (canonicalJson(f.rulesFired) !== canonicalJson(alert.rulesFired)) diff.push(`rules fired (run: ${f.rulesFired.join(", ")}, alert: ${alert.rulesFired.join(", ")})`);
  if (f.disputed !== alert.disputed) diff.push("disputed");
  if (f.backfilled !== alert.backfilled) diff.push("backfilled");
  if (f.pool !== alert.pool.address) diff.push("pool");
  if (f.remover !== alert.remover) diff.push("remover");
  if (f.caseId !== alert.caseId) diff.push("case");
  if (f.policyVersion !== alert.policyVersion) diff.push("policy version");
  if (canonicalJson(f.hits) !== canonicalJson(alert.hits)) {
    const names: string[] = [];
    f.hits.forEach((h, i) => {
      const o = alert.hits[i];
      if (!o || canonicalJson(o) !== canonicalJson(h)) names.push(h.rule);
    });
    if (alert.hits.length > f.hits.length) names.push(...alert.hits.slice(f.hits.length).map((h) => h.rule));
    diff.push(`rule inputs (${[...new Set(names)].join(", ") || "order"})`);
  }
  return diff;
}

export async function verifyAlert(base: string, alertId: string, onPhase: (p: VerifyPhase, note?: string) => void, opts: VerifyAlertOptions = {}): Promise<VerifyResult> {
  const f = opts.fetchImpl ?? fetch;
  const getJson = async <T,>(ref: string): Promise<T> => {
    const res = await f(`${base}/${ref}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`${ref}: HTTP ${res.status}`);
    return (await res.json()) as T;
  };
  const checks: VerifyCheck[] = [];

  onPhase("fetching", "Fetching the alert file");
  const alert = await getJson<AlertFile>(`alerts/${alertId}.json`);
  const rows = alert.evidence.rows;

  // 1. alert hash
  onPhase("hashing", "Hashing the alert file");
  const alertHash = await sha256Hex(alertHashPreimage(alert));
  checks.push({
    id: "alert-hash",
    label: "Alert file hash",
    ok: alertHash === alert.hash,
    detail: alertHash === alert.hash ? `sha256 recomputed: ${alertHash} (a self-hash: the checks below tie it to the run record)` : `recomputed ${alertHash}, file says ${alert.hash}`,
  });

  // 2. stored bodies
  const refs = [...new Set([...alert.evidence.bodies, ...rows.filter((r) => r.kind === "observed" && r.bodyRef).map((r) => r.bodyRef as string)])];
  const bodies = { total: refs.length, matched: 0, uncheckable: 0, mismatched: 0 };
  onPhase("fetching", `Fetching ${refs.length} stored response bodies`);
  const stored = await Promise.all(refs.map(async (ref) => ({ ref, body: await getJson<StoredBody>(ref) })));
  onPhase("hashing", `Hashing ${refs.length} bodies in your browser`);
  const parsed = new Map<string, { doc: unknown; raw: boolean }>();
  for (const { ref, body } of stored) {
    const name = ref.split("/").pop() ?? ref;
    let text: string | null = null;
    if (typeof body.bodyText === "string") text = body.bodyText;
    else if (typeof body.bodyTextGzipBase64 === "string") text = await gunzipBase64(body.bodyTextGzipBase64);
    if (text === null) {
      bodies.uncheckable++;
      parsed.set(ref, { doc: body.body, raw: false });
      checks.push({ id: `body:${name}`, label: `Body ${name}`, ok: null, detail: "stored without its raw response text (written before the 3 Dec storage fix): its sha256 cannot be recomputed" });
      continue;
    }
    const h = await sha256Hex(text);
    const rowsAgree = rows.filter((r) => r.bodyRef === ref).every((r) => r.bodySha256 === body.bodySha256);
    const ok = h === body.bodySha256 && rowsAgree;
    if (ok) bodies.matched++;
    else bodies.mismatched++;
    try {
      parsed.set(ref, { doc: JSON.parse(text), raw: true });
    } catch {
      parsed.set(ref, { doc: undefined, raw: true });
    }
    checks.push({
      id: `body:${name}`,
      label: `Body ${name}`,
      ok,
      detail: ok ? `sha256 ${h} matches the receipt` : !rowsAgree ? "an evidence row cites a different body hash" : `recomputed ${h}, receipt says ${body.bodySha256}`,
    });
  }

  // 3. observed values against their bodies
  onPhase("comparing", "Re-reading every value from its stored body");
  const values = { checked: 0, raw: 0, mismatched: 0, skipped: 0 };
  const badValues: string[] = [];
  for (const r of rows) {
    if (r.kind !== "observed" || !r.bodyRef) continue;
    const p = parsed.get(r.bodyRef);
    if (r.jsonPointer === null || !p) {
      values.skipped++;
      continue;
    }
    values.checked++;
    if (p.raw) values.raw++;
    const got = resolvePointer(p.doc, r.jsonPointer);
    if (!sameValue(got, r)) {
      values.mismatched++;
      badValues.push(`${r.id} ${r.key}: row ${JSON.stringify(r.value)}, body ${got === undefined ? "has no such path" : JSON.stringify(got)?.slice(0, 60)}`);
    }
  }
  checks.push({
    id: "values",
    label: "Evidence values against their stored bodies",
    ok: values.mismatched ? false : values.checked ? true : null,
    detail: values.mismatched
      ? `${values.mismatched} of ${values.checked} differ: ${badValues.slice(0, 3).join("; ")}${badValues.length > 3 ? "; …" : ""}`
      : `${values.checked} values read again at their JSON pointers (${values.raw} from hash-checked raw responses${values.checked - values.raw ? `, ${values.checked - values.raw} from stored parsed bodies without raw text` : ""})${values.skipped ? `; ${values.skipped} without a pointer not counted` : ""}`,
  });

  // 4. Tripwire computations
  let computedChecked = 0;
  const badComputed: string[] = [];
  for (const r of rows) {
    const re = recompute(r, rows);
    if (!re) continue;
    computedChecked++;
    if (!close(re.value, r.value as number, re.scale)) badComputed.push(`${r.id} ${r.key}: row ${r.value}, recomputed ${re.value}`);
  }
  checks.push({
    id: "computations",
    label: "Tripwire computations recomputed",
    ok: badComputed.length ? false : computedChecked ? true : null,
    detail: badComputed.length ? badComputed.slice(0, 3).join("; ") : `${computedChecked} computed rows (differences, shares, USD values, ratios) recompute from their input rows`,
  });

  // 5. run record
  onPhase("comparing", "Comparing with the run record");
  let runRef: string | null = runRefFor(alert.slot);
  let run = await getJson<RunFile>(runRef);
  if (!run.alerts.includes(alert.id)) {
    // A re-run keeps earlier attempts archived: the alert may belong to one of them.
    const att = (run.rerunOf ?? []).find((a) => a.alerts.includes(alert.id));
    if (att) {
      runRef = att.ref;
      run = await getJson<RunFile>(att.ref);
    }
  }
  const listed = run.alerts.includes(alert.id);
  checks.push({ id: "run-lists", label: "Run record lists this alert id", ok: listed, detail: listed ? `${runRef} lists ${alert.id.slice(0, 8)}… (by id; the alert's own hash is not in the run record)` : `${runRef} does not list it` });
  const runHash = await sha256Hex(runHashPreimage(run));
  const runOk = runHash === run.hash;
  checks.push({
    id: "run-hash",
    label: "Run record hash",
    ok: runOk,
    detail: runOk ? `sha256 recomputed: ${runHash}` : `recomputed ${runHash}, file says ${run.hash}`,
  });

  // 6. decision: the run's finding for this transaction
  const finding = (run.findings ?? []).find((x) => x.txSig === alert.id && x.type === "removal") ?? null;
  const diff = finding ? decisionDiff(alert, finding) : null;
  checks.push({
    id: "decision",
    label: "Alert against the run record's decision",
    ok: finding ? diff!.length === 0 : false,
    detail: !finding
      ? `${runRef} has no decision for this transaction`
      : diff!.length
        ? `differs from the run record: ${diff!.join("; ")}`
        : `severity ${finding.severity}, rules ${finding.rulesFired.join(", ")}, flags and every rule input equal the run record's finding`,
  });
  const badInputs: string[] = [];
  let inputsChecked = 0;
  (finding?.hits ?? alert.hits).forEach((h) => {
    for (const [name, v] of Object.entries(h.inputs)) {
      const key = INPUT_ROW[name];
      if (!key) continue;
      const row = rows.find((r) => r.key === key && h.evidenceIds.includes(r.id));
      if (!row) continue;
      inputsChecked++;
      const ok = typeof v === "number" && typeof row.value === "number" ? close(v, row.value) || Math.abs(v - row.value) <= 1e-9 : v === row.value;
      if (!ok) badInputs.push(`${h.rule} ${name}: run ${JSON.stringify(v)}, evidence ${row.id} ${JSON.stringify(row.value)}`);
    }
  });
  checks.push({
    id: "inputs",
    label: "Rule inputs against the evidence rows",
    ok: badInputs.length ? false : inputsChecked ? true : null,
    detail: badInputs.length ? badInputs.slice(0, 3).join("; ") : `${inputsChecked} rule inputs in the run record equal the alert's evidence rows`,
  });

  // 7. Solana anchor
  let anchorOk: boolean | null = null;
  if (run.memoSig) {
    onPhase("comparing", "Reading the run's memo from Solana");
    const m = await checkMemo(f, opts.rpcUrl ?? PUBLIC_SOLANA_RPCS, run.memoSig, anchorMemo(run.slot, runHash, run.alerts.length));
    anchorOk = m.state === "ok" ? true : m.state === "fail" ? false : null;
    checks.push({ id: "anchor", label: "Solana anchor", ok: anchorOk, detail: `memo ${run.memoSig}: ${m.detail}` });
  } else {
    const st = run.anchor?.status ?? "pending";
    checks.push({
      id: "anchor",
      label: "Solana anchor",
      ok: null,
      detail:
        st === "not-configured"
          ? "not anchored yet: anchoring is not configured (the agent wallet is not funded yet)"
          : st === "failed"
            ? `not anchored: the memo failed${run.anchor?.lastError ? ` (${run.anchor.lastError})` : ""}; it is retried on later runs`
            : "anchor pending: the memo has not landed yet; it is retried on later runs",
    });
  }

  const anyFalse = checks.some((c) => c.ok === false);
  const anyNull = checks.some((c) => c.ok === null && (c.id !== "anchor" || !!run.memoSig));
  const outcome: VerifyResult["outcome"] = anyFalse ? "mismatch" : anyNull ? "partial" : "match";
  const anchorText = run.memoSig ? (anchorOk ? ", and the run's Solana memo" : "") : ". Not anchored on Solana yet.";
  const summary =
    outcome === "match"
      ? `Records unchanged since ${utcDateTime(alert.createdAt)}, when the alert was written. Matches: ${bodies.matched} of ${bodies.total} stored bodies, ${values.checked} values re-read from them, ${computedChecked} computations, and the decision in the hash-chained run record${anchorText}`
      : outcome === "partial"
        ? `Matches what could be checked: ${bodies.matched} bodies hash-checked, ${bodies.uncheckable} stored without raw text; values and the run record's decision agree${run.memoSig && anchorOk === null ? "; the Solana memo could not be read" : ""}`
        : `Does not match: ${checks.filter((c) => c.ok === false).map((c) => c.label.toLowerCase()).join(", ")}`;
  return { outcome, summary, checks, bodies, values, runRef, memoSig: run.memoSig, anchorStatus: run.anchor?.status ?? null };
}
