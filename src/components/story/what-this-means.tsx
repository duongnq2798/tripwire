import type { ReactNode } from "react";
import { GlossaryTerm } from "@/components/glossary-term";
import { Num } from "@/components/receipt";
import { ALMOST_NOTHING_LEFT_PCT, shortAmount, type AlertFacts } from "@/lib/facts";

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);


/**
 * The neutral sentence that always follows the facts (never before them): what Tripwire does not claim.
 * Use it after any statement of a removal.
 */
export function NotProof({ className = "" }: { className?: string }) {
  return (
    <p className={`human text-body text-muted ${className}`}>
      Taking money out is not proof of wrongdoing. Sometimes it is routine, like moving to another exchange. We show what happened, not why.
    </p>
  );
}

/**
 * "What this means if you hold this coin": facts only, no advice. It says what selling into this pot can return
 * now (from the reading of the pot), that other pools are not covered, and that Tripwire gives no financial
 * advice; then the not-proof sentence. Without a reading of the pot now it says only what is known.
 */
export function WhatThisMeans({ facts, title = "What this means if you hold this coin", className = "", children }: { facts: AlertFacts; title?: string; className?: string; children?: ReactNode }) {
  const left = n(facts.leftShare?.value);
  const now = n(facts.moneyLeft?.value);
  const q = facts.quoteSymbol;
  let first: ReactNode;
  if (left !== null && now !== null && left < ALMOST_NOTHING_LEFT_PCT) {
    first = (
      <>
        At the latest reading this <GlossaryTerm id="pool">pot</GlossaryTerm> holds almost no {q}{" "}
        <span className="whitespace-nowrap">
          (
          <Num r={facts.moneyLeft} label={`${q} in the pot at the latest reading`}>
            {shortAmount(now, q)}
          </Num>
          ,
        </span>{" "}
        <Num r={facts.leftShare} label="Share of the pot still there" /> of what it held before), so selling the coin here returns close to nothing.
      </>
    );
  } else if (left !== null && now !== null) {
    first = (
      <>
        At the latest reading this <GlossaryTerm id="pool">pot</GlossaryTerm> holds{" "}
        <Num r={facts.leftShare} label="Share of the pot still there" /> of the {q} it held before the removal{" "}
        <span className="whitespace-nowrap">
          (
          <Num r={facts.moneyLeft} label={`${q} in the pot at the latest reading`}>
            {shortAmount(now, q)}
          </Num>
          ),
        </span>{" "}
        so selling the coin here returns less than it did before.
      </>
    );
  } else {
    first = (
      <>
        Money was taken out of this <GlossaryTerm id="pool">pot</GlossaryTerm>. Tripwire has no later reading of what is left in it.
      </>
    );
  }
  return (
    <aside aria-label={title} className={`rounded-md border border-line-strong bg-surface-2 p-4 sm:p-5 ${className}`}>
      <h3 className="face text-small font-semibold uppercase tracking-[0.08em] text-muted">{title}</h3>
      <p className="face mt-2 max-w-measure text-body">{first}</p>
      {facts.anythingPutBack?.value === false ? (
        <p className="face mt-2 max-w-measure text-body">
          <Num r={facts.anythingPutBack} label="Anything put back" className="face">
            Nothing
          </Num>{" "}
          was put back, at the latest reading.
        </p>
      ) : null}
      {children}
      <p className="face mt-2 max-w-measure text-body">
        Who is affected: people still holding the coin, because this pot is where they sell it. What Tripwire cannot know: how much of the pot&rsquo;s {q} was the
        creator&rsquo;s own money and how much came in from buyers. The amount put in when the pot was created is not in Tripwire&rsquo;s records.
      </p>
      <p className="face mt-2 max-w-measure text-body">
        Other pools for this coin, if any, are not covered here. Tripwire does not give financial advice.
      </p>
      <NotProof className="mt-3 max-w-measure" />
    </aside>
  );
}
