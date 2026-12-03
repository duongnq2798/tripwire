/**
 * Severity table for policy v1 (spec section 7). Fixed, not tunable: thresholds live in policy.v1.json,
 * the ladder and each rule's effect live here.
 *
 *   NOTICE < WARNING < CRITICAL
 *
 *   rule | effect  | severity contribution
 *   -----+---------+---------------------------------------------------------------
 *   V    | gate    | none: only VERIFIED removals reach the rules
 *   D0   | flag    | none: marks the finding DISPUTED; rules use chain values
 *   R1   | trigger | policy.rules.R1.severity (NOTICE)
 *   R2   | trigger | policy.rules.R2.severity (CRITICAL)
 *   R3   | raise   | + policy.rules.R3.raiseLevels (1), only when a trigger fired
 *   R4   | raise   | + policy.rules.R4.raiseLevels (1), only when a trigger fired
 *   R5   | lower   | - policy.rules.R5.lowerLevels (1) on the case; floor NOTICE
 *
 * Final severity = min(CRITICAL, max(trigger severities) + sum(raise levels)). No trigger → null (no alert).
 */
import type { RuleId, Severity } from "../types";
import { SEVERITY_ORDER } from "../types";

export type RuleEffect = "gate" | "flag" | "trigger" | "raise" | "lower";

export const RULE_EFFECT: Readonly<Record<RuleId, RuleEffect>> = {
  V: "gate",
  D0: "flag",
  R1: "trigger",
  R2: "trigger",
  R3: "raise",
  R4: "raise",
  R5: "lower",
};

export const RULE_NAME: Readonly<Record<RuleId, string>> = {
  V: "VERIFIED ON SOLANA",
  D0: "DISPUTED",
  R1: "PULL",
  R2: "DRAIN",
  R3: "REPEAT REMOVER",
  R4: "REMOVE + SELL",
  R5: "REFILL",
};

/** 0 = NOTICE, 1 = WARNING, 2 = CRITICAL; -1 for null. */
export function rank(s: Severity | null | undefined): number {
  return s == null ? -1 : SEVERITY_ORDER.indexOf(s);
}

export function fromRank(r: number): Severity {
  const i = Math.max(0, Math.min(SEVERITY_ORDER.length - 1, r));
  return SEVERITY_ORDER[i];
}

export function maxSeverity(a: Severity | null, b: Severity | null): Severity | null {
  return rank(a) >= rank(b) ? a : b;
}

/** Raise by n levels, capped at CRITICAL. */
export function raise(s: Severity, n: number): Severity {
  return fromRank(rank(s) + Math.max(0, n));
}

/** Lower by n levels, floored at NOTICE. */
export function lower(s: Severity, n: number): Severity {
  return fromRank(rank(s) - Math.max(0, n));
}
