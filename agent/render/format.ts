/**
 * Deterministic display formatting of evidence rows. The string a slot is filled with is ALWAYS
 * formatValue(row): the number-lock check rebuilds the text from these strings, so formatting must be pure
 * and locale-independent.
 */
import type { EvidenceRow } from "../types";

const NA = "n/a";

/** Fixed en-US grouping, independent of the machine locale. */
function group(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Fixed-point with grouping and trailing zeros trimmed (keeps at least `minFrac` decimals). With `truncate`
 * the value is cut toward zero instead of rounded, so a shown value never crosses a policy threshold the raw
 * value did not reach (89.96% shows as "89.9%", not "90%"; $4,999.60 as "$4,999", not "$5,000").
 */
function fixed(n: number, maxFrac: number, minFrac = 0, truncate = false): string {
  const neg = n < 0;
  let s: string;
  if (truncate) {
    // Extra digits first (no float multiply), then cut: 0.29 stays 0.29, 89.96 → "89.9".
    const wide = Math.abs(n).toFixed(Math.min(20, maxFrac + 10));
    const dot = wide.indexOf(".");
    s = dot < 0 ? wide : maxFrac > 0 ? wide.slice(0, dot + 1 + maxFrac) : wide.slice(0, dot);
  } else s = Math.abs(n).toFixed(maxFrac);
  if (s.includes(".")) {
    const [i, frac] = s.split(".");
    let f = frac.replace(/0+$/, "");
    while (f.length < minFrac) f += "0";
    s = f ? `${group(i)}.${f}` : group(i);
  } else s = group(s);
  return (neg && /[1-9]/.test(s) ? "-" : "") + s;
}

/** Amounts of tokens (SOL, USDC, base tokens, LP): more decimals for small values. */
export function formatAmount(n: number): string {
  const a = Math.abs(n);
  if (a === 0) return "0";
  if (a >= 1000) return fixed(n, 2);
  if (a >= 1) return fixed(n, 4);
  // Small values: up to 4 significant digits, never in exponent notation.
  const digits = Math.min(12, Math.max(4, Math.ceil(-Math.log10(a)) + 3));
  return fixed(n, digits);
}

/** USD, truncated toward zero: never rounded up across a policy threshold such as R1's $5,000. */
export function formatUsd(n: number): string {
  const a = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (a >= 1000) return `${sign}$${fixed(a, 0, 0, true)}`;
  if (a >= 1) return `${sign}$${fixed(a, 2, 2, true)}`;
  if (a === 0) return "$0";
  const digits = Math.min(14, Math.max(2, Math.ceil(-Math.log10(a)) + 3));
  return `${sign}$${fixed(a, digits, 0, true)}`;
}

/**
 * Percent on the 0–100 scale, truncated toward zero to one decimal, so a shown share never reaches a policy
 * threshold (R1 25%, R2 75% / 90%) that the raw share did not. Values just under 100 never show as "100%".
 */
export function formatPct(n: number): string {
  if (n === 100) return "100%";
  if (n > 99.9 && n < 100) return ">99.9%";
  if (n < -99.9 && n > -100) return "<-99.9%";
  if (n > 0 && n < 0.1) return "<0.1%";
  if (n < 0 && n > -0.1) return ">-0.1%";
  return `${fixed(n, 1, 0, true)}%`;
}

/** Address / signature: first 4 and last 4 characters. */
export function truncateAddress(s: string): string {
  return s.length > 12 ? `${s.slice(0, 4)}…${s.slice(-4)}` : s;
}

function formatIso(ms: number): string {
  if (!Number.isFinite(ms)) return NA;
  const d = new Date(ms).toISOString();
  return `${d.slice(0, 10)} ${d.slice(11, 16)} UTC`;
}

export function formatValue(row: Pick<EvidenceRow, "value" | "unit">): string {
  const v = row.value;
  if (v === null || v === undefined) return NA;
  switch (row.unit) {
    case "SOL":
    case "USDC":
      return typeof v === "number" ? `${formatAmount(v)} ${row.unit}` : `${v} ${row.unit}`;
    case "token":
      return typeof v === "number" ? `${formatAmount(v)} tokens` : String(v);
    case "lp-token":
      return typeof v === "number" ? `${formatAmount(v)} LP` : String(v);
    case "USD":
      return typeof v === "number" ? formatUsd(v) : String(v);
    case "pct":
      return typeof v === "number" ? formatPct(v) : String(v);
    case "ratio":
      return typeof v === "number" ? `${fixed(v, v >= 10 ? 0 : 2)}x` : String(v);
    case "count":
      return typeof v === "number" ? group(String(Math.round(v))) : String(v);
    case "slot":
      return String(v);
    case "seconds":
      return typeof v === "number" ? `${fixed(v, 0)} s` : String(v);
    case "unix-s":
      return typeof v === "number" ? formatIso(v * 1000) : String(v);
    case "iso":
      return typeof v === "string" ? formatIso(Date.parse(v)) : String(v);
    case "address":
    case "signature":
      return typeof v === "string" ? truncateAddress(v) : String(v);
    case "bool":
      return v === true ? "yes" : v === false ? "no" : String(v);
    case "raw":
      return String(v);
    case "text": {
      const s = String(v);
      return /^[0-9a-f]{64}$/.test(s) ? `${s.slice(0, 12)}…` : s;
    }
  }
  return String(v);
}
