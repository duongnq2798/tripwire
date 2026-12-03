/**
 * The signature drawing. Pure render (no hooks, no data access): usable from server and client components.
 *
 *  - <Tripline>: one pool's line over a window, stepping down at removals (share of the quote vault, exact from
 *    the transaction) and up at refills. Stroke style carries the verification state (docs/DESIGN.md 2.1).
 *  - <TriplineField>: every watched pool as a hairline, notched at each removal.
 */
import type { Severity } from "../../agent/types";
import { SeverityGlyph } from "./severity-badge";
import { fieldGeometry, pctOf, stepGeometry, VB_W, xOf, type FieldLine, type TripEvent, type Window } from "./tripline-geometry";

export type { TripEvent, Window, FieldLine } from "./tripline-geometry";

/** recorded = checked on Solana by the agent (dashed); solid = verified in your browser; pending / unverified as named. */
export type TriplineStroke = "recorded" | "solid" | "pending" | "unverified" | "mismatch";

const DASH: Record<TriplineStroke, string | undefined> = {
  recorded: "7 5",
  solid: undefined,
  pending: "1 5",
  unverified: "7 5",
  mismatch: "7 5",
};

const SEVERITY_STROKE: Record<Severity, string> = {
  NOTICE: "var(--c-notice)",
  WARNING: "var(--c-warning)",
  CRITICAL: "var(--c-signal)",
};

export function Tripline({
  events,
  window: w,
  armedAtMs,
  height = 72,
  stroke = "recorded",
  marks = true,
  weight = 2,
  className = "",
}: {
  events: TripEvent[];
  window: Window;
  /** When Tripwire started watching (the arming peg). Events before it are backfilled. */
  armedAtMs?: number | null;
  height?: number;
  stroke?: TriplineStroke;
  marks?: boolean;
  weight?: number;
  className?: string;
}) {
  const g = stepGeometry(events, w, height);
  const allBackfilled = events.length > 0 && events.every((e) => e.backfilled);
  const colour =
    stroke === "mismatch"
      ? "var(--c-fault)"
      : stroke === "unverified" || stroke === "pending" || allBackfilled
        ? "var(--c-muted)"
        : stroke === "solid"
          ? "var(--c-ink)"
          : "var(--c-ink)";
  const pegX = armedAtMs != null && armedAtMs > w.fromMs && armedAtMs < w.toMs ? xOf(armedAtMs, w) : null;
  return (
    <div className={`relative w-full ${className}`} style={{ height }}>
      <svg viewBox={`0 0 ${VB_W} ${height}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
        {pegX !== null ? <line x1={pegX} x2={pegX} y1={2} y2={height - 2} className="tl-stroke" stroke="var(--c-line-strong)" strokeWidth={1} strokeDasharray="2 3" /> : null}
        {g.ghostD ? <path d={g.ghostD} className="tl-stroke" stroke="var(--c-muted)" strokeWidth={1} strokeDasharray="2 3" opacity={0.7} /> : null}
        <path d={g.d} className="tl-stroke" stroke={colour} strokeWidth={weight} strokeDasharray={DASH[stroke]} />
      </svg>
      {marks
        ? g.marks.map((m) =>
            m.event.kind === "remove" && m.event.severity ? (
              <span key={m.event.id} className="pointer-events-none absolute -translate-x-1/2" style={{ left: `${m.xPct}%`, top: -2 }} aria-hidden="true">
                <SeverityGlyph severity={m.event.severity} size={11} />
              </span>
            ) : null,
          )
        : null}
      {/* End cap: filled dot once verified in the browser, × on mismatch, ring otherwise. */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute right-0 flex h-2.5 w-2.5 -translate-y-1/2 translate-x-1/2 items-center justify-center"
        style={{ top: `${g.endYPct}%` }}
      >
        {stroke === "mismatch" ? (
          <svg width="10" height="10" viewBox="0 0 10 10" className="text-fault">
            <path d="M2 2 L8 8 M8 2 L2 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        ) : (
          <span className={`block h-2 w-2 rounded-pill border-[1.5px] ${stroke === "solid" ? "border-ink bg-ink" : "border-ink bg-bg"} ${colour === "var(--c-muted)" ? "border-muted" : ""}`} />
        )}
      </span>
    </div>
  );
}

/** The field of every watched pool: one hairline each, notched at removals inside the window. */
export function TriplineField({
  lines,
  window: w,
  armedAtMs,
  spacing = 3,
  amplitude = 16,
  className = "",
}: {
  lines: FieldLine[];
  window: Window;
  armedAtMs?: number | null;
  spacing?: number;
  amplitude?: number;
  className?: string;
}) {
  const g = fieldGeometry(lines, w, spacing, amplitude);
  const pegX = armedAtMs != null && armedAtMs > w.fromMs && armedAtMs < w.toMs ? xOf(armedAtMs, w) : null;
  return (
    <div className={`relative w-full ${className}`} style={{ height: g.height }}>
      <svg viewBox={`0 0 ${VB_W} ${g.height}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden="true">
        {pegX !== null ? <rect x={0} y={0} width={pegX} height={g.height} fill="var(--c-surface-2)" opacity={0.55} /> : null}
        {g.lines.map((l) =>
          l.tripped ? null : <path key={l.key} d={l.d} className="tl-stroke" stroke="var(--c-hair)" strokeWidth={0.75} />,
        )}
        {g.lines.map((l) =>
          l.tripped ? (
            <g key={l.key}>
              <path d={l.d} className="tl-stroke" stroke="var(--c-muted)" strokeWidth={0.9} />
              {l.notches.map((n) => (
                <path
                  key={n.event.id}
                  d={n.d}
                  className="tl-stroke"
                  stroke={n.event.backfilled || !n.event.severity ? "var(--c-muted)" : SEVERITY_STROKE[n.event.severity]}
                  strokeWidth={n.event.backfilled ? 1 : 1.6}
                />
              ))}
            </g>
          ) : null,
        )}
        {pegX !== null ? <line x1={pegX} x2={pegX} y1={0} y2={g.height} className="tl-stroke" stroke="var(--c-ink)" strokeWidth={1.25} /> : null}
      </svg>
      {pegX !== null ? (
        <span aria-hidden="true" className="absolute -top-1 h-2 w-2 -translate-x-1/2 rounded-pill bg-ink" style={{ left: `${pctOf(pegX)}%` }} />
      ) : null}
    </div>
  );
}
