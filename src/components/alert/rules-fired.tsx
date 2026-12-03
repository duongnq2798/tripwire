import Link from "next/link";
import type { AlertFile, EvidenceUnit, RuleHit, RuleId } from "../../../agent/types";
import { RULE_NAME } from "../../../agent/policy/severity";
import policyV1 from "../../../agent/policy/policy.v1.json";
import { ArrowRight } from "@/components/icons";
import { Rc as Num } from "./rc";
import { findRow, fromEvidence, type Receipt } from "@/lib/receipts";
import { CheckGlyph } from "./section";
import { alertRec, sameNumber, seg } from "./records";

/**
 * Rules fired, with the exact inputs and thresholds the agent recorded in the alert (hits[].inputs, written with
 * the policy version in force). A value that is also an evidence row cites the row; thresholds cite the alert
 * record. The comparison marks restate what the agent decided; they are not re-decided here.
 */

/** Rule names in sentence case (agent/policy/severity.ts RULE_NAME is the upper-case source). */
export const RULE_TITLE: Record<RuleId, string> = {
  V: "Verified on Solana",
  D0: "Disputed",
  R1: "Pull",
  R2: "Drain",
  R3: "Repeat remover",
  R4: "Remove and sell",
  R5: "Refill",
};

const EFFECT: Record<RuleHit["effect"], string> = {
  gate: "Gate: must pass before any rule runs",
  flag: "Flag only: changes no severity",
  trigger: "Trigger: sets a severity",
  raise: "Raises the severity",
  lower: "Lowers the severity",
};

type Meta = { label: string; unit?: EvidenceUnit; key?: string };

/** Input name → label, unit, and the evidence key that holds the same value (if any). */
const INPUT: Record<string, Meta> = {
  status: { label: "Verification status", unit: "text", key: "verification.status" },
  checksPassed: { label: "Checks passed", unit: "count" },
  checksTotal: { label: "Checks run", unit: "count" },
  passed: { label: "Gate passed", unit: "bool" },
  program: { label: "Pool program invoked", unit: "address", key: "tx.program" },
  signer: { label: "Transaction signer", unit: "address", key: "tx.signer" },
  blockTimeDeltaSec: { label: "Block time minus CoinGecko timestamp", unit: "seconds", key: "tx.blockTimeDeltaSec" },
  quoteRemovedUsd: { label: "Quote side removed, in USD", unit: "USD", key: "quoteRemovedUsd" },
  sharePct: { label: "Share of the quote vault removed", unit: "pct", key: "sharePct" },
  minQuoteUsd: { label: "Threshold: quote side removed, in USD", unit: "USD" },
  minSharePct: { label: "Threshold: share removed", unit: "pct" },
  severity: { label: "Severity this rule sets", unit: "text" },
  branch: { label: "Branch that fired", unit: "text" },
  cumulativeSharePct: { label: "Compounded share in the window", unit: "pct", key: "case.cumulativeSharePct" },
  cumulativeSharePctMin: { label: "Threshold: compounded share", unit: "pct" },
  removalsInWindow: { label: "Removals by this address in the window", unit: "count", key: "case.removalCount24h" },
  singleTxSharePct: { label: "Threshold: share in one transaction", unit: "pct" },
  windowHours: { label: "Window, hours", unit: "count" },
  appliedLevels: { label: "Levels actually raised", unit: "count" },
  minRemovals: { label: "Threshold: removals in the window", unit: "count" },
  minTotalQuoteUsd: { label: "Threshold: total quote side, in USD", unit: "USD" },
  raiseLevels: { label: "Raise by, levels", unit: "count" },
  priorTxSigs: { label: "Earlier removals counted", unit: "text" },
  lowerLevels: { label: "Lower by, levels", unit: "count" },
  totalQuoteRemovedUsd: { label: "Total quote side removed in the window, in USD", unit: "USD", key: "case.totalQuoteRemovedUsd24h" },
  usdUnknownRemovals: { label: "Removals with no USD price", unit: "count" },
  cgVolumeUsd: { label: "CoinGecko volume_in_usd (both sides)", unit: "USD", key: "event.volumeUsd" },
  chainQuoteRemoved: { label: "Quote side removed, by the chain", key: "quoteRemoved" },
  chainQuoteRemovedUsd: { label: "Quote side removed, by the chain, in USD", unit: "USD", key: "quoteRemovedUsd" },
  chainTwoSidedUsd: { label: "Both sides by the chain, in USD (2 × quote side)", unit: "USD" },
  decidedOn: { label: "Decided on", unit: "text" },
  disputeRatio: { label: "CoinGecko USD ÷ chain USD (both sides)", unit: "ratio", key: "disputeRatio" },
  quotePriceUsd: { label: "Quote token price (the event's own)", unit: "USD", key: "event.quotePriceUsd" },
  ratioThreshold: { label: "Threshold: ratio, either direction", unit: "ratio" },
  windowMin: { label: "Window, minutes after the removal", unit: "count" },
  refillSharePct: { label: "Threshold: share refilled", unit: "pct" },
};

/** Value-vs-threshold pairs the agent compared, per rule. */
const COMPARE: Partial<Record<RuleId, Array<{ value: string; op: "≥" | "=" | "outside"; threshold: string; when?: (h: RuleHit) => boolean }>>> = {
  V: [{ value: "checksPassed", op: "=", threshold: "checksTotal" }],
  D0: [{ value: "disputeRatio", op: "outside", threshold: "ratioThreshold" }],
  R1: [
    { value: "quoteRemovedUsd", op: "≥", threshold: "minQuoteUsd" },
    { value: "sharePct", op: "≥", threshold: "minSharePct" },
  ],
  R2: [
    { value: "sharePct", op: "≥", threshold: "singleTxSharePct", when: (h) => h.inputs.branch !== "cumulative" },
    { value: "cumulativeSharePct", op: "≥", threshold: "cumulativeSharePctMin", when: (h) => h.inputs.branch === "cumulative" },
  ],
  R3: [
    { value: "removalsInWindow", op: "≥", threshold: "minRemovals" },
    { value: "totalQuoteRemovedUsd", op: "≥", threshold: "minTotalQuoteUsd" },
  ],
};

function metaFor(name: string, a: AlertFile): Meta & { unit: EvidenceUnit } {
  const m = INPUT[name];
  if (m) return { ...m, unit: m.unit ?? (a.pool.quoteSymbol as EvidenceUnit) };
  const label = name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
  const unit: EvidenceUnit = /Usd$/.test(name) ? "USD" : /Pct$/.test(name) ? "pct" : /(Hours|Min|Levels|Count)$/.test(name) ? "count" : "raw";
  return { label, unit };
}

/** The receipt for one input: the evidence row when it holds the same value, else the alert record. */
function inputReceipt(a: AlertFile, hitIndex: number, hit: RuleHit, name: string): Receipt {
  const v = hit.inputs[name] ?? null;
  const m = metaFor(name, a);
  if (m.key) {
    const row = findRow(a.evidence, m.key);
    if (row && (hit.evidenceIds.includes(row.id) || sameNumber(row.value, v)) && sameNumber(row.value, v)) {
      const r = fromEvidence(a.evidence, row.id);
      if (r) return r;
    }
  }
  const unit = typeof v === "boolean" ? "bool" : typeof v === "string" ? (m.unit === "address" ? "address" : "text") : m.unit;
  return alertRec(a, `/hits/${hitIndex}/inputs/${seg(name)}`, `${RULE_NAME[hit.rule]}: ${m.label}`, v, unit);
}

function passes(op: "≥" | "=" | "outside", v: unknown, t: unknown): boolean | null {
  if (typeof v !== "number" || typeof t !== "number") return null;
  if (op === "≥") return v >= t;
  if (op === "=") return v === t;
  return v > t || v < 1 / t;
}

function RuleCard({ a, hit, index }: { a: AlertFile; hit: RuleHit; index: number }) {
  const used = new Set<string>();
  const compares = (COMPARE[hit.rule] ?? []).filter((c) => (!c.when || c.when(hit)) && c.value in hit.inputs && c.threshold in hit.inputs);
  compares.forEach((c) => {
    used.add(c.value);
    used.add(c.threshold);
  });
  const rest = Object.keys(hit.inputs).filter((k) => !used.has(k));
  const policy = a.policyVersion === policyV1.version ? policyV1 : null;
  const rationale = policy?.rationale?.[hit.rule as keyof typeof policyV1.rationale];
  return (
    <li className="rounded-md border border-line-strong bg-surface">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-3 sm:px-5">
        <h3 className="face flex items-baseline gap-2.5 text-title font-semibold">
          <span className="ledger text-small font-semibold text-signal">{hit.rule}</span>
          <span>{RULE_TITLE[hit.rule]}</span>
        </h3>
        <span className="face text-caption font-semibold uppercase tracking-[0.06em] text-muted">{EFFECT[hit.effect]}</span>
      </div>
      <div className="px-4 py-4 sm:px-5">
        {compares.length ? (
          <ul className="flex flex-col gap-2">
            {compares.map((c) => {
              const ok = passes(c.op, hit.inputs[c.value], hit.inputs[c.threshold]);
              return (
                <li key={c.value} className="grid grid-cols-[1.25rem_1fr] items-start gap-2">
                  <CheckGlyph ok={ok} className="pt-1" />
                  <span>
                    <span className="face block text-small text-muted">{metaFor(c.value, a).label}</span>
                    <span className="text-body">
                      <Num r={inputReceipt(a, index, hit, c.value)} className="font-medium" />{" "}
                      <span className="face text-muted">{c.op === "outside" ? "against a threshold of" : c.op === "=" ? "of" : "≥"}</span>{" "}
                      <Num r={inputReceipt(a, index, hit, c.threshold)} />
                      <span className="face text-small text-muted">
                        {c.op === "outside" ? " in either direction" : c.op === "=" ? " checks" : " threshold"}
                      </span>
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}
        {rest.length ? (
          <dl className={`grid gap-x-4 gap-y-1.5 text-small sm:grid-cols-[minmax(0,15rem)_1fr] ${compares.length ? "mt-4 border-t border-line pt-3" : ""}`}>
            {rest.map((k) => (
              <div key={k} className="contents">
                <dt className="face text-muted">{metaFor(k, a).label}</dt>
                <dd className="min-w-0 [overflow-wrap:anywhere]">
                  {k === "priorTxSigs" && typeof hit.inputs[k] === "string" ? (
                    <span className="flex flex-wrap gap-x-3">
                      {String(hit.inputs[k])
                        .split(",")
                        .filter(Boolean)
                        .map((s) => (
                          <Link key={s} href={`/alert/${s}`} className="ledger link" aria-label={`Earlier removal ${s}`}>
                            {s.slice(0, 4)}…{s.slice(-4)}
                          </Link>
                        ))}
                    </span>
                  ) : (
                    <Num r={inputReceipt(a, index, hit, k)} />
                  )}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        {rationale ? <p className="mt-4 border-t border-line pt-3 text-small text-muted">{rationale}</p> : null}
      </div>
    </li>
  );
}

export function RulesFired({ a }: { a: AlertFile }) {
  const notFired = (["D0", "R1", "R2", "R3", "R4", "R5"] as RuleId[]).filter((r) => !a.rulesFired.includes(r));
  return (
    <div>
      <ol className="grid gap-4 lg:grid-cols-2">
        {a.hits.map((h, i) => (
          <RuleCard key={`${h.rule}-${i}`} a={a} hit={h} index={i} />
        ))}
      </ol>
      <p className="mt-4 text-small text-muted">
        Did not fire:{" "}
        {notFired.map((r, i) => (
          <span key={r}>
            {i ? ", " : ""}
            <span className="ledger">{r}</span> {RULE_TITLE[r].toLowerCase()}
            {r === "R4" && a.removerActivity?.status === "n/a" ? <span> (n/a, not counted)</span> : null}
          </span>
        ))}
        .{" "}
        <Link href="/policy" className="face link inline-flex items-center gap-1 font-semibold text-ink">
          Policy <span className="ledger">{a.policyVersion}</span> <ArrowRight size={12} />
        </Link>
      </p>
      {a.policyVersion !== policyV1.version ? (
        <p className="mt-2 text-small text-warning">
          This alert was decided under policy <span className="ledger">{a.policyVersion}</span>; the rule texts above are omitted because this site bundles
          only <span className="ledger">{policyV1.version}</span>. Inputs and thresholds are as the agent recorded them.
        </p>
      ) : null}
    </div>
  );
}

