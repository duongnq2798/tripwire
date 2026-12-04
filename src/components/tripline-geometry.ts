/**
 * Tripline geometry: every point is computed from data (docs/DESIGN.md section 2). Pure, no React.
 *
 * Coordinates are in a fixed viewBox (W × H); the SVG is drawn with preserveAspectRatio="none" and
 * non-scaling strokes, so lines keep their width at any size. Marks (flags, caps, labels) are placed by the
 * caller in an HTML layer using the returned percentages, so they never stretch.
 */
import type { Severity } from "../../agent/types";

export const VB_W = 1000;

export interface TripEvent {
  id: string;
  atMs: number;
  /** Share of the pre-event quote vault removed (0–100) for a removal; share restored (0–100) for a refill. */
  sharePct: number | null;
  kind: "remove" | "refill";
  severity?: Severity | null;
  backfilled?: boolean;
  disputed?: boolean;
  /** For DISPUTED: the depth CoinGecko's figure would imply (0–100), drawn as a faint ghost step. */
  ghostSharePct?: number | null;
}

export interface Window {
  fromMs: number;
  toMs: number;
}

export const xOf = (t: number, w: Window, W = VB_W) => {
  const span = Math.max(1, w.toMs - w.fromMs);
  return Math.min(W, Math.max(0, ((t - w.fromMs) / span) * W));
};
export const pctOf = (x: number, W = VB_W) => (x / W) * 100;

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const f = (n: number) => Math.round(n * 100) / 100;

export interface StepGeometry {
  /** Main path: level 1 at the left, stepping down (removal) or up (refill) at each event. */
  d: string;
  /** Ghost path for disputed events (CoinGecko-implied depth), or null. */
  ghostD: string | null;
  marks: Array<{ event: TripEvent; xPct: number; yPct: number; levelAfter: number }>;
  /** Level at the right edge (0–1 of the pre-window quote vault). */
  endLevel: number;
  endYPct: number;
}

/**
 * The single-pool line: starts taut at level 1; a removal of s% multiplies the level by (1 − s/100); a refill of
 * r% adds r/100 (capped at 1). The step is a short slant (the "trip"), not a cliff, so it reads as a kink.
 */
export function stepGeometry(events: TripEvent[], w: Window, H: number, pad = { top: 6, bottom: 6 }, W = VB_W): StepGeometry {
  const usable = H - pad.top - pad.bottom;
  const y = (level: number) => pad.top + (1 - clamp01(level)) * usable;
  const slant = W * 0.006;
  const sorted = [...events].filter((e) => e.atMs <= w.toMs).sort((a, b) => a.atMs - b.atMs);
  let level = 1;
  let d = `M0 ${f(y(1))}`;
  let ghostD: string | null = null;
  const marks: StepGeometry["marks"] = [];
  for (const e of sorted) {
    const x = xOf(e.atMs, w, W);
    const share = clamp01((e.sharePct ?? 0) / 100);
    const before = level;
    level = e.kind === "remove" ? before * (1 - share) : Math.min(1, before + share);
    const x2 = Math.min(W, x + slant);
    d += ` L${f(x)} ${f(y(before))} L${f(x2)} ${f(y(level))}`;
    if (e.disputed && e.ghostSharePct != null) {
      const g = before * (1 - clamp01(e.ghostSharePct / 100));
      ghostD = (ghostD ?? "") + `M${f(x)} ${f(y(before))} L${f(x2)} ${f(y(g))} L${f(Math.min(W, x2 + W * 0.05))} ${f(y(g))}`;
    }
    marks.push({ event: e, xPct: pctOf(x, W), yPct: (y(level) / H) * 100, levelAfter: level });
  }
  d += ` L${W} ${f(y(level))}`;
  return { d, ghostD, marks, endLevel: level, endYPct: (y(level) / H) * 100 };
}

/**
 * The draw-on-view plan for a line with exactly one removal (the home page's newest catch). It is
 * `stepGeometry` cut into the three pieces that move separately, with the same points:
 *
 *  - `taut`: level 1 from the left edge to the removal (drawn first, never moves);
 *  - `kink`: the trip itself, from level 1 down to the level left after the removal;
 *  - `rest`: the line after the removal, at the level left, to the right edge.
 *
 * Before the trip, `rest` is lifted by `liftPct` (percent of the drawing's height, negative = up), so the whole
 * line reads as taut at level 1; the trip lowers it to its recorded level (transform only). Null when the line is
 * not a single removal inside the window, or when it is disputed (its ghost step, the depth CoinGecko's figure
 * would imply, belongs with it): those lines are drawn static.
 */
export interface TripDrawPlan {
  taut: string;
  kink: string;
  rest: string;
  /** Where the removal is, as a percentage of the width. */
  xPct: number;
  /** Where the kink starts and ends, in viewBox units (the dash phase of `kink` and `rest` continues from here). */
  x: number;
  x2: number;
  /** Level 1 and the level left, as percentages of the height. */
  startYPct: number;
  endYPct: number;
  liftPct: number;
  /** Share of the quote vault left after the removal (0–1), the same value stepGeometry ends on. */
  levelAfter: number;
}

export function tripDrawPlan(events: TripEvent[], w: Window, H: number, pad = { top: 6, bottom: 6 }, W = VB_W): TripDrawPlan | null {
  if (events.length !== 1) return null;
  const e = events[0];
  if (e.kind !== "remove" || e.atMs < w.fromMs || e.atMs > w.toMs) return null;
  if (e.disputed && e.ghostSharePct != null) return null;
  const g = stepGeometry(events, w, H, pad, W);
  const m = g.marks[0];
  if (!m) return null;
  const usable = H - pad.top - pad.bottom;
  const y1 = pad.top;
  const yA = pad.top + (1 - clamp01(m.levelAfter)) * usable;
  const x = xOf(e.atMs, w, W);
  const x2 = Math.min(W, x + W * 0.006);
  const startYPct = (y1 / H) * 100;
  return {
    taut: `M0 ${f(y1)} L${f(x)} ${f(y1)}`,
    kink: `M${f(x)} ${f(y1)} L${f(x2)} ${f(yA)}`,
    rest: `M${f(x2)} ${f(yA)} L${W} ${f(yA)}`,
    xPct: pctOf(x, W),
    x: f(x),
    x2: f(x2),
    startYPct,
    endYPct: g.endYPct,
    liftPct: startYPct - g.endYPct,
    levelAfter: m.levelAfter,
  };
}

export interface FieldLine {
  key: string;
  /** Removals on this pool inside the window. */
  events: TripEvent[];
}

export interface FieldGeometry {
  height: number;
  lines: Array<{
    key: string;
    y: number;
    /** Hairline from left to right with V-notches at each removal. */
    d: string;
    tripped: boolean;
    /** Notch segments only (coloured by severity / backfilled in the caller). */
    notches: Array<{ d: string; event: TripEvent }>;
  }>;
}

/**
 * The field: one hairline per watched pool, stacked. A removal of s% cuts a V-notch whose depth is
 * s/100 × amplitude. Notches are separate segments so the caller can colour them.
 */
export function fieldGeometry(lines: FieldLine[], w: Window, spacing: number, amplitude: number, W = VB_W): FieldGeometry {
  const half = W * 0.0045;
  const top = amplitude * 0.25 + 2;
  const out: FieldGeometry["lines"] = [];
  lines.forEach((line, i) => {
    const yb = top + i * spacing;
    const evs = line.events.filter((e) => e.kind === "remove" && e.atMs >= w.fromMs && e.atMs <= w.toMs).sort((a, b) => a.atMs - b.atMs);
    let d = `M0 ${f(yb)}`;
    const notches: Array<{ d: string; event: TripEvent }> = [];
    for (const e of evs) {
      const x = xOf(e.atMs, w, W);
      const depth = clamp01((e.sharePct ?? 0) / 100) * amplitude;
      const a = Math.max(0, x - half);
      const b = Math.min(W, x + half);
      d += ` L${f(a)} ${f(yb)} L${f(x)} ${f(yb + depth)} L${f(b)} ${f(yb)}`;
      notches.push({ d: `M${f(a)} ${f(yb)} L${f(x)} ${f(yb + depth)} L${f(b)} ${f(yb)}`, event: e });
    }
    d += ` L${W} ${f(yb)}`;
    out.push({ key: line.key, y: yb, d, tripped: evs.length > 0, notches });
  });
  return { height: top + Math.max(0, lines.length - 1) * spacing + amplitude + 2, lines: out };
}
