"use client";

/**
 * The signature interaction: Verify turns the line solid.
 *
 * `recorded` is the line as the agent recorded it (dashed); `solid` is the same line drawn solid. Pressing Verify
 * re-hashes the alert file, every stored evidence body and the run record in this browser (src/lib/verify.ts).
 * The solid line wipes in (left → right, transform only) only when every check matches. Phases follow the work
 * and are announced once each in a polite live region. Reduced motion: a 120 ms crossfade instead of the wipe.
 */
import { useCallback, useRef, useState, type ReactNode } from "react";
import { verifyAlert, type VerifyPhase, type VerifyResult } from "@/lib/verify";
import { CheckMark, CrossMark, DashMark } from "./icons";

const PHASE_TEXT: Record<VerifyPhase, string> = {
  idle: "",
  fetching: "Fetching the stored files",
  hashing: "Hashing in your browser",
  comparing: "Comparing with the run record",
  match: "Matches",
  partial: "Matches what could be checked",
  mismatch: "Does not match",
  unreachable: "Could not reach the data branch",
};

export function VerifyTripline({
  dataBase,
  alertId,
  recorded,
  solid,
  mismatchLine,
  axis,
  className = "",
}: {
  /** Base URL of the data branch files (raw GitHub URL, or this site's /data). */
  dataBase: string;
  alertId: string;
  recorded: ReactNode;
  solid: ReactNode;
  /** The line drawn in the mismatch style (dashed, × cap). */
  mismatchLine?: ReactNode;
  /** Optional axis labels drawn directly under the line. */
  axis?: ReactNode;
  className?: string;
}) {
  const [phase, setPhase] = useState<VerifyPhase>("idle");
  const [note, setNote] = useState("");
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = phase === "fetching" || phase === "hashing" || phase === "comparing";
  const ran = useRef(0);

  const run = useCallback(async () => {
    const n = ++ran.current;
    setResult(null);
    setError(null);
    try {
      const r = await verifyAlert(dataBase, alertId, (p, msg) => {
        if (n !== ran.current) return;
        setPhase(p);
        setNote(msg ?? PHASE_TEXT[p]);
      });
      if (n !== ran.current) return;
      setResult(r);
      setPhase(r.outcome);
      setNote(
        r.outcome === "match"
          ? `Matches: alert hash, ${r.bodies.matched} of ${r.bodies.total} stored bodies and the run record`
          : r.outcome === "partial"
            ? `Matches what could be checked: ${r.bodies.matched} bodies matched, ${r.bodies.uncheckable} stored without raw text`
            : `Does not match: ${r.checks.filter((c) => c.ok === false).map((c) => c.label).join(", ")}`,
      );
    } catch (e) {
      if (n !== ran.current) return;
      setPhase("unreachable");
      setError(e instanceof Error ? e.message : String(e));
      setNote("Could not reach the data branch. Nothing was concluded.");
    }
  }, [dataBase, alertId]);

  const verified = phase === "match";
  return (
    <div className={className} data-verified={verified ? "true" : "false"} data-phase={phase}>
      <div className="tremble relative">
        <div>{phase === "mismatch" && mismatchLine ? mismatchLine : recorded}</div>
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          <div className="wipe-outer h-full">
            <div className="wipe-inner h-full bg-surface">{solid}</div>
          </div>
        </div>
      </div>
      {axis}

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <button
          type="button"
          onClick={run}
          disabled={busy}
          aria-describedby={`vt-status-${alertId.slice(0, 8)}`}
          className="press face inline-flex min-h-11 items-center gap-2 rounded-pill bg-ink px-5 text-small font-semibold text-on-ink hover:opacity-90 disabled:cursor-progress disabled:opacity-70"
        >
          <svg width="18" height="10" viewBox="0 0 18 10" aria-hidden="true">
            <path d="M1 3 H8 L10 8 H17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" strokeDasharray={verified ? undefined : "3 2"} />
          </svg>
          {busy ? "Verifying…" : phase === "idle" ? "Verify in your browser" : "Verify again"}
        </button>
        <p id={`vt-status-${alertId.slice(0, 8)}`} role="status" aria-live="polite" className="face min-h-5 text-small">
          {phase === "idle" ? (
            <span className="text-muted">Re-hashes the stored evidence here, without trusting this site.</span>
          ) : (
            <span className={phase === "match" ? "text-verified font-semibold" : phase === "mismatch" ? "text-fault font-semibold" : phase === "partial" ? "text-warning font-semibold" : "text-muted"}>
              {note}
            </span>
          )}
        </p>
      </div>

      {result ? (
        <details className="mt-3 text-small">
          <summary className="face cursor-pointer font-semibold text-muted hover:text-ink">What was checked ({result.checks.length})</summary>
          <ul className="mt-2 flex flex-col gap-1.5">
            {result.checks.map((c) => (
              <li key={c.id} className="grid grid-cols-[1.25rem_1fr] gap-2">
                <span className={`pt-0.5 ${c.ok === true ? "text-verified" : c.ok === false ? "text-fault" : "text-muted"}`}>
                  {c.ok === true ? <CheckMark /> : c.ok === false ? <CrossMark /> : <DashMark />}
                </span>
                <span>
                  <span className="face font-semibold">{c.label}</span>
                  <span className="sr-only-text">{c.ok === true ? " matches" : c.ok === false ? " does not match" : " not checked"}</span>{" "}
                  <span className="ledger block text-caption text-muted [overflow-wrap:anywhere]">{c.detail}</span>
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {error ? <p className="ledger mt-2 text-caption text-muted [overflow-wrap:anywhere]">{error}</p> : null}
    </div>
  );
}
