/**
 * Run status and anchor state as glyph + word + colour (never colour alone). The glyphs are the heartbeat
 * strip's ticks (docs/DESIGN.md 2.4), so a row in the table reads like the tick it came from. Pure.
 */
import type { AnchorStatus, RunStatus } from "../../../agent/types";

const RUN: Record<RunStatus, { word: string; cls: string }> = {
  OK: { word: "OK", cls: "text-ink" },
  DEGRADED: { word: "Degraded", cls: "text-warning" },
  FAILED: { word: "Failed", cls: "text-fault" },
};

export function RunStatusGlyph({ status, size = 14 }: { status: RunStatus; size?: number }) {
  return (
    <svg width={size * 0.5} height={size} viewBox="0 0 6 14" aria-hidden="true" className="shrink-0">
      {status === "OK" ? <rect x="1" y="1" width="4" height="12" fill="currentColor" /> : null}
      {status === "DEGRADED" ? (
        <>
          <rect x="1" y="1" width="4" height="5" fill="currentColor" />
          <rect x="1" y="8" width="4" height="5" fill="currentColor" />
        </>
      ) : null}
      {status === "FAILED" ? <rect x="1" y="9" width="4" height="4" fill="currentColor" /> : null}
    </svg>
  );
}

export function RunStatusBadge({ status, className = "" }: { status: RunStatus; className?: string }) {
  const s = RUN[status];
  return (
    <span className={`face inline-flex items-center gap-1.5 font-semibold ${s.cls} ${className}`}>
      <RunStatusGlyph status={status} />
      {s.word}
    </span>
  );
}

export const ANCHOR_WORDS: Record<AnchorStatus, string> = {
  anchored: "Anchored",
  pending: "Anchor pending",
  failed: "Anchor failed, retried on later runs",
  "not-configured": "Not anchored: anchoring not configured",
};

export const ANCHOR_SHORT: Record<AnchorStatus, string> = {
  anchored: "anchored",
  pending: "anchor pending",
  failed: "anchor failed",
  "not-configured": "not anchored",
};

/** Filled cap = anchored; hollow cap = pending / failed; no cap = not configured (said in words). */
export function AnchorMark({ status, short = false, className = "" }: { status: AnchorStatus; short?: boolean; className?: string }) {
  const cls = status === "anchored" ? "text-verified" : status === "failed" ? "text-fault" : "text-muted";
  return (
    <span className={`face inline-flex items-start gap-1.5 ${cls} ${className}`}>
      <svg width="8" height="14" viewBox="0 0 8 14" aria-hidden="true" className="mt-[0.1em] shrink-0">
        {status === "anchored" ? <rect x="1" y="1" width="6" height="3" fill="currentColor" /> : null}
        {status === "pending" || status === "failed" ? <rect x="1.5" y="1.5" width="5" height="2.5" fill="none" stroke="currentColor" strokeWidth="1" /> : null}
        <rect x="2" y="6" width="4" height="7" fill="currentColor" opacity={status === "anchored" ? 1 : 0.35} />
      </svg>
      {short ? <span title={ANCHOR_WORDS[status]}>{ANCHOR_SHORT[status]}</span> : ANCHOR_WORDS[status]}
    </span>
  );
}
