"use client";

import { useEffect, useId, useRef, useState } from "react";
import "./pot-drawing.css";

type Stage = "before" | "after";

const CAPTION: Record<Stage, string> = {
  before: "The pot holds the coin on one side and SOL on the other. Whoever sells the coin is paid from the SOL side.",
  after: "The SOL side was taken out. People still hold the coin, but almost nothing is left in the pot to pay them.",
};

/** The first time the drawing is mostly in view, it plays "before → after" once (unless the reader already chose). */
const AUTOPLAY_DELAY_MS = 1400;

/**
 * The cash drawer of a currency-exchange counter: Tripwire's one analogy for a trading pool. Two states, chosen
 * with a two-button switch; the change is a state-driven transition (transform and opacity only, interruptible),
 * and under reduced motion a short crossfade. The words under it carry the same information as the picture.
 */
export function PotDrawing() {
  const [stage, setStage] = useState<Stage>("before");
  const touched = useRef(false);
  const root = useRef<HTMLElement>(null);
  const id = useId();

  useEffect(() => {
    const el = root.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        timer = setTimeout(() => {
          if (!touched.current) setStage("after");
        }, AUTOPLAY_DELAY_MS);
      },
      { threshold: 0.6 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, []);

  const choose = (next: Stage) => {
    touched.current = true;
    setStage(next);
  };

  return (
    <figure ref={root} data-state={stage} className="pd-figure rounded-md border border-line-strong bg-surface p-4 sm:p-6" aria-labelledby={`${id}-cap`}>
      <div role="group" aria-label="Show the pot" className="face flex w-full rounded-pill border border-line-strong p-1 text-small font-semibold sm:w-fit">
        {(["before", "after"] as const).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={stage === k}
            onClick={() => choose(k)}
            className={`press min-h-10 flex-1 rounded-pill px-4 transition-colors duration-[160ms] sm:flex-none ${stage === k ? "bg-ink text-on-ink" : "text-muted hover:text-ink"}`}
          >
            {k === "before" ? "Before" : "Money taken out"}
          </button>
        ))}
      </div>

      <svg viewBox="22 0 476 290" className="mt-4 block h-auto w-full" role="img" aria-labelledby={`${id}-cap`}>
        {/* The counter: a sign, a window, the counter top. */}
        <rect x="170" y="6" width="180" height="30" rx="4" fill="var(--c-surface)" stroke="var(--c-ink)" strokeWidth="1.5" />
        <text x="260" y="27" textAnchor="middle" className="face" fontSize="15" fontWeight="700" letterSpacing="2.4" fill="var(--c-ink)">
          EXCHANGE
        </text>
        <rect x="60" y="44" width="400" height="80" rx="6" fill="var(--c-surface-2)" stroke="var(--c-line-strong)" strokeWidth="1.5" />
        <path d="M200 44v80M320 44v80" stroke="var(--c-line)" strokeWidth="1.5" />
        <rect x="30" y="124" width="460" height="12" rx="2" fill="var(--c-ink)" />
        <rect x="46" y="136" width="428" height="146" fill="none" stroke="var(--c-line-strong)" strokeWidth="1.5" />

        {/* "Taken out": arrow and label, behind the cash so the cash lifts over it. */}
        <g className="pd-out-g">
          <path d="M338 116V58" stroke="var(--c-signal)" strokeWidth="2.5" strokeLinecap="round" />
          <path d="M328 70l10-12 10 12" fill="none" stroke="var(--c-signal)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
          <text x="352" y="80" className="face" fontSize="18" fontWeight="700" fill="var(--c-signal)">
            SOL taken out
          </text>
        </g>

        {/* The drawer, pulled out: an open tray with two compartments, and its front panel. */}
        <path d="M120 148H400L424 214H96Z" fill="var(--c-surface)" stroke="var(--c-ink)" strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M260 148V214" stroke="var(--c-ink)" strokeWidth="1.5" />

        {/* Left: the coin (tokens, outlined: they stay). */}
        {[0, 1, 2, 3].map((i) => {
          const y = 196 - i * 9;
          return (
            <g key={i}>
              <rect x="146" y={y} width="68" height="9" rx="1" fill="var(--c-surface)" stroke="var(--c-ink)" strokeWidth="1.5" />
              <ellipse cx="180" cy={y} rx="34" ry="6.5" fill="var(--c-surface)" stroke="var(--c-ink)" strokeWidth="1.5" />
            </g>
          );
        })}
        <ellipse cx="180" cy="169" rx="18" ry="3.4" fill="none" stroke="var(--c-line-strong)" strokeWidth="1.2" />

        {/* Right: the SOL (cash, solid). Its empty place, dashed, appears once it has gone. */}
        <rect className="pd-ghost" x="290" y="158" width="96" height="50" rx="3" fill="none" stroke="var(--c-line-strong)" strokeWidth="1.5" strokeDasharray="5 4" />
        <g className="pd-cash">
          {[0, 1, 2, 3, 4].map((i) => {
            const y = 197 - i * 9;
            const dx = i % 2 ? 3 : -1;
            return (
              <g key={i}>
                <rect x={294 + dx} y={y} width="88" height="10" rx="2" fill="var(--c-ink)" />
                <rect x={332 + dx} y={y} width="12" height="10" fill="var(--c-on-ink)" opacity="0.35" />
              </g>
            );
          })}
        </g>

        <rect x="96" y="214" width="328" height="52" rx="3" fill="var(--c-surface-2)" stroke="var(--c-ink)" strokeWidth="1.5" />
        <rect x="230" y="236" width="60" height="8" rx="4" fill="var(--c-ink)" />
        <text x="163" y="246" textAnchor="middle" className="face" fontSize="16" fontWeight="700" letterSpacing="1.6" fill="var(--c-ink)">
          COIN
        </text>
        <text x="357" y="246" textAnchor="middle" className="face" fontSize="16" fontWeight="700" letterSpacing="1.6" fill="var(--c-ink)">
          SOL
        </text>
      </svg>

      <div className="mt-4" aria-hidden="true">
        <p className="face flex items-baseline justify-between gap-3 text-caption font-semibold uppercase tracking-[0.08em] text-muted">
          <span>SOL left to pay people who sell the coin</span>
          <span className="shrink-0 whitespace-nowrap normal-case tracking-normal">{stage === "before" ? "all of it" : "almost none"}</span>
        </p>
        <div className="mt-1.5 h-2.5 w-full overflow-hidden rounded-pill bg-surface-2">
          <div className="pd-left h-full w-full rounded-pill bg-ink" />
        </div>
      </div>

      <figcaption id={`${id}-cap`} aria-live="polite" className="human mt-4 min-h-[3.2em] text-body text-ink">
        {CAPTION[stage]}
      </figcaption>
    </figure>
  );
}
