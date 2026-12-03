/**
 * Receipts for values read from Tripwire's own records on the alert and pool pages (alert file, state files,
 * aftermath file). Pure: no data access.
 */
import type { AlertFile, Case, EvidenceUnit } from "../../../agent/types";
import { alertRefFor } from "@/lib/data";
import { fromEvidence, fromRecord, type Receipt } from "@/lib/receipts";

type Val = number | string | boolean | null;

/** RFC 6901 pointer segment escaping. */
export const seg = (s: string | number) => String(s).replace(/~/g, "~0").replace(/\//g, "~1");

/** A field of the alert file (written once; the run record lists the alert by id and repeats its decision). */
export function alertRec(a: AlertFile, pointer: string, label: string, value: Val, unit: EvidenceUnit): Receipt {
  return fromRecord({ ref: alertRefFor(a.id), pointer, label, value, unit, recordHash: a.hash, kind: "alert" });
}

/** A field of state/cases.json (live, rewritten each run). */
export function caseRec(c: Case, pointer: string, label: string, value: Val, unit: EvidenceUnit): Receipt {
  return fromRecord({ ref: "state/cases.json", pointer: `/${seg(c.id)}${pointer}`, label, value, unit, kind: "state" });
}

/** Evidence row of an alert pack by key, or null. */
export const ev = (a: AlertFile, key: string) => fromEvidence(a.evidence, key);

/** True when two numbers are equal up to float noise (inputs are stored rounded to ~12 significant digits). */
export function sameNumber(x: unknown, y: unknown): boolean {
  if (typeof x !== "number" || typeof y !== "number") return x === y;
  if (x === y) return true;
  const scale = Math.max(Math.abs(x), Math.abs(y), 1e-12);
  return Math.abs(x - y) / scale < 1e-9;
}
