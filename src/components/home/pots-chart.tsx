/**
 * Home: every watched pot over the last 24 hours, as one hairline each (home only).
 *
 * A pot that lost money steps down at the removal and stays down: it never springs back, because nothing in the
 * data says it recovered (a later refill is a separate fact, shown on the pot's own page). Pots with a removal are
 * stacked oldest removal first, so the steps form one staircase across the day; pots with none are the quiet
 * hairlines underneath. The part of a line after its pot was emptied is drawn in the signal colour.
 *
 * Every point is computed from the alert index; the three direct labels carry receipts. The SVG is decorative
 * (aria-hidden); the caption and the feed below carry the same facts in words.
 */
import type { ReactNode } from "react";
import { Num } from "@/components/receipt";
import type { Receipt } from "@/lib/receipts";
import { cleanUntrusted } from "@/lib/text";
import { utcTime } from "@/lib/time";

const VB_W = 1000;
/** Vertical room per pot with a removal, and how far a line drops when all of its pot's SOL side leaves. */
const ROW = 5;
const DROP = 4;
/** Room per pot without a removal (hairlines). */
const QUIET_ROW = 3;
/** Tallest the stack of quiet hairlines may get. The watch list grew from about 70 quiet pots to about 500, and at
 * 3 units each the stack became a ~1,500 px block of near-invisible hairlines that read as an empty chart. Past this
 * height the hairlines close up into one band (every pot is still drawn). */
const QUIET_MAX_H = 72;
const TOP = 6;
const GAP = 24;
/** Below this level (share of the pot left), the line after the step is drawn as "emptied". */
const EMPTIED_LEVEL = 0.1;

export interface PotEvent {
  id: string;
  atMs: number;
  sharePct: number | null;
}

export interface PotLine {
  key: string;
  /** Name for the hover title (untrusted; cleaned here). */
  name: string | null;
  /** Alert to open when the line is tapped (the largest removal in the window). */
  href: string | null;
  events: PotEvent[];
}

export interface PotLabel {
  /** Pool address of a line in `lines`. */
  key: string;
  /** The label's content: the coin name and a dollar figure with its receipt. */
  children: ReactNode;
}

const f = (n: number) => Math.round(n * 100) / 100;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

interface Row {
  key: string;
  name: string | null;
  href: string | null;
  y0: number;
  d: string;
  /** Segment after the last removal (drawn in the signal colour when the pot was emptied). */
  tailD: string | null;
  emptied: boolean;
  /** Where the label anchors: the last step. */
  stepX: number;
  stepY: number;
}

function geometry(lines: PotLine[], w: { fromMs: number; toMs: number }) {
  const span = Math.max(1, w.toMs - w.fromMs);
  const xOf = (t: number) => Math.min(VB_W, Math.max(0, ((t - w.fromMs) / span) * VB_W));
  const slant = VB_W * 0.004;
  const inWindow = (e: PotEvent) => e.atMs >= w.fromMs && e.atMs <= w.toMs;
  const tripped = lines
    .map((l) => ({ ...l, events: l.events.filter(inWindow).sort((a, b) => a.atMs - b.atMs) }))
    .filter((l) => l.events.length > 0)
    .sort((a, b) => a.events[0].atMs - b.events[0].atMs || (a.key < b.key ? -1 : 1));
  const quiet = lines.filter((l) => !l.events.some(inWindow));

  const rows: Row[] = tripped.map((l, i) => {
    const y0 = TOP + i * ROW;
    const yAt = (level: number) => y0 + (1 - clamp01(level)) * DROP;
    let level = 1;
    let d = `M0 ${f(y0)}`;
    let stepX = 0;
    for (const e of l.events) {
      const x = xOf(e.atMs);
      const before = level;
      level = before * (1 - clamp01((e.sharePct ?? 0) / 100));
      const x2 = Math.min(VB_W, x + slant);
      d += ` L${f(x)} ${f(yAt(before))} L${f(x2)} ${f(yAt(level))}`;
      stepX = x2;
    }
    d += ` L${VB_W} ${f(yAt(level))}`;
    const emptied = level <= EMPTIED_LEVEL;
    return {
      key: l.key,
      name: l.name,
      href: l.href,
      y0,
      d,
      tailD: `M${f(stepX)} ${f(yAt(level))} L${VB_W} ${f(yAt(level))}`,
      emptied,
      stepX,
      stepY: yAt(level),
    };
  });
  const quietTop = TOP + Math.max(0, tripped.length - 1) * ROW + DROP + (tripped.length ? GAP : 0);
  const quietStep = Math.min(QUIET_ROW, QUIET_MAX_H / Math.max(1, quiet.length - 1));
  const quietRows = quiet.map((l, i) => ({ key: l.key, y: quietTop + i * quietStep }));
  const height = (quietRows.length ? quietRows[quietRows.length - 1].y : quietTop) + TOP;
  return { rows, quietRows, height, quietTop, xOf };
}

/** Pushes labels apart vertically (they keep a dot at their real point). */
function spread(ys: number[], min: number): number[] {
  const order = ys.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y);
  const out = [...ys];
  let last = -Infinity;
  for (const o of order) {
    const y = Math.max(o.y, last + min);
    out[o.i] = y;
    last = y;
  }
  return out;
}

export function PotsChart({
  lines,
  window: w,
  armedAtMs,
  armed = null,
  labels,
  quietCaption,
  className = "",
}: {
  lines: PotLine[];
  window: { fromMs: number; toMs: number };
  /** When Tripwire started watching; removals before it were found on first look. */
  armedAtMs: number | null;
  /** The receipt behind that time (the first run record's startedAt); the label opens it. */
  armed?: Receipt | null;
  labels: PotLabel[];
  /** Words under the stack of quiet hairlines (e.g. "69 pots: no money taken out"). */
  quietCaption?: ReactNode;
  className?: string;
}) {
  const g = geometry(lines, w);
  const pegX = armedAtMs != null && armedAtMs > w.fromMs && armedAtMs < w.toMs ? g.xOf(armedAtMs) : null;
  const pegPct = pegX !== null ? (pegX / VB_W) * 100 : null;
  const byKey = new Map(g.rows.map((r) => [r.key, r]));
  const placed = labels.map((l) => ({ l, r: byKey.get(l.key) })).filter((x): x is { l: PotLabel; r: Row } => !!x.r);
  const labelYs = spread(
    placed.map((p) => p.r.stepY),
    26,
  );

  return (
    <div className={className}>
      {/* The start marker's label sits on the marker itself, above the plot. */}
      <div className="relative h-6">
        {pegPct !== null ? (
          <span
            className="face absolute bottom-1 whitespace-nowrap text-caption font-semibold text-ink"
            style={pegPct > 50 ? { right: `${100 - pegPct}%`, paddingRight: 6 } : { left: `${pegPct}%`, paddingLeft: 6 }}
          >
            Tripwire started watching ·{" "}
            {armed ? (
              <Num r={armed} label="Tripwire's first check started at" className="font-normal">
                {utcTime(armedAtMs!)}
              </Num>
            ) : (
              <span className="ledger font-normal">{utcTime(armedAtMs!)}</span>
            )}
          </span>
        ) : null}
      </div>
      <div className="relative w-full" style={{ height: g.height }}>
        <svg viewBox={`0 0 ${VB_W} ${g.height}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden="true">
          {pegX !== null ? <rect x={0} y={0} width={pegX} height={g.height} fill="color-mix(in oklab, var(--c-ink) 9%, transparent)" /> : null}
          {g.quietRows.map((q) => (
            <path key={q.key} d={`M0 ${q.y} L${VB_W} ${q.y}`} className="tl-stroke" stroke="var(--c-hair)" strokeWidth={0.6} />
          ))}
          {g.rows.map((r) => (
            <g key={r.key}>
              <path d={r.d} className="tl-stroke" stroke="var(--c-muted)" strokeWidth={1} />
              {r.emptied && r.tailD ? <path d={r.tailD} className="tl-stroke" stroke="var(--c-signal)" strokeWidth={1.25} /> : null}
            </g>
          ))}
          {/* Tap or hover a line: its coin's name, and a link to its alert. Out of the tab order (the feed below is). */}
          {g.rows.map((r) =>
            r.href ? (
              <a key={`hit-${r.key}`} href={r.href} tabIndex={-1}>
                <title>{cleanUntrusted(r.name, 40) || "(no name)"}</title>
                <path d={r.d} className="tl-stroke" stroke="transparent" strokeWidth={ROW} style={{ pointerEvents: "stroke" }} />
              </a>
            ) : null,
          )}
          {pegX !== null ? <line x1={pegX} x2={pegX} y1={0} y2={g.height} className="tl-stroke" stroke="var(--c-ink)" strokeWidth={1.25} /> : null}
        </svg>
        {pegPct !== null ? <span aria-hidden="true" className="absolute -top-1 h-2 w-2 -translate-x-1/2 rounded-pill bg-ink" style={{ left: `${pegPct}%` }} /> : null}

        {/* Direct labels on the largest removals: a dot on the step, the words beside it. */}
        {placed.map(({ l, r }, i) => {
          const xPct = (r.stepX / VB_W) * 100;
          const right = xPct < 55;
          return (
            <div key={l.key}>
              <span aria-hidden="true" className="absolute h-[7px] w-[7px] -translate-x-1/2 -translate-y-1/2 rounded-pill border-[1.5px] border-signal bg-bg" style={{ left: `${xPct}%`, top: r.stepY }} />
              <div
                className="face absolute w-max max-w-[11.5rem] -translate-y-1/2 rounded-sm bg-bg/90 px-1.5 py-0.5 text-caption leading-tight shadow-[0_0_0_1px_var(--c-line)] sm:max-w-[16rem]"
                style={right ? { left: `calc(${xPct}% + 8px)`, top: labelYs[i] } : { right: `calc(${100 - xPct}% + 8px)`, top: labelYs[i] }}
              >
                {l.children}
              </div>
            </div>
          );
        })}

        {quietCaption && g.quietRows.length ? (
          <p className="face absolute right-0 rounded-sm bg-bg/90 px-1.5 text-caption text-muted" style={{ top: g.quietTop - 21 }}>
            {quietCaption}
          </p>
        ) : null}
      </div>
    </div>
  );
}
