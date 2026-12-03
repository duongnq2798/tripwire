import { GlossaryTerm } from "@/components/glossary-term";
import { Num } from "@/components/receipt";
import { plainDuration, shortAmount, shortUsd, type AlertFacts } from "@/lib/facts";
import { utcTime } from "@/lib/time";

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);


/**
 * "Money left to sell into": one fixed ruler (the pot's SOL side just before the removal) and what is left on it
 * at the latest reading, labelled with that reading's own time (not "now"). The before bar is full; the now bar is drawn to scale, and the part that left is a dashed outline, so
 * ">99.9%" becomes something you can see. Static on purpose: nothing animates on page load (DESIGN.md §6).
 * Needs the pot before and the pot now; otherwise it renders nothing.
 */
export function MoneyLeftBar({ facts, className = "" }: { facts: AlertFacts; className?: string }) {
  const { potBefore, potBeforeUsd, moneyLeft, moneyLeftUsd, leftShare, moneyLeftFrom, moneyLeftAt, removedAt, quoteSymbol } = facts;
  const before = n(potBefore?.value);
  const now = n(moneyLeft?.value);
  const pct = n(leftShare?.value);
  if (before === null || now === null || pct === null || !moneyLeftFrom) return null;
  const width = Math.max(0, Math.min(100, pct));
  const usdBefore = n(potBeforeUsd?.value);
  const usdNow = n(moneyLeftUsd?.value);
  // The reading's own time (from its receipt), never "now": the page clock is a different time.
  const readAt = typeof moneyLeftAt?.value === "string" ? moneyLeftAt.value : null;
  const removed = typeof removedAt?.value === "string" ? removedAt.value : null;
  const after = readAt && removed ? (Date.parse(readAt) - Date.parse(removed)) / 1000 : null;
  const when = moneyLeftFrom === "alert" ? "when the alert was written" : after !== null && after >= 0 ? `${plainDuration(after)} after the removal` : "a later reading";
  return (
    <figure className={`rounded-md border border-line bg-surface p-4 sm:p-5 ${className}`}>
      <figcaption className="face text-small font-semibold">
        Money left to <GlossaryTerm id="liquidity">sell into</GlossaryTerm>
      </figcaption>

      <div className="mt-3">
        <p className="face flex flex-wrap items-baseline justify-between gap-x-3 text-small">
          <span className="text-muted">Just before the removal</span>
          <span>
            <Num r={potBefore} label={`${quoteSymbol} in the pot before the removal`}>
              {shortAmount(before, quoteSymbol)}
            </Num>
            {usdBefore !== null ? (
              <>
                {" "}
                <span className="text-muted">≈</span>{" "}
                <Num r={potBeforeUsd} label="The same, in dollars">
                  {shortUsd(usdBefore)}
                </Num>
              </>
            ) : null}
          </span>
        </p>
        <div className="mt-1.5 h-3 rounded-sm bg-ink" aria-hidden="true" />
      </div>

      <div className="mt-4">
        <p className="face flex flex-wrap items-baseline justify-between gap-x-3 text-small">
          <span className="text-muted">
            Latest reading
            {readAt ? (
              <>
                ,{" "}
                <Num r={moneyLeftAt} label="When the latest reading of the pot was taken" className="text-muted">
                  {utcTime(readAt)}
                </Num>
              </>
            ) : null}{" "}
            ({when})
          </span>
          <span>
            <Num r={moneyLeft} label={`${quoteSymbol} in the pot at the latest reading`}>
              {shortAmount(now, quoteSymbol)}
            </Num>
            {usdNow !== null ? (
              <>
                {" "}
                <span className="text-muted">≈</span>{" "}
                <Num r={moneyLeftUsd} label="The same, in dollars">
                  {shortUsd(usdNow)}
                </Num>
              </>
            ) : null}
          </span>
        </p>
        <div className="relative mt-1.5 h-3 rounded-sm border border-dashed border-line-strong" aria-hidden="true">
          {now > 0 ? <div className="absolute inset-y-[-1px] left-[-1px] rounded-sm bg-ink" style={{ width: `max(2px, ${width}%)` }} /> : null}
        </div>
      </div>

      <p className="face mt-3 text-caption text-muted">
        <Num r={leftShare} label="Share of the pot still there" /> of the pot&rsquo;s{" "}
        <GlossaryTerm id="sol-side">{quoteSymbol} side</GlossaryTerm> is still there at the latest reading. The dashed outline is the pot&rsquo;s size before the removal.
        {facts.anythingPutBack?.value === false ? " Small changes from trades in the meantime are not counted as money put back." : null}
      </p>
    </figure>
  );
}
