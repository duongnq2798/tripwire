"use client";

/**
 * /run/[slot] signature interaction: Verify turns the run's line solid.
 *
 * Runs src/lib/verify-run.ts in this browser: fetch the run file from the data branch, recompute its hash with
 * WebCrypto over agent/act/canonical.ts, compare the Solana memo when one exists (public RPC getTransaction), and
 * walk prev_hash back. Every step shows its own result as it lands (phases never run ahead of the work); the
 * solid line wipes in (transform only, 420 ms) only on a full match. Mismatch: × at the broken stake, the line
 * trips there, one 240 ms tremble (motion-safe only). Reduced motion: 120 ms crossfade, no tremble.
 *
 * Tamper test: hashes a copy with one digit changed, to show a one-byte edit is caught. The stored file is
 * never touched.
 */
import { useCallback, useId, useRef, useState } from "react";
import type { AnchorStatus } from "../../../agent/types";
import { verifyRun, type RunVerifySnapshot, type StepState } from "@/lib/verify-run";
import { CheckMark, CrossMark, DashMark } from "../icons";
import { ChainLine, type ChainNode } from "./chain-line";
import { FullHash } from "./full-hash";

export interface ChainEntry {
  slot: string;
  hash: string;
  /** This entry's own prev_hash is null (it is the first run). */
  first: boolean;
}

const DEPTHS = [8, 24, 96] as const;

const STEP_IDLE: Record<string, string> = {
  fetch: "Fetches the run file from the public data branch.",
  hash: "Recomputes sha256 of its canonical JSON with WebCrypto and compares it with the stored hash.",
  chain: "Finds the run each prev_hash points at, recomputes its hash, and repeats.",
};

const t = (s: string) => s.slice(11) + " UTC";

export function VerifyRun({
  dataBase,
  slot,
  chain,
  anchorStatus,
  memoSig,
  isFirst,
}: {
  dataBase: string;
  slot: string;
  /** Earlier runs as the index lists them, newest first (for the drawing only; the walk checks every link). */
  chain: ChainEntry[];
  anchorStatus: AnchorStatus;
  memoSig: string | null;
  /** This run's prev_hash is null. */
  isFirst: boolean;
}) {
  const uid = useId();
  const [depth, setDepth] = useState<number>(8);
  const [snap, setSnap] = useState<RunVerifySnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const ran = useRef(0);
  const busyRef = useRef(false);

  const start = useCallback(
    async (tamper: boolean) => {
      // aria-disabled, not disabled, while busy: the pressed control keeps keyboard focus; repeat presses are ignored.
      if (busyRef.current) return;
      busyRef.current = true;
      const n = ++ran.current;
      setBusy(true);
      setSnap(null);
      try {
        const final = await verifyRun({
          base: dataBase,
          slot,
          depth,
          tamper,
          onUpdate: (s) => {
            if (n === ran.current) setSnap(s);
          },
        });
        if (n === ran.current) setSnap(final);
      } finally {
        busyRef.current = false;
        if (n === ran.current) setBusy(false);
      }
    },
    [dataBase, slot, depth],
  );

  const phase = snap?.phase ?? "idle";
  const verified = phase === "match";

  // The drawing: earlier runs (oldest first) then this run. States come from the walk once it has run.
  const shown = chain.slice(0, depth);
  const reachesFirst = shown.length > 0 ? shown[shown.length - 1].first : isFirst;
  const linkState = (s: string): ChainNode["state"] => {
    const l = snap?.links.find((x) => x.slot === s && x.state !== "genesis");
    return !l ? "recorded" : l.state === "ok" ? "ok" : l.state === "fail" ? "fail" : "unchecked";
  };
  const hashStep = snap?.steps.find((x) => x.id === "hash");
  const selfState: ChainNode["state"] = hashStep?.state === "ok" ? "ok" : hashStep?.state === "fail" ? "fail" : "recorded";
  const nodes: ChainNode[] = [...shown.map((c) => ({ slot: c.slot, state: linkState(c.slot) })).reverse(), { slot, state: selfState }];
  const line = (stroke: "recorded" | "solid" | "mismatch") => <ChainLine nodes={nodes} genesis={reachesFirst} stroke={stroke} />;

  const steps = snap?.steps ?? [
    { id: "fetch", label: "Fetch the run file from the data branch", state: "waiting" as StepState, detail: STEP_IDLE.fetch },
    { id: "hash", label: "Recompute its hash in your browser", state: "waiting" as StepState, detail: STEP_IDLE.hash },
    {
      id: "memo",
      label: "Compare with the memo on Solana",
      state: "waiting" as StepState,
      detail: memoSig
        ? "Reads the memo transaction from public Solana RPC and compares its text with this run's hash."
        : anchorStatus === "not-configured"
          ? "Not anchored yet: anchoring is not configured (the agent wallet is not funded). This step will say so."
          : "Anchor pending: the memo has not landed yet. This step will say so.",
    },
    { id: "chain", label: `Walk prev_hash back up to ${depth} runs`, state: "waiting" as StepState, detail: STEP_IDLE.chain },
  ];

  const statusId = `${uid}-status`;
  return (
    <div data-verified={verified ? "true" : "false"} data-phase={phase}>
      <div className="tremble relative">
        <div>{phase === "mismatch" ? line("mismatch") : line("recorded")}</div>
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          <div className="wipe-outer h-full">
            <div className="wipe-inner h-full bg-surface">{line("solid")}</div>
          </div>
        </div>
      </div>
      <div className="ledger mt-1 flex justify-between gap-2 text-[0.6875rem] text-muted" aria-hidden="true">
        <span>{shown.length ? (reachesFirst ? `first run, ${t(shown[shown.length - 1].slot)}` : t(shown[shown.length - 1].slot)) : "first run"}</span>
        <span>this run, {t(slot)}</span>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-3">
        <button
          type="button"
          onClick={() => start(false)}
          aria-disabled={busy || undefined}
          aria-describedby={statusId}
          className="press face inline-flex min-h-11 items-center gap-2 rounded-pill bg-ink px-5 text-small font-semibold text-on-ink hover:opacity-90 aria-disabled:cursor-progress aria-disabled:opacity-70"
        >
          <svg width="18" height="10" viewBox="0 0 18 10" aria-hidden="true">
            <path d="M1 5 H17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeDasharray={verified ? undefined : "3 2"} />
            <circle cx="5" cy="5" r="1.6" fill="currentColor" />
            <circle cx="13" cy="5" r="1.6" fill="currentColor" />
          </svg>
          {busy ? "Checking…" : phase === "idle" ? "Double-check it yourself" : "Check again"}
        </button>
        <label className="face inline-flex items-center gap-2 text-small text-muted">
          Walk back
          <select
            value={depth}
            onChange={(e) => {
              if (!busyRef.current) setDepth(Number(e.target.value));
            }}
            aria-disabled={busy || undefined}
            className="ledger min-h-9 rounded-sm border border-line-strong bg-surface px-2 text-small text-ink aria-disabled:cursor-progress aria-disabled:opacity-70"
          >
            {DEPTHS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
          runs
        </label>
      </div>
      <p id={statusId} role="status" aria-live="polite" className="face mt-3 min-h-5 text-small">
        {phase === "idle" ? (
          <span className="text-muted">Nothing here trusts this site: the files come from the public data branch and the hashing runs in your browser.</span>
        ) : (
          <span
            className={
              phase === "match" ? "font-semibold text-verified" : phase === "mismatch" ? "font-semibold text-fault" : phase === "partial" ? "font-semibold text-warning" : phase === "unreachable" ? "font-semibold text-fault" : "text-muted"
            }
          >
            {snap?.note}
          </span>
        )}
      </p>

      <ol className="mt-4 flex flex-col border-t border-line">
        {steps.map((s, i) => (
          <li key={s.id} className="grid grid-cols-[1.5rem_1fr] gap-x-2 border-b border-line py-3">
            <span className="pt-0.5">
              <StepGlyph state={s.state} n={i + 1} />
            </span>
            <span className="min-w-0">
              <span className="face block text-small font-semibold">
                {s.label}
                <span className="sr-only-text"> {STATE_WORD[s.state]}</span>
              </span>
              {s.detail ? <span className={`ledger mt-0.5 block text-caption [overflow-wrap:anywhere] ${s.state === "fail" ? "text-fault" : "text-muted"}`}>{s.detail}</span> : null}
              {s.id === "hash" && snap?.runHash ? (
                <span className="mt-2 block">
                  <span className="face block text-caption font-semibold uppercase tracking-[0.08em] text-muted">Stored</span>
                  <FullHash value={snap.runHash.stored} label="Stored run hash" cols={4} />
                  <span className="face mt-1.5 block text-caption font-semibold uppercase tracking-[0.08em] text-muted">Recomputed here</span>
                  <FullHash value={snap.runHash.recomputed} label="Run hash recomputed in your browser" cols={4} tone={snap.runHash.recomputed === snap.runHash.stored ? "verified" : "fault"} />
                </span>
              ) : null}
              {s.id === "memo" && snap?.memo ? (
                <span className="ledger mt-2 block text-caption [overflow-wrap:anywhere]">
                  <span className="block text-muted">expected: {snap.memo.expected}</span>
                  <span className="block">found: {snap.memo.found ?? "n/a"}</span>
                  <a className="link face text-small font-semibold" href={`https://solscan.io/tx/${encodeURIComponent(snap.memo.sig)}`} target="_blank" rel="noopener noreferrer">
                    Memo transaction on Solscan
                  </a>
                </span>
              ) : null}
              {s.id === "chain" && snap && snap.links.length ? (
                <ol className="mt-2 flex flex-col gap-1">
                  {snap.links.map((l, j) => (
                    <li key={j} className="grid grid-cols-[1rem_1fr] gap-x-1.5 text-caption">
                      <span className={l.state === "ok" || l.state === "genesis" ? "text-verified" : l.state === "fail" ? "text-fault" : "text-muted"}>
                        {l.state === "ok" || l.state === "genesis" ? <CheckMark size={12} /> : l.state === "fail" ? <CrossMark size={12} /> : <DashMark size={12} />}
                      </span>
                      <span className="ledger text-muted [overflow-wrap:anywhere]">{l.detail}</span>
                    </li>
                  ))}
                </ol>
              ) : null}
            </span>
          </li>
        ))}
      </ol>

      {snap?.tamper ? (
        <p className="face mt-3 rounded-sm border border-dashed border-line-strong p-3 text-small text-muted">
          Tamper test: this browser changed <span className="ledger text-ink">{snap.tamper.field}</span> from <span className="ledger text-ink">{snap.tamper.from}</span> to{" "}
          <span className="ledger text-ink">{snap.tamper.to}</span> in its own copy before hashing. The stored file is untouched; press Verify to check the real one.
        </p>
      ) : null}

      <p className="mt-3 text-small">
        <button type="button" onClick={() => start(true)} aria-disabled={busy || undefined} className="face link font-semibold text-muted hover:text-ink aria-disabled:cursor-progress">
          Tamper test: change one digit and verify
        </button>
      </p>
    </div>
  );
}

const STATE_WORD: Record<StepState, string> = {
  waiting: "(not run yet)",
  running: "(running)",
  ok: "(matches)",
  fail: "(does not match)",
  unchecked: "(not checked)",
};

function StepGlyph({ state, n }: { state: StepState; n: number }) {
  if (state === "ok") return <CheckMark className="text-verified" />;
  if (state === "fail") return <CrossMark className="text-fault" />;
  if (state === "unchecked") return <DashMark className="text-muted" />;
  return (
    <span
      aria-hidden="true"
      className={`ledger flex h-[18px] w-[18px] items-center justify-center rounded-pill border text-[0.625rem] ${state === "running" ? "border-ink text-ink" : "border-line-strong text-muted"}`}
    >
      {n}
    </span>
  );
}
