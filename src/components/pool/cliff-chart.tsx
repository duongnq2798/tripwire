/**
 * The cliff: one pool's SOL (or USDC) side from the pool's creation, stepping down at each removal by the share of
 * the vault that left in that transaction (exact, from the transaction's own balances) and back up at adds.
 *
 * The x-axis starts when the pool was created, so a pool that lived 35 minutes looks like it. When the time since
 * the last event is long, it is folded behind an axis break (two slanted ticks) into the last 14% of the width,
 * and the break is named in words under the line: the drawing never pretends the scale is continuous.
 *
 * A faint price line (closes of CoinGecko's 5-minute candles, from the stored OHLCV response) can sit behind it.
 * Pure render (no hooks, no data access): server or client. Marks and labels are HTML, so strokes never stretch.
 */
import type { Severity } from "../../../agent/types";
import { SeverityGlyph } from "@/components/severity-badge";
import type { TriplineStroke } from "@/components/tripline";

export const CLIFF_VB_W = 1000;
const TAIL_FRAC = 0.14;
const GAP = 14; // viewBox units of empty line at the break
const MIN = 60_000;

export interface CliffEvent {
  id: string;
  atMs: number;
  kind: "remove" | "refill";
  /** Removal: share of the pre-event vault (0–100). Add: share of the starting level restored (0–100). */
  sharePct: number | null;
  severity?: Severity | null;
  /** Alerted removals carry a severity flag on the pool page. */
  alerted?: boolean;
  backfilled?: boolean;
  /** DISPUTED: the depth CoinGecko's figure would imply (0–100), drawn as a faint ghost step. */
  disputed?: boolean;
  ghostSharePct?: number | null;
}

export interface CliffScale {
  startMs: number;
  /** End of the continuous part of the axis. */
  mainEndMs: number;
  /** Right edge (now, or the newest event if later). */
  endMs: number;
  /** True when [mainEndMs, endMs] is folded behind a break. */
  folded: boolean;
  /** Whether the line starts at the pool's creation (false: no creation time on record). */
  fromCreation: boolean;
}

/**
 * The axis: from the pool's creation (or 30 min before the first event when creation is unknown) to a little
 * after the last event; the rest, up to `endMs`, is folded when it is longer than the main part allows.
 */
export function cliffScale(events: Array<{ atMs: number }>, createdAtMs: number | null, endMs: number): CliffScale {
  const ts = events.map((e) => e.atMs).filter(Number.isFinite);
  const first = ts.length ? Math.min(...ts) : endMs;
  const last = ts.length ? Math.max(...ts) : endMs;
  const fromCreation = createdAtMs !== null && Number.isFinite(createdAtMs) && createdAtMs <= first;
  const startMs = fromCreation ? createdAtMs! : first - 30 * MIN;
  const end = Math.max(endMs, last);
  const mainEndMs = Math.max(last + 15 * MIN, last + 0.5 * (last - startMs));
  if (end <= mainEndMs + 5 * MIN) return { startMs, mainEndMs: end, endMs: end, folded: false, fromCreation };
  return { startMs, mainEndMs, endMs: end, folded: true, fromCreation };
}

/** Time → x in viewBox units (0..CLIFF_VB_W), piecewise when folded. */
export function cliffX(t: number, s: CliffScale): number {
  const W = CLIFF_VB_W;
  const mainW = s.folded ? W * (1 - TAIL_FRAC) : W;
  if (t <= s.mainEndMs) return Math.max(0, Math.min(mainW, ((t - s.startMs) / Math.max(1, s.mainEndMs - s.startMs)) * mainW));
  const tail0 = mainW + GAP;
  return Math.min(W, tail0 + ((t - s.mainEndMs) / Math.max(1, s.endMs - s.mainEndMs)) * (W - tail0));
}

export const cliffPct = (t: number, s: CliffScale) => (cliffX(t, s) / CLIFF_VB_W) * 100;
/** x of the break, in percent (null when not folded). */
export const breakPct = (s: CliffScale) => (s.folded ? (100 * (CLIFF_VB_W * (1 - TAIL_FRAC) + GAP / 2)) / CLIFF_VB_W : null);

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const f = (n: number) => Math.round(n * 100) / 100;

interface Geometry {
  d: string;
  ghost: string | null;
  marks: Array<{ e: CliffEvent; xPct: number; yPct: number }>;
  endYPct: number;
  price: string | null;
}

function geometry(events: CliffEvent[], s: CliffScale, H: number, price: Array<[number, number]> | null): Geometry {
  const pad = 6;
  const usable = H - 2 * pad;
  const y = (level: number) => pad + (1 - clamp01(level)) * usable;
  const slant = CLIFF_VB_W * 0.006;
  const breakX = s.folded ? CLIFF_VB_W * (1 - TAIL_FRAC) : null;
  const sorted = [...events].filter((e) => e.atMs >= s.startMs && e.atMs <= s.endMs).sort((a, b) => a.atMs - b.atMs);
  let level = 1;
  let d = `M0 ${f(y(1))}`;
  let broke = false;
  const lineTo = (x: number, yy: number) => {
    if (breakX !== null && !broke && x > breakX) {
      d += ` L${f(breakX)} ${f(yy)} M${f(breakX + GAP)} ${f(yy)}`;
      broke = true;
    }
    d += ` L${f(x)} ${f(yy)}`;
  };
  const marks: Geometry["marks"] = [];
  let ghost: string | null = null;
  for (const e of sorted) {
    const x = cliffX(e.atMs, s);
    const share = clamp01((e.sharePct ?? 0) / 100);
    const before = level;
    level = e.kind === "remove" ? before * (1 - share) : Math.min(1, before + share);
    lineTo(x, y(before));
    d += ` L${f(Math.min(CLIFF_VB_W, x + slant))} ${f(y(level))}`;
    if (e.disputed && e.ghostSharePct != null) {
      const gl = before * (1 - clamp01(e.ghostSharePct / 100));
      const x2 = Math.min(CLIFF_VB_W, x + slant);
      ghost = (ghost ?? "") + `M${f(x)} ${f(y(before))} L${f(x2)} ${f(y(gl))} L${f(Math.min(CLIFF_VB_W, x2 + CLIFF_VB_W * 0.05))} ${f(y(gl))}`;
    }
    marks.push({ e, xPct: (x / CLIFF_VB_W) * 100, yPct: (y(level) / H) * 100 });
  }
  lineTo(CLIFF_VB_W, y(level));

  let priceD: string | null = null;
  const pts = (price ?? []).filter(([t, p]) => t >= s.startMs && t <= s.endMs && Number.isFinite(p) && p >= 0).sort((a, b) => a[0] - b[0]);
  const max = pts.reduce((m, [, p]) => Math.max(m, p), 0);
  if (pts.length >= 2 && max > 0) {
    let pb = false;
    priceD = "";
    pts.forEach(([t, p], i) => {
      const x = cliffX(t, s);
      const yy = y(p / max);
      if (breakX !== null && !pb && x > breakX) {
        pb = true;
        priceD += ` M${f(x)} ${f(yy)}`;
        return;
      }
      priceD += `${i ? " L" : "M"}${f(x)} ${f(yy)}`;
    });
  }
  return { d, ghost, marks, endYPct: (y(level) / H) * 100, price: priceD };
}

const DASH: Record<TriplineStroke, string | undefined> = { recorded: "7 5", solid: undefined, pending: "1 5", unverified: "7 5", mismatch: "7 5" };

/**
 * The line itself, in one verification state (recorded: dashed; solid: verified in this browser; mismatch).
 * `flags`: draw severity flags over alerted removals (the pool page; the alert page labels its one removal).
 */
export function CliffLine({
  events,
  scale: s,
  height = 120,
  stroke = "recorded",
  weight = 2,
  price = null,
  armedAtMs = null,
  flags = false,
  hideMarkFor = null,
  className = "",
}: {
  events: CliffEvent[];
  scale: CliffScale;
  height?: number;
  stroke?: TriplineStroke;
  weight?: number;
  price?: Array<[number, number]> | null;
  armedAtMs?: number | null;
  flags?: boolean;
  /** An event whose mark is left out because a direct label names it. */
  hideMarkFor?: string | null;
  className?: string;
}) {
  const g = geometry(events, s, height, price);
  const allBackfilled = events.length > 0 && events.every((e) => e.backfilled);
  const colour = stroke === "mismatch" ? "var(--c-fault)" : stroke === "unverified" || stroke === "pending" || allBackfilled ? "var(--c-muted)" : "var(--c-ink)";
  const pegX = armedAtMs != null && armedAtMs > s.startMs && armedAtMs < s.endMs ? cliffX(armedAtMs, s) : null;
  const brk = s.folded ? CLIFF_VB_W * (1 - TAIL_FRAC) + GAP / 2 : null;
  return (
    <div className={`relative w-full ${className}`} style={{ height }}>
      <svg viewBox={`0 0 ${CLIFF_VB_W} ${height}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
        {g.price ? <path d={g.price} className="tl-stroke" stroke="var(--c-hair)" strokeWidth={1.25} strokeLinejoin="round" /> : null}
        {pegX !== null ? <line x1={pegX} x2={pegX} y1={2} y2={height - 2} className="tl-stroke" stroke="var(--c-line-strong)" strokeWidth={1} strokeDasharray="2 3" /> : null}
        {g.ghost ? <path d={g.ghost} className="tl-stroke" stroke="var(--c-muted)" strokeWidth={1} strokeDasharray="2 3" opacity={0.7} /> : null}
        <path d={g.d} className="tl-stroke" stroke={colour} strokeWidth={weight} strokeDasharray={DASH[stroke]} />
      </svg>
      {brk !== null ? (
        <span aria-hidden="true" className="pointer-events-none absolute -translate-x-1/2 text-line-strong" style={{ left: `${(brk / CLIFF_VB_W) * 100}%`, top: `calc(${g.endYPct}% - 7px)` }}>
          <svg width="12" height="14" viewBox="0 0 12 14">
            <path d="M1 12 L5 2 M7 12 L11 2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </span>
      ) : null}
      {flags
        ? g.marks.map((m) =>
            m.e.id === hideMarkFor ? null : m.e.kind === "refill" ? (
              <span key={m.e.id} aria-hidden="true" className="pointer-events-none absolute -translate-x-1/2 text-verified" style={{ left: `${m.xPct}%`, top: `calc(${m.yPct}% - 16px)` }}>
                <svg width="10" height="8" viewBox="0 0 10 8">
                  <path d="M1 7 L5 1.5 L9 7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
            ) : m.e.alerted && m.e.severity ? (
              <span key={m.e.id} aria-hidden="true" className="pointer-events-none absolute -translate-x-1/2" style={{ left: `${m.xPct}%`, top: -14 }}>
                <SeverityGlyph severity={m.e.severity} size={11} />
              </span>
            ) : (
              <span key={m.e.id} aria-hidden="true" className="pointer-events-none absolute h-2 w-px -translate-x-1/2 bg-muted" style={{ left: `${m.xPct}%`, top: -10 }} />
            ),
          )
        : null}
      {/* Start cap: the pool's birth (a filled dot) when the line starts at creation. */}
      {s.fromCreation ? (
        <span aria-hidden="true" className="pointer-events-none absolute left-0 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-pill bg-ink" style={{ top: `${(6 / height) * 100}%` }} />
      ) : null}
      <span aria-hidden="true" className="pointer-events-none absolute right-0 flex h-2.5 w-2.5 -translate-y-1/2 translate-x-1/2 items-center justify-center" style={{ top: `${g.endYPct}%` }}>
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

/** Closes of an OHLCV list ([t, o, h, l, c, v] rows, t = candle start in unix seconds) as [ms at the candle's end, close]. */
export function closesFromOhlcv(body: unknown, periodSec = 300): Array<[number, number]> | null {
  const list = (body as { data?: { attributes?: { ohlcv_list?: unknown } } } | null)?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(list)) return null;
  const out: Array<[number, number]> = [];
  for (const row of list) {
    if (!Array.isArray(row) || typeof row[0] !== "number" || typeof row[4] !== "number") continue;
    out.push([(row[0] + periodSec) * 1000, row[4]]);
  }
  return out.length >= 2 ? out : null;
}
