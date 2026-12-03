/** Policy loading and validation. The policy file is data; this module checks its shape before decide() uses it. */
import { z } from "zod";
import type { Policy } from "../types";
import policyV1Json from "./policy.v1.json";

const severity = z.enum(["NOTICE", "WARNING", "CRITICAL"]);
const dex = z.enum(["pumpswap", "meteora-damm-v2"]);
const pct = z.number().min(0).max(100);
const pos = z.number().positive();
const nonNeg = z.number().min(0);
const int = z.number().int().min(0);

export const PolicySchema = z.object({
  version: z.string().min(1),
  publishedAt: z.string().refine((s) => !Number.isNaN(Date.parse(s)), "ISO time"),
  description: z.string(),
  scope: z.object({
    dexes: z.array(dex).min(1),
    quoteMints: z.object({ SOL: z.string().min(32), USDC: z.string().min(32) }),
    universe: z.object({
      reserveUsdMin: nonNeg,
      volume24hUsdMin: nonNeg,
      pages: int,
      sort: z.string(),
      refreshMinutes: pos,
    }),
    minEventVolumeUsd: nonNeg,
    backfillHours: nonNeg,
    openCaseWatchHours: nonNeg,
  }),
  verification: z.object({
    programs: z.object({ pumpswap: z.string().min(32), "meteora-damm-v2": z.string().min(32) }),
    vaultDeltaTolerance: nonNeg,
    blockTimeToleranceSec: nonNeg,
    maxPendingRuns: int,
  }),
  rules: z.object({
    D0: z.object({ ratio: z.number().gt(1) }),
    R1: z.object({ minQuoteUsd: nonNeg, minSharePct: pct, severity }),
    R2: z.object({ singleTxSharePct: pct, cumulativeSharePct: pct, windowHours: pos, severity }),
    R3: z.object({ minRemovals: z.number().int().min(2), windowHours: pos, minTotalQuoteUsd: nonNeg, raiseLevels: int }),
    R4: z.object({ windowMin: pos, raiseLevels: int }),
    R5: z.object({ refillSharePct: pct, lowerLevels: int }),
  }),
  exclusions: z.array(
    z.object({
      id: z.string().min(1),
      description: z.string().min(1),
      match: z
        .object({
          poolOrigin: z.enum(["pumpfun-canonical", "pumpswap-user", "damm-v2", "unknown"]),
          dex,
          removerIsPoolCreator: z.boolean(),
        })
        .partial()
        .refine((m) => Object.keys(m).length > 0, "an exclusion must match at least one field"),
    }),
  ),
  rationale: z.record(z.string(), z.string()).optional(),
  cases: z.object({ realertCooldownHours: nonNeg, closeAfterHours: pos }),
  budget: z.object({
    maxCoinGeckoCallsPerRun: int,
    coingeckoPerSecond: pos,
    rpcPerSecond: pos,
    circuitBreakerErrorRate: z.number().min(0).max(1),
  }),
});

/** Validate a parsed policy file. Throws with the zod issues when it does not match. */
export function parsePolicy(json: unknown): Policy {
  return PolicySchema.parse(json) as Policy;
}

/** The current policy (v1). */
export function loadPolicyV1(): Policy {
  return parsePolicy(policyV1Json);
}

/** Policies by version, for replaying old runs against their own version. */
export function policyByVersion(version: string): Policy {
  if (version === "v1") return loadPolicyV1();
  throw new Error(`unknown policy version: ${version}`);
}
