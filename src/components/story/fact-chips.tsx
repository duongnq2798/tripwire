import { Num } from "@/components/receipt";
import { factChips, type AlertFacts, type ChipKind } from "@/lib/facts";

/** A glyph per chip kind, in the instrument's stroke language (1.5 px, 12 px box). Decorative: the words carry it. */
function ChipGlyph({ kind, up }: { kind: ChipKind; up: boolean }) {
  const common = { width: 12, height: 12, viewBox: "0 0 12 12", "aria-hidden": true, className: "shrink-0" } as const;
  switch (kind) {
    case "creator-removed":
    case "other-remover":
      // A wallet: a small card with a clasp.
      return (
        <svg {...common}>
          <rect x="1.5" y="3" width="9" height="6.5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <path d="M7.5 6.25h3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      );
    case "pot-age":
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <path d="M6 3.4V6l1.8 1.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "price":
      // The tripline stepping down, or up when the price rose: the glyph never contradicts the words.
      return (
        <svg {...common}>
          <path d={up ? "M1 9h4.2L6.8 3.5H11" : "M1 3.5h4.2L6.8 9H11"} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "raised":
      // Two steps up: the level went up a notch for this reason.
      return (
        <svg {...common}>
          <path d="M1.5 10h3V6.5h3V3h3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "pot-empty":
      // An empty pot: an open box with a hairline at the bottom.
      return (
        <svg {...common}>
          <path d="M1.5 3v6.5h9V3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M3.5 8h5" stroke="currentColor" strokeWidth="1" strokeLinecap="round" opacity="0.6" />
        </svg>
      );
  }
}

/**
 * Up to three facts that tell one alert apart from the next: "Creator took it out", "Pot was 35 min old",
 * "Almost nothing left" (or, when money is still in the pot, "Price fell 42%"). Each chip is the trigger of its receipt. Missing facts are left out; no chips, no list.
 */
export function FactChips({ facts, className = "" }: { facts: AlertFacts; className?: string }) {
  const chips = factChips(facts);
  if (!chips.length) return null;
  return (
    <ul className={`flex flex-wrap gap-1.5 ${className}`} aria-label="Key facts">
      {chips.map((c) => (
        <li key={c.kind} className="face inline-flex items-center gap-1.5 rounded-pill border border-line-strong bg-surface px-2.5 py-1 text-small font-medium leading-none text-ink">
          <ChipGlyph kind={c.kind} up={typeof c.r.value === "number" && c.r.value > 0} />
          {c.kind === "raised" ? <span className="sr-only-text">Why the level was raised: </span> : null}
          <Num r={c.r} voice="ledger" className="face" label={c.text}>
            {c.text}
          </Num>
        </li>
      ))}
    </ul>
  );
}
