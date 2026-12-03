/**
 * The run chain as one tripline: each run is a stake, oldest on the left, this run on the right; the line runs
 * through them. Drawn from the walk's real results (no hooks, pure), in the same language as <Tripline>:
 *  - recorded (not verified here yet): dashed line, hollow stakes
 *  - a link recomputed in your browser: filled stake
 *  - a link that does not recompute: × at that stake, and the line trips (kinks down) between it and the newer run
 *  - could not be checked: dashed muted ring
 *  - the first run (prev_hash null): a ground post at the far left
 * The "solid" stroke is the same drawing with a solid line, wiped in by the parent only on a full match.
 */
import { VB_W } from "../tripline-geometry";

export type ChainNodeState = "recorded" | "ok" | "fail" | "unchecked";

export interface ChainNode {
  slot: string;
  state: ChainNodeState;
}

export function ChainLine({
  nodes,
  genesis = false,
  stroke = "recorded",
  height = 64,
}: {
  /** Oldest first; the last node is the run being verified. */
  nodes: ChainNode[];
  /** The oldest node is the first run of the chain (draw the ground post). */
  genesis?: boolean;
  stroke?: "recorded" | "solid" | "mismatch";
  height?: number;
}) {
  const n = nodes.length;
  const padL = genesis ? 4 : 2;
  const padR = 2;
  const xPct = (i: number) => (n <= 1 ? 100 - padR : padL + ((100 - padL - padR) * i) / (n - 1));
  const mid = height * 0.42;
  const failAt = nodes.findIndex((x) => x.state === "fail");
  // Path in viewBox units: straight through every stake; a V notch after a broken link.
  const X = (i: number) => (xPct(i) / 100) * VB_W;
  let d = `M ${n > 1 ? X(0) : X(0) - VB_W * 0.2} ${mid}`;
  for (let i = 1; i < n; i++) {
    if (i === failAt + 1 && failAt >= 0) {
      const a = X(i - 1);
      const b = X(i);
      d += ` L ${a + (b - a) * 0.35} ${mid} L ${a + (b - a) * 0.5} ${height - 6} L ${a + (b - a) * 0.65} ${mid}`;
    }
    d += ` L ${X(i)} ${mid}`;
  }
  const dense = n > 24;
  const colour = stroke === "mismatch" ? "var(--c-fault)" : "var(--c-ink)";
  return (
    <div className="relative w-full" style={{ height }}>
      <svg viewBox={`0 0 ${VB_W} ${height}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
        {genesis ? <line x1={X(0) - VB_W * 0.02} x2={X(0) - VB_W * 0.02} y1={mid - 10} y2={height - 2} className="tl-stroke" stroke="var(--c-ink)" strokeWidth={2} /> : null}
        <path d={d} className="tl-stroke" stroke={colour} strokeWidth={stroke === "solid" ? 2.5 : 2} strokeDasharray={stroke === "solid" ? undefined : "7 5"} />
        {nodes.map((node, i) =>
          dense && i < n - 1 ? (
            <line key={node.slot + i} x1={X(i)} x2={X(i)} y1={mid} y2={mid + 9} className="tl-stroke" stroke={node.state === "fail" ? "var(--c-fault)" : node.state === "ok" ? "var(--c-ink)" : "var(--c-line-strong)"} strokeWidth={1} />
          ) : (
            <line key={node.slot + i} x1={X(i)} x2={X(i)} y1={mid} y2={height - 10} className="tl-stroke" stroke="var(--c-line-strong)" strokeWidth={1} />
          ),
        )}
      </svg>
      {nodes.map((node, i) =>
        dense && i < n - 1 ? null : (
          <span
            key={node.slot + i}
            aria-hidden="true"
            className="pointer-events-none absolute flex h-3 w-3 -translate-x-1/2 -translate-y-1/2 items-center justify-center"
            style={{ left: `${xPct(i)}%`, top: `${(mid / height) * 100}%` }}
          >
            <Stake state={node.state} solid={stroke === "solid"} last={i === n - 1} />
          </span>
        ),
      )}
    </div>
  );
}

function Stake({ state, solid, last }: { state: ChainNodeState; solid: boolean; last: boolean }) {
  if (state === "fail") {
    return (
      <svg width="12" height="12" viewBox="0 0 12 12" className="text-fault">
        <path d="M2.5 2.5 L9.5 9.5 M9.5 2.5 L2.5 9.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  const size = last ? "h-3 w-3" : "h-2.5 w-2.5";
  if (state === "ok" || solid) return <span className={`block ${size} rounded-pill border-[1.5px] border-ink bg-ink`} />;
  if (state === "unchecked") return <span className={`block ${size} rounded-pill border-[1.5px] border-dashed border-muted bg-surface`} />;
  return <span className={`block ${size} rounded-pill border-[1.5px] border-ink bg-surface`} />;
}
