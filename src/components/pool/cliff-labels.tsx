import type { ReactNode } from "react";

/**
 * Direct labels for the cliff (news-graphic style), laid out in normal flow so they never overlap the line:
 *  - <CliffNote>: above the line, anchored at an x position by a short rule that drops onto the line. It opens to
 *    the right of the anchor in the left half of the chart and to the left of it in the right half.
 *  - <CliffFoot>: under the line, one label at the start (the pool's creation) and one at the end.
 * Pure render. Children are the caller's (receipts inside).
 */
export function CliffNote({ atPct, children, tone = "signal" }: { atPct: number; children: ReactNode; tone?: "signal" | "muted" }) {
  const right = atPct > 52;
  const rule = tone === "signal" ? "border-signal" : "border-line-strong";
  return (
    <div
      className="face text-small [text-wrap:pretty]"
      style={right ? { paddingRight: `${Math.max(0, 100 - atPct)}%`, textAlign: "right" } : { paddingLeft: `${Math.max(0, atPct)}%` }}
    >
      <p className={`inline-block max-w-[18rem] pb-2 ${right ? "border-r-2 pr-2" : "border-l-2 pl-2"} ${rule}`}>{children}</p>
    </div>
  );
}

export function CliffFoot({ start, end, note }: { start?: ReactNode; end?: ReactNode; note?: ReactNode }) {
  return (
    <div className="mt-2">
      <div className="face flex items-start justify-between gap-4 text-small">
        <div className="min-w-0 max-w-[48%] border-l border-line-strong pl-2">{start ?? null}</div>
        {end ? <div className="min-w-0 max-w-[48%] border-r border-line-strong pr-2 text-right">{end}</div> : null}
      </div>
      {note ? <p className="ledger mt-2 text-[0.6875rem] text-muted">{note}</p> : null}
    </div>
  );
}
