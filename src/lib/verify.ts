/**
 * Browser verification (the signature interaction). Runs entirely in the reader's browser with WebCrypto,
 * against the same files the agent committed to the data branch. No trust in this site's server is needed when
 * `base` is the raw GitHub URL of the data branch.
 *
 * verifyAlert checks, in order:
 *  1. alert hash: sha256(canonicalJson(alert without `hash`)) === alert.hash
 *  2. every stored evidence body: sha256(raw response text) === bodySha256 (gunzipped when trimmed), and every
 *     evidence row that cites the body carries the same bodySha256
 *  3. the run record of the alert's slot lists the alert, and the run's own hash recomputes
 *  4. Solana anchor: reported as found (memo signature) or not configured; the memo itself is opened on Solscan
 */
import { alertHashPreimage, runHashPreimage } from "../../agent/act/canonical";
import type { AlertFile, RunFile, StoredBody } from "../../agent/types";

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
  checks: VerifyCheck[];
  bodies: { total: number; matched: number; uncheckable: number; mismatched: number };
  runRef: string | null;
  memoSig: string | null;
  anchorStatus: string | null;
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

async function getJson<T>(base: string, ref: string): Promise<T> {
  const res = await fetch(`${base}/${ref}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`${ref}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

const runRefFor = (slot: string) => {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(slot);
  if (!m) throw new Error(`invalid slot ${slot}`);
  return `runs/${m[1]}/${m[2]}${m[3]}.json`;
};

export async function verifyAlert(base: string, alertId: string, onPhase: (p: VerifyPhase, note?: string) => void): Promise<VerifyResult> {
  const checks: VerifyCheck[] = [];

  onPhase("fetching", "Fetching the alert file");
  const alert = await getJson<AlertFile>(base, `alerts/${alertId}.json`);

  onPhase("hashing", "Hashing the alert file");
  const alertHash = await sha256Hex(alertHashPreimage(alert));
  checks.push({
    id: "alert-hash",
    label: "Alert file hash",
    ok: alertHash === alert.hash,
    detail: alertHash === alert.hash ? `sha256 recomputed: ${alertHash}` : `recomputed ${alertHash}, file says ${alert.hash}`,
  });

  const refs = [...new Set(alert.evidence.bodies)];
  const bodies = { total: refs.length, matched: 0, uncheckable: 0, mismatched: 0 };
  onPhase("fetching", `Fetching ${refs.length} stored response bodies`);
  const stored = await Promise.all(refs.map(async (ref) => ({ ref, body: await getJson<StoredBody>(base, ref) })));
  onPhase("hashing", `Hashing ${refs.length} bodies in your browser`);
  for (const { ref, body } of stored) {
    const name = ref.split("/").pop() ?? ref;
    let text: string | null = null;
    if (typeof body.bodyText === "string") text = body.bodyText;
    else if (typeof body.bodyTextGzipBase64 === "string") text = await gunzipBase64(body.bodyTextGzipBase64);
    if (text === null) {
      bodies.uncheckable++;
      checks.push({ id: `body:${name}`, label: `Body ${name}`, ok: null, detail: "stored without its raw response text (written before the 3 Dec storage fix): not checkable" });
      continue;
    }
    const h = await sha256Hex(text);
    const rowsAgree = alert.evidence.rows.filter((r) => r.bodyRef === ref).every((r) => r.bodySha256 === body.bodySha256);
    const ok = h === body.bodySha256 && rowsAgree;
    if (ok) bodies.matched++;
    else bodies.mismatched++;
    checks.push({
      id: `body:${name}`,
      label: `Body ${name}`,
      ok,
      detail: ok ? `sha256 ${h} matches the receipt` : !rowsAgree ? "an evidence row cites a different body hash" : `recomputed ${h}, receipt says ${body.bodySha256}`,
    });
  }

  onPhase("comparing", "Comparing with the run record");
  let runRef: string | null = runRefFor(alert.slot);
  let run = await getJson<RunFile>(base, runRef);
  if (!run.alerts.includes(alert.id)) {
    // A re-run keeps earlier attempts archived: the alert may belong to one of them.
    const att = (run.rerunOf ?? []).find((a) => a.alerts.includes(alert.id));
    if (att) {
      runRef = att.ref;
      run = await getJson<RunFile>(base, att.ref);
    }
  }
  const listed = run.alerts.includes(alert.id);
  checks.push({ id: "run-lists", label: "Run record lists this alert", ok: listed, detail: listed ? `${runRef} lists it` : `${runRef} does not list it` });
  const runHash = await sha256Hex(runHashPreimage(run));
  checks.push({
    id: "run-hash",
    label: "Run record hash",
    ok: runHash === run.hash,
    detail: runHash === run.hash ? `sha256 recomputed: ${runHash}` : `recomputed ${runHash}, file says ${run.hash}`,
  });
  checks.push({
    id: "anchor",
    label: "Solana anchor",
    ok: null,
    detail: run.memoSig
      ? `memo ${run.memoSig} carries this run hash; open it on Solscan to compare`
      : run.anchor?.status === "not-configured"
        ? "not checked: anchoring is not configured yet (agent wallet not funded)"
        : `not checked: anchor ${run.anchor?.status ?? "pending"}`,
  });

  const anyFalse = checks.some((c) => c.ok === false);
  const anyNull = checks.some((c) => c.ok === null && c.id !== "anchor");
  return {
    outcome: anyFalse ? "mismatch" : anyNull ? "partial" : "match",
    checks,
    bodies,
    runRef,
    memoSig: run.memoSig,
    anchorStatus: run.anchor?.status ?? null,
  };
}
