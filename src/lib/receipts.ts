/**
 * Receipts: every number on the site renders from one of these, so it can show where it came from.
 *
 *  - fromEvidence(pack, idOrKey): an alert/aftermath evidence row (observed: CoinGecko or Solana RPC, with
 *    request, JSON pointer, fetched_at, body sha256, stored body; computed: "Tripwire computation" with its
 *    formula and resolved input rows).
 *  - fromRecord(...): a field of Tripwire's own run record (runs/YYYY-MM-DD/HHMM.json), with its JSON pointer and
 *    the run's hash.
 *  - computed(...): a site-side computation over other receipts (e.g. median latency), with its formula.
 *
 * Pure: safe in server and client components.
 */
import type { EvidencePack, EvidenceRow, EvidenceUnit, Iso, RequestDescriptor, Sha256Hex } from "../../agent/types";
import { formatValue } from "../../agent/render/format";
import { ruleListText } from "./rules";

export type ReceiptOrigin = "coingecko" | "solana-rpc" | "computation" | "record";

export interface Receipt {
  /** Stable id within the page: "e22", "run:2026-12-03T04:37#/pools/scanned", "calc:latency-median". */
  id: string;
  label: string;
  value: number | string | boolean | null;
  unit: EvidenceUnit;
  origin: ReceiptOrigin;
  request: RequestDescriptor | null;
  jsonPointer: string | null;
  fetchedAt: Iso | null;
  bodySha256: Sha256Hex | null;
  /** Data-branch path of the stored body (observed) or the record file (record). */
  bodyRef: string | null;
  /** Hash of the record file (record origin): the run hash that is hash-chained and anchored. */
  recordHash: Sha256Hex | null;
  formula: string | null;
  /** Resolved inputs of a computation (one level). */
  inputs: Receipt[];
  /** Inputs that could not be resolved in this pack (e.g. "{packId}#{rowId}" from an earlier alert). */
  missingInputs: string[];
  /** Evidence pack id the row belongs to, when it is an evidence row. */
  packId: string | null;
  /** (optional) Which Tripwire record a "record" receipt points into; absent = a run record. */
  recordKind?: RecordKind;
  /** (optional) The evidence key of the row (e.g. "finding.rules"), for display rules that depend on it. */
  key?: string;
}

/** Tripwire's own files a "record" receipt can point into. */
export type RecordKind = "run" | "alert" | "state" | "aftermath";

export const RECORD_LABEL: Record<RecordKind, { origin: string; hash: string; note: string }> = {
  run: { origin: "Tripwire run record", hash: "Run hash", note: "From Tripwire's hash-chained run record. " },
  alert: {
    origin: "Tripwire alert record",
    hash: "Alert hash",
    note: "From Tripwire's alert record, written once. The run record lists this alert by id and repeats its decision (severity, rules, rule inputs); the alert's own hash is not in the run hash. Verify compares the two. ",
  },
  state: { origin: "Tripwire state file", hash: "Hash", note: "From Tripwire's state, rewritten by every run (not hash-chained). " },
  aftermath: { origin: "Tripwire aftermath record", hash: "Hash", note: "From Tripwire's aftermath record, written once after the alert. " },
};

function base(partial: Partial<Receipt> & Pick<Receipt, "id" | "label" | "value" | "unit" | "origin">): Receipt {
  return {
    request: null,
    jsonPointer: null,
    fetchedAt: null,
    bodySha256: null,
    bodyRef: null,
    recordHash: null,
    formula: null,
    inputs: [],
    missingInputs: [],
    packId: null,
    ...partial,
  };
}

/**
 * Row labels as the site shows them. The agent writes the headline share's label with the quote symbol in lower
 * case ("Share of the pre-event sol vault removed"); everywhere else the symbol is upper case. The stored row is
 * left as written (it is hashed); only the label shown is normalised.
 */
export function rowLabel(label: string): string {
  return label.replace(/^Share of the pre-event (.+) vault removed$/, (m, sym: string) => (sym === "base token" ? m : `Share of the pre-event ${sym.toUpperCase()} vault removed`));
}

function rowToReceipt(row: EvidenceRow, packId: string, inputs: Receipt[] = [], missing: string[] = []): Receipt {
  const computed = row.kind === "computed" || row.source === "tripwire";
  return base({
    id: row.id,
    label: rowLabel(row.label),
    value: row.value,
    unit: row.unit,
    origin: computed ? "computation" : row.source === "solana-rpc" ? "solana-rpc" : "coingecko",
    request: row.request,
    jsonPointer: row.jsonPointer,
    fetchedAt: row.fetchedAt,
    bodySha256: row.bodySha256,
    bodyRef: row.bodyRef,
    formula: row.formula ?? null,
    inputs,
    missingInputs: missing,
    packId,
    key: row.key,
  });
}

/** Finds a row by id ("e22") or by key ("sharePct"); null when the pack has no such row. */
export function findRow(pack: EvidencePack | null | undefined, idOrKey: string | null | undefined): EvidenceRow | null {
  if (!pack || !idOrKey) return null;
  return pack.rows.find((r) => r.id === idOrKey) ?? pack.rows.find((r) => r.key === idOrKey) ?? null;
}

/** The receipt for an evidence row, with its computation inputs resolved one level deep. */
export function fromEvidence(pack: EvidencePack | null | undefined, idOrKey: string | null | undefined): Receipt | null {
  const row = findRow(pack, idOrKey);
  if (!row || !pack) return null;
  const inputs: Receipt[] = [];
  const missing: string[] = [];
  for (const ref of row.derivedFrom ?? []) {
    const r = ref.includes("#") ? null : pack.rows.find((x) => x.id === ref);
    if (r) inputs.push(rowToReceipt(r, pack.id));
    else missing.push(ref);
  }
  const out = rowToReceipt(row, pack.id, inputs, missing);
  if (caseWindowEndedBeforeEvent(pack, row)) out.label = `${out.label}, in the window ending when the run started (before this removal, which is counted in the case)`;
  return out;
}

const CASE_WINDOW_KEYS = new Set(["case.removalCount24h", "case.totalQuoteRemovedUsd24h", "case.cumulativeSharePct"]);

/**
 * Case window rows written before the 3 Dec fix ended their window at the run's start ("now", the row's
 * fetchedAt). A run reads pools after it starts, so the removal it found can be later than that: the row then
 * counts the window BEFORE this removal (e.g. "0 removals" beside a case holding this one). The stored row is
 * hashed and kept as written; only the label shown says which window it is.
 */
export function caseWindowEndedBeforeEvent(pack: EvidencePack, row: EvidenceRow): boolean {
  if (!CASE_WINDOW_KEYS.has(row.key) || !row.fetchedAt) return false;
  // Rows written after the fix end their window at the newest removal (their formula says so).
  if (row.formula?.includes("newest removal")) return false;
  const ev = pack.rows.find((r) => r.key === "event.blockTimestamp");
  if (!ev || typeof ev.value !== "string") return false;
  const end = Date.parse(row.fetchedAt);
  const at = Date.parse(ev.value);
  return Number.isFinite(end) && Number.isFinite(at) && at > end;
}

/** A field of a Tripwire run record. `ref` is the run file path, `pointer` the RFC 6901 pointer inside it. */
export function fromRecord(args: {
  ref: string;
  pointer: string;
  label: string;
  value: number | string | boolean | null;
  unit: EvidenceUnit;
  recordHash?: Sha256Hex | null;
  at?: Iso | null;
  /** Which record `ref` is (default: a run record). */
  kind?: RecordKind;
}): Receipt {
  return base({
    id: `rec:${args.ref}#${args.pointer}`,
    label: args.label,
    value: args.value,
    unit: args.unit,
    origin: "record",
    jsonPointer: args.pointer,
    bodyRef: args.ref,
    recordHash: args.recordHash ?? null,
    fetchedAt: args.at ?? null,
    ...(args.kind && args.kind !== "run" ? { recordKind: args.kind } : {}),
  });
}

/** A computation the site makes over other receipts (labelled "Tripwire computation"). */
export function computed(args: { id: string; label: string; value: number | string | boolean | null; unit: EvidenceUnit; formula: string; inputs: Receipt[] }): Receipt {
  return base({ id: `calc:${args.id}`, label: args.label, value: args.value, unit: args.unit, origin: "computation", formula: args.formula, inputs: args.inputs });
}

/** Display string, identical to the agent's alert text formatting (deterministic, locale-independent). */
export function display(r: Pick<Receipt, "value" | "unit"> & { jsonPointer?: string | null; key?: string }): string {
  // The agent's rule list uses its internal rule names; shown in the site's names (the receipt adds the raw value).
  if (r.key === "finding.rules" && typeof r.value === "string") return ruleListText(r.value);
  // Solana's meta.err is null on success: that null is a value, not missing data, so never show it as "n/a".
  if (r.value === null && r.jsonPointer?.endsWith("/meta/err")) return "null, no error";
  if (r.unit === "seconds" && typeof r.value === "number") return formatDuration(r.value);
  return formatValue({ value: r.value, unit: r.unit });
}

/** 1656 → "27 min 36 s"; 42 → "42 s"; 7300 → "2 h 1 min". */
export function formatDuration(sec: number): string {
  if (!Number.isFinite(sec)) return "n/a";
  const s = Math.round(sec);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h} h${m ? ` ${m} min` : ""}`;
}

export const ORIGIN_LABEL: Record<ReceiptOrigin, string> = {
  coingecko: "CoinGecko API",
  "solana-rpc": "Solana RPC",
  computation: "Tripwire computation",
  record: "Tripwire run record",
};

/** The request as a one-line string without any key (keys are headers and are never stored). */
export function requestLine(req: RequestDescriptor | null): string | null {
  if (!req) return null;
  if (req.source === "coingecko") {
    const q = req.query && Object.keys(req.query).length ? "?" + new URLSearchParams(req.query).toString() : "";
    return `${req.method} https://${req.host}/api/v3${req.path ?? ""}${q}`;
  }
  return `${req.method}(${JSON.stringify(req.rpcParams ?? [])}) @ ${req.host}`;
}
