import { GlossaryTerm } from "@/components/glossary-term";
import { Num } from "@/components/receipt";
import { shortAmount, shortUsd, unitUsd, type AlertFacts } from "@/lib/facts";

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * The headline amount, dollars first: "$16,982 taken out, basically all of it." Below "most" the share is shown
 * as a number ("$25,547 taken out, 26.6% of it."), never as a vague word next to a pot that is mostly still there.
 * Second line, small: "253.32 SOL (Solana's currency, $67 each) · >99.9% of the pot's SOL side".
 * Every value opens its receipt; the SOL amount is cut to 2 decimals here (the receipt keeps every digit).
 * With no dollar value the SOL amount leads; with neither it renders nothing.
 */
export function BigNumber({ facts, as: Tag = "p", className = "" }: { facts: AlertFacts; as?: "p" | "h1" | "h2" | "h3"; className?: string }) {
  const { dollarsOut, amountOut, share, shareWords, solPrice, quoteSymbol } = facts;
  const usd = n(dollarsOut?.value);
  const amount = n(amountOut?.value);
  if (usd === null && amount === null) return null;
  const words = typeof shareWords?.value === "string" ? shareWords.value : null;
  const price = n(solPrice?.value);
  const pct = n(share?.value);
  return (
    <div className={className}>
      <Tag className="readout text-display font-bold leading-[0.98] text-ink [text-wrap:balance]">
        {usd !== null ? (
          <Num r={dollarsOut} voice="readout" label="Dollars taken out">
            {shortUsd(usd)}
          </Num>
        ) : (
          <Num r={amountOut} voice="readout" label={`${quoteSymbol} taken out`}>
            {shortAmount(amount!, quoteSymbol)}
          </Num>
        )}{" "}
        <span className="face-tight font-semibold">taken out</span>
        {words && (words === "basically all" || words === "most") ? (
          <span className="face-tight font-semibold">
            ,{" "}
            <Num r={shareWords} voice="readout" label="Share taken, in plain words">
              {words}
            </Num>{" "}
            of it.
          </span>
        ) : pct !== null ? (
          // Below "most", the share itself says it better than a word ("26.6% of it", not "a lot of it").
          <span className="face-tight font-semibold">
            , <Num r={share} voice="readout" label={`Share of the pot's ${quoteSymbol} side taken`} /> of it.
          </span>
        ) : (
          <span className="face-tight font-semibold">.</span>
        )}
      </Tag>
      <p className="face mt-3 text-small text-muted">
        {usd !== null && amount !== null ? (
          <>
            <Num r={amountOut} label={`${quoteSymbol} taken out`}>
              {shortAmount(amount, quoteSymbol)}
            </Num>{" "}
            {quoteSymbol === "SOL" ? (
              <>
                (<GlossaryTerm id="sol">Solana&rsquo;s currency</GlossaryTerm>
                {price !== null ? (
                  <>
                    ,{" "}
                    <Num r={solPrice} label="SOL price used">
                      {unitUsd(price)}
                    </Num>{" "}
                    each
                  </>
                ) : null}
                )
              </>
            ) : (
              <>(a dollar-pegged coin)</>
            )}
          </>
        ) : null}
        {pct !== null ? (
          <>
            {usd !== null && amount !== null ? " · " : null}
            <Num r={share} label={`Share of the pot's ${quoteSymbol} side taken`} />{" "}
            of the <GlossaryTerm id="pool">pot</GlossaryTerm>&rsquo;s <GlossaryTerm id="sol-side">{quoteSymbol} side</GlossaryTerm>, in one{" "}
            <GlossaryTerm id="transaction">transaction</GlossaryTerm>
          </>
        ) : null}
      </p>
    </div>
  );
}
