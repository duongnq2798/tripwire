/**
 * Heartbeat strip: one row per UTC day, one tick per scheduled 15-minute slot since launch.
 * Encoding (shape + colour + words, docs/DESIGN.md 2.4): OK full bar; DEGRADED broken bar; FAILED short bar on
 * the floor; missed hollow dashed bar; due baseline stub; late = top third muted; anchored = filled cap,
 * anchor pending/failed = hollow cap, not configured = no cap.
 */
import type { Heartbeat, HeartbeatSlot } from "@/lib/heartbeat";
import { LATE_AFTER_MIN, MISSED_AFTER_MIN } from "@/lib/heartbeat";
import type { ReactNode } from "react";
import { utcDay } from "@/lib/time";
import { plainReason } from "@/lib/run-reasons";

const W = 96;
const H = 30;
const TOP = 5;

function slotTitle(s: HeartbeatSlot): string {
  const t = s.slot.slice(11) + " UTC";
  switch (s.state) {
    case "before-launch":
      return `${t}: before launch`;
    case "before-schedule":
      return `${t}: before the automatic schedule was switched on (the agent was started by hand then)`;
    case "future":
      return `${t}: not yet`;
    case "due":
      return `${t}: due (no run file yet)`;
    case "missed":
      return `${t}: missed (no run file)`;
    default: {
      const st = s.state === "ok" ? "OK" : s.state === "degraded" ? "Degraded" : "Failed";
      const reasons = s.run?.statusReasons?.length ? `: ${s.run.statusReasons.map(plainReason).join("; ")}` : "";
      const late = s.late ? `, late by ${s.startDelayMin} min` : "";
      const rerun = s.attempt > 1 ? `, re-run (attempt ${s.attempt})` : "";
      const anchor =
        s.anchor === "anchored" ? `, anchored (memo ${s.memoSig?.slice(0, 8)}…)` : s.anchor === "not-configured" ? ", anchoring not configured" : `, anchor ${s.anchor}`;
      return `${t}: ${st}${reasons}${late}${rerun}${anchor}`;
    }
  }
}

function Tick({ s, i }: { s: HeartbeatSlot; i: number }) {
  const x = i + 0.18;
  const w = 0.64;
  const floor = H - 1;
  const title = <title>{slotTitle(s)}</title>;
  switch (s.state) {
    case "before-launch":
    case "future":
      return null;
    case "before-schedule":
      // Neutral: nothing was due yet. A faint floor mark, so the stretch reads as "not switched on", not as missed.
      return (
        <g>
          {title}
          <rect x={x} y={floor - 1.5} width={w} height={1.5} fill="var(--c-line-strong)" />
        </g>
      );
    case "due":
      return (
        <g>
          {title}
          <rect x={x} y={floor - 3} width={w} height={3} fill="var(--c-muted)" />
        </g>
      );
    case "missed":
      return (
        <g>
          {title}
          <rect x={x + 0.04} y={TOP + 0.5} width={w - 0.08} height={floor - TOP - 0.5} fill="none" stroke="var(--c-fault)" strokeWidth={1} strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />
        </g>
      );
    default: {
      const colour = s.state === "ok" ? "var(--c-ink)" : s.state === "degraded" ? "var(--c-warning)" : "var(--c-fault)";
      const cap =
        s.anchor === "anchored" ? (
          <rect x={x} y={0} width={w} height={3} fill="var(--c-verified)" />
        ) : s.anchor === "pending" || s.anchor === "failed" ? (
          <rect x={x + 0.05} y={0.5} width={w - 0.1} height={2.5} fill="none" stroke="var(--c-muted)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        ) : null;
      return (
        <g>
          {title}
          {cap}
          {s.state === "ok" ? <rect x={x} y={TOP} width={w} height={floor - TOP} fill={colour} /> : null}
          {s.state === "degraded" ? (
            <>
              <rect x={x} y={TOP} width={w} height={(floor - TOP) * 0.42} fill={colour} />
              <rect x={x} y={TOP + (floor - TOP) * 0.58} width={w} height={(floor - TOP) * 0.42} fill={colour} />
            </>
          ) : null}
          {s.state === "failed" ? <rect x={x} y={floor - 7} width={w} height={7} fill={colour} /> : null}
          {s.late && s.state === "ok" ? <rect x={x} y={TOP} width={w} height={(floor - TOP) / 3} fill="var(--c-muted)" /> : null}
          {s.attempt > 1 ? <rect x={x} y={floor + 0.4} width={w} height={0.6} fill="var(--c-muted)" /> : null}
        </g>
      );
    }
  }
}

export function HeartbeatStrip({ hb, className = "" }: { hb: Heartbeat; className?: string }) {
  if (!hb.days.length) {
    return (
      <div className={`rounded-md border border-dashed border-line-strong p-4 ${className}`}>
        <p className="face font-semibold">No runs recorded yet</p>
        <p className="text-small text-muted">The strip fills in once the agent commits its first run file to the data branch.</p>
      </div>
    );
  }
  return (
    <div className={className}>
      <ol className="flex flex-col gap-2" aria-label="Heartbeat: one tick per scheduled 15-minute slot">
        {[...hb.days].reverse().map((day) => (
          <li key={day.day} className="grid grid-cols-[3.25rem_1fr] items-end gap-3">
            <span className="ledger pb-3 text-caption text-muted">{utcDay(day.day + "T00:00:00Z")}</span>
            <span className="block">
              <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block h-[30px] w-full" role="img" aria-label={`${utcDay(day.day + "T00:00:00Z")}: ${summary(day.slots)}`}>
                <line x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} stroke="var(--c-line)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
                {[24, 48, 72].map((q) => (
                  <line key={q} x1={q} x2={q} y1={TOP} y2={H} stroke="var(--c-line)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
                ))}
                {day.slots.map((s, i) => (
                  <Tick key={s.slot} s={s} i={i} />
                ))}
              </svg>
              <span className="ledger mt-1 grid grid-cols-4 text-[0.6875rem] text-muted" aria-hidden="true">
                <span>00</span>
                <span>06</span>
                <span>12</span>
                <span>18 UTC</span>
              </span>
            </span>
          </li>
        ))}
      </ol>
      <ul className="face mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-caption text-muted" aria-label="Legend">
        <Legend swatch={<rect x="3" y="1" width="4" height="12" fill="var(--c-ink)" />}>OK</Legend>
        <Legend swatch={<><rect x="3" y="1" width="4" height="5" fill="var(--c-warning)" /><rect x="3" y="8" width="4" height="5" fill="var(--c-warning)" /></>}>Degraded (finished, some work left for the next check)</Legend>
        <Legend swatch={<rect x="3" y="9" width="4" height="4" fill="var(--c-fault)" />}>Failed</Legend>
        <Legend swatch={<rect x="3.5" y="1.5" width="3" height="11" fill="none" stroke="var(--c-fault)" strokeDasharray="2 2" />}>Missed (no run {MISSED_AFTER_MIN} min after its slot)</Legend>
        {hb.byHand.length ? <Legend swatch={<rect x="3" y="11.5" width="4" height="1.5" fill="var(--c-line-strong)" />}>Before the automatic schedule was switched on</Legend> : null}
        <Legend swatch={<><rect x="3" y="1" width="4" height="12" fill="var(--c-ink)" /><rect x="3" y="1" width="4" height="4" fill="var(--c-muted)" /></>}>Late (started &gt; {LATE_AFTER_MIN} min after its slot)</Legend>
        <Legend swatch={<><rect x="3" y="0" width="4" height="2" fill="var(--c-verified)" /><rect x="3" y="4" width="4" height="9" fill="var(--c-ink)" /></>}>Anchored on Solana</Legend>
      </ul>
    </div>
  );
}

function Legend({ swatch, children }: { swatch: ReactNode; children: ReactNode }) {
  return (
    <li className="inline-flex items-center gap-1.5">
      <svg width="10" height="14" viewBox="0 0 10 14" aria-hidden="true">
        {swatch}
      </svg>
      {children}
    </li>
  );
}

function summary(slots: HeartbeatSlot[]): string {
  const c = { ok: 0, degraded: 0, failed: 0, missed: 0, due: 0 };
  for (const s of slots) if (s.state in c) c[s.state as keyof typeof c]++;
  return `${c.ok} OK, ${c.degraded} degraded, ${c.failed} failed, ${c.missed} missed${c.due ? `, ${c.due} due` : ""}`;
}
