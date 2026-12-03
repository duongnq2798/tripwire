import type { Severity } from "../../agent/types";

const STYLE: Record<Severity, { text: string; fill: "none" | "half" | "full"; label: string }> = {
  NOTICE: { text: "text-notice", fill: "none", label: "Notice" },
  WARNING: { text: "text-warning", fill: "half", label: "Warning" },
  CRITICAL: { text: "text-signal", fill: "full", label: "Critical" },
};

/** Severity glyph: open (NOTICE), half-filled (WARNING), filled (CRITICAL) triangle. Shape carries the level. */
export function SeverityGlyph({ severity, size = 12, className = "" }: { severity: Severity; size?: number; className?: string }) {
  const s = STYLE[severity];
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" className={`${s.text} shrink-0 ${className}`}>
      {s.fill === "half" && <path d="M6 1.6 L10.8 10.4 L6 10.4 Z" fill="currentColor" />}
      <path d="M6 1.6 L10.8 10.4 L1.2 10.4 Z" fill={s.fill === "full" ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Severity: glyph + label + colour, never colour alone. Severity is a Tripwire computation (policy table),
 * not a CoinGecko field; pages that show it say so once near the list.
 */
export function SeverityBadge({ severity, className = "" }: { severity: Severity; className?: string }) {
  const s = STYLE[severity];
  return (
    <span className={`face inline-flex items-center gap-1.5 text-small font-semibold uppercase tracking-[0.06em] ${s.text} ${className}`}>
      <SeverityGlyph severity={severity} />
      {s.label}
    </span>
  );
}
