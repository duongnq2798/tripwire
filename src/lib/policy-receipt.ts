/**
 * Receipts for values read from the published policy file (agent/policy/policy.v1.json), for /policy and /limits.
 * A policy value is set by Tripwire, not observed: its receipt is the file, the JSON pointer inside it, the
 * version, its git history and the sha256 of its canonical JSON (agent/act/canonical.ts). Server only.
 */
import "server-only";
import { createHash } from "node:crypto";
import { canonicalJson } from "../../agent/act/canonical";
import policy from "../../agent/policy/policy.v1.json";
import { REPO_URL } from "./site";

export { policy };

export const POLICY_PATH = "agent/policy/policy.v1.json";
export const POLICY_BLOB_URL = `${REPO_URL}/blob/main/${POLICY_PATH}`;
export const POLICY_HISTORY_URL = `${REPO_URL}/commits/main/${POLICY_PATH}`;
export const POLICY_RAW_URL = `https://raw.githubusercontent.com/duongnq2798/tripwire/main/${POLICY_PATH}`;

/** sha256 of the policy's canonical JSON (sorted keys, no whitespace): the same serialisation as every run hash. */
export const POLICY_SHA256 = createHash("sha256").update(canonicalJson(policy), "utf8").digest("hex");

export type PolicyUnit = "pct" | "usd" | "hours" | "minutes" | "seconds" | "ratio" | "fraction-pct" | "levels" | "count" | "per-second" | "runs" | "text";

export interface PolicyValue {
  pointer: string;
  label: string;
  value: number | string;
  unit: PolicyUnit;
  shown: string;
}

const group = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

function show(value: number | string, unit: PolicyUnit): string {
  if (typeof value === "string") return value;
  switch (unit) {
    case "pct":
      return `${value}%`;
    case "usd":
      return `$${group(value)}`;
    case "hours":
      return `${value} h`;
    case "minutes":
      return `${value} min`;
    case "seconds":
      return `${value} s`;
    case "ratio":
      return `${value}×`;
    case "fraction-pct":
      return `${Math.round(value * 1000) / 10}%`;
    case "levels":
      return `${value} level${value === 1 ? "" : "s"}`;
    case "per-second":
      return `${value} per second`;
    case "runs":
      return `${value} run${value === 1 ? "" : "s"}`;
    default:
      return group(value);
  }
}

/** Reads a value by RFC 6901 pointer from the policy and returns it with its display string. Throws if absent. */
export function pv(pointer: string, label: string, unit: PolicyUnit): PolicyValue {
  let cur: unknown = policy;
  for (const seg of pointer.split("/").slice(1)) {
    const key = seg.replace(/~1/g, "/").replace(/~0/g, "~");
    if (cur === null || typeof cur !== "object" || !(key in (cur as Record<string, unknown>))) throw new Error(`policy has no ${pointer}`);
    cur = (cur as Record<string, unknown>)[key];
  }
  if (typeof cur !== "number" && typeof cur !== "string") throw new Error(`policy ${pointer} is not a scalar`);
  return { pointer, label, value: cur, unit, shown: show(cur, unit) };
}
