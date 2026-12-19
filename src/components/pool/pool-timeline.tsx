/**
 * One pool's (or one case's) tripline over time: steps down at each removal by the share of the quote vault that
 * left in that transaction, steps back up at refills. Marks sit in an HTML layer so they never stretch:
 *   ▲ severity flag = an alerted removal; short tick = a removal recorded without an alert; ^ caret = liquidity
 *   added back. Pure render, server or client.
 */
import type { Severity } from "../../../agent/types";
import { SeverityGlyph } from "@/components/severity-badge";
import { Tripline } from "@/components/tripline";
import { stepGeometry, type TripEvent, type Window } from "@/components/tripline-geometry";
import { utcDateTime, utcTime } from "@/lib/time";

export interface PoolTimelineEvent {
  id: string;
  atMs: number;
  kind: "remove" | "refill";
  /** Removal: share of the pre-event quote vault (0–100). Refill: share of the window's starting level restored (0–100). */
  sharePct: number | null;
  severity: Severity | null;
  alerted: boolean;
  backfilled: boolean;
  disputed?: boolean;
  ghostSharePct?: number | null;
}

/** A window that holds every event with room either side, ending now (or at the last event if later). */
export function timelineWindow(events: Array<{ atMs: number }>, nowMs: number, armedAtMs?: number | null): Window {
  const ts = events.map((e) => e.atMs).filter(Number.isFinite);
  if (armedAtMs != null && Number.isFinite(armedAtMs)) ts.push(armedAtMs);
  if (!ts.length) return { fromMs: nowMs - 24 * 3_600_000, toMs: nowMs };
  const first = Math.min(...ts);
  const toMs = Math.max(nowMs, ...ts);
  const span = Math.max(60 * 60_000, toMs - first);
  return { fromMs: first - span * 0.12, toMs };
}

export function PoolTimeline({
  events,
  window: w,
  armedAtMs,
  height = 96,
  nowMs,
  label,
}: {
  events: PoolTimelineEvent[];
  window: Window;
  armedAtMs?: number | null;
  height?: number;
  nowMs: number;
  /** Accessible summary of the drawing (the list beside it carries every value). */
  label: string;
}) {
  const trip: TripEvent[] = events.map((e) => ({
    id: e.id,
    atMs: e.atMs,
    sharePct: e.sharePct,
    kind: e.kind,
    severity: e.kind === "remove" && e.alerted ? e.severity : null,
    backfilled: e.backfilled,
    disputed: e.disputed,
    ghostSharePct: e.ghostSharePct ?? null,
  }));
  const g = stepGeometry(trip, w, height);
  const byId = new Map(events.map((e) => [e.id, e]));
  const endsNow = w.toMs >= nowMs - 60_000;
  return (
    <figure role="img" aria-label={label} className="m-0">
      <div className="relative pt-4">
        <Tripline events={trip} window={w} armedAtMs={armedAtMs} height={height} marks={false} />
        <div className="pointer-events-none absolute inset-x-0 top-4" style={{ height }} aria-hidden="true">
          {g.marks.map((m) => {
            const e = byId.get(m.event.id);
            if (!e) return null;
            if (e.kind === "refill") {
              return (
                <span key={e.id} className="absolute -translate-x-1/2 text-verified" style={{ left: `${m.xPct}%`, top: `calc(${m.yPct}% - 16px)` }}>
                  <svg width="10" height="8" viewBox="0 0 10 8">
                    <path d="M1 7 L5 1.5 L9 7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
              );
            }
            if (e.alerted && e.severity) {
              return (
                <span key={e.id} className="absolute -translate-x-1/2" style={{ left: `${m.xPct}%`, top: -14 }}>
                  <SeverityGlyph severity={e.severity} size={11} />
                </span>
              );
            }
            return <span key={e.id} className="absolute h-2 w-px -translate-x-1/2 bg-muted" style={{ left: `${m.xPct}%`, top: -10 }} />;
          })}
        </div>
      </div>
      <figcaption className="ledger mt-1.5 flex justify-between gap-3 text-[0.6875rem] text-muted" aria-hidden="true">
        <span>{utcDateTime(w.fromMs)}</span>
        <span>{endsNow ? `stopped, ${utcTime(nowMs)}` : utcDateTime(w.toMs)}</span>
      </figcaption>
    </figure>
  );
}

/** Legend for the marks, in words (shape carries the meaning, never colour alone). */
export function PoolTimelineLegend({ showArming = true }: { showArming?: boolean }) {
  return (
    <ul className="face flex flex-wrap gap-x-5 gap-y-1.5 text-caption text-muted">
      <li className="inline-flex items-center gap-1.5">
        <SeverityGlyph severity="CRITICAL" size={10} /> removal that alerted (the flag&rsquo;s shape shows its level)
      </li>
      <li className="inline-flex items-center gap-1.5">
        <span className="inline-block h-2 w-px bg-muted" aria-hidden="true" /> removal recorded, no alert
      </li>
      <li className="inline-flex items-center gap-1.5 text-verified">
        <svg width="10" height="8" viewBox="0 0 10 8" aria-hidden="true">
          <path d="M1 7 L5 1.5 L9 7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="text-muted">liquidity added back</span>
      </li>
      {showArming ? (
        <li className="inline-flex items-center gap-1.5">
          <span className="inline-block h-3 border-l border-dashed border-line-strong" aria-hidden="true" /> Tripwire started watching
        </li>
      ) : null}
    </ul>
  );
}
