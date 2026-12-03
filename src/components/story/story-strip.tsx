import type { ReactNode } from "react";
import type { AlertFile } from "../../../agent/types";
import { Address } from "@/components/address";
import { GlossaryTerm } from "@/components/glossary-term";
import { Num } from "@/components/receipt";
import { UntrustedText } from "@/components/untrusted-text";
import { ALMOST_NOTHING_LEFT_PCT, changeWords, plainDuration, pricePair, shortAmount, shortUsd, type AlertFacts } from "@/lib/facts";
import { findRow } from "@/lib/receipts";
import { utcTime } from "@/lib/time";

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);


/**
 * The coin's name as its creator typed it: the pool name without its " / SOL" (or " / USDC") suffix. Untrusted:
 * the caller renders it through <UntrustedText>.
 */
export function coinName(a: AlertFile): string | null {
  const row = findRow(a.evidence, "pool.name");
  const name = typeof row?.value === "string" && row.value.trim() ? row.value : a.pool.name?.trim() ? a.pool.name : null;
  if (!name) return null;
  const suffix = ` / ${a.pool.quoteSymbol}`;
  return name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
}

function Cell({ step, tone, label, when, children }: { step: string; tone: "before" | "event" | "after"; label: string; when?: ReactNode; children: ReactNode }) {
  // The rule on each cell is the tripline in three states: taut (before), tripped (the removal), slack (after).
  const rule =
    tone === "before"
      ? "border-ink"
      : tone === "event"
        ? "border-signal"
        : "border-dashed border-line-strong";
  return (
    <li className={`min-w-0 border-l-2 pl-4 sm:border-l-0 sm:border-t-2 sm:pl-0 sm:pt-3 ${rule}`}>
      <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">
        <span className="sr-only-text">{step} </span>
        {label}
        {when ? <span className="font-normal normal-case tracking-normal"> · {when}</span> : null}
      </p>
      <div className="face mt-1.5 text-body [text-wrap:pretty]">{children}</div>
    </li>
  );
}

/**
 * Before → What happened → After, for one alert, in plain words. Every number opens its receipt; a fact the
 * evidence does not support is left out of the sentence, never guessed. Server component (receipts).
 * Stacks at 390 (a left rule per step), three columns from 640.
 */
export function StoryStrip({ alert, facts, className = "", title }: { alert: AlertFile; facts: AlertFacts; className?: string; title?: string }) {
  const f = facts;
  const q = f.quoteSymbol;
  const name = coinName(alert);
  const created = typeof f.poolCreatedAt?.value === "string" ? f.poolCreatedAt.value : null;
  const removed = typeof f.removedAt?.value === "string" ? f.removedAt.value : null;
  const potBefore = n(f.potBefore?.value);
  const potBeforeUsd = n(f.potBeforeUsd?.value);
  const usd = n(f.dollarsOut?.value);
  const words = typeof f.shareWords?.value === "string" ? f.shareWords.value : null;
  const life = n(f.potLifetime?.value);
  const pb = n(f.priceBefore?.value);
  const pa = n(f.priceAfter?.value);
  const pc = n(f.priceChange?.value);
  const now = n(f.moneyLeft?.value);
  const left = n(f.leftShare?.value);
  const sameWallet = f.creatorIsRemover?.value === true;
  // With almost nothing left, a quoted price says little (a withdrawal takes both halves, so it barely moves, and
  // nothing can be sold at it): the After cell names what is left first and qualifies the price.
  const emptied = now !== null && left !== null && left < ALMOST_NOTHING_LEFT_PCT;
  const prices = pb !== null && pa !== null ? pricePair(pb, pa) : null;
  // When the "After" reading was taken: the alert's own reading, or a later one (with how long after the removal).
  const readAt = typeof f.moneyLeftAt?.value === "string" ? f.moneyLeftAt.value : null;
  const sinceRemoval = readAt && removed ? (Date.parse(readAt) - Date.parse(removed)) / 1000 : null;
  const readWhen =
    f.moneyLeftFrom === "alert" ? "when the alert was written" : sinceRemoval !== null && sinceRemoval >= 0 ? `${plainDuration(sinceRemoval)} after the removal` : "a later reading";

  return (
    <section aria-label={title ?? "What happened, step by step"} className={className}>
      {title ? <h2 className="face text-small font-semibold uppercase tracking-[0.08em] text-muted">{title}</h2> : null}
      <ol className={`grid gap-5 sm:grid-cols-3 sm:gap-6 ${title ? "mt-3" : ""}`}>
        <Cell
          step="Step 1:"
          tone="before"
          label="Before"
          when={
            created ? (
              <>
                created{" "}
                <Num r={f.poolCreatedAt} label="Pool created at">
                  {utcTime(created)}
                </Num>
              </>
            ) : undefined
          }
        >
          {created ? (
            <>
              <UntrustedText value={name} max={24} />
              &rsquo;s trading <GlossaryTerm id="pool">pot</GlossaryTerm> was created
              {f.poolCreator && typeof f.poolCreator.value === "string" ? (
                <>
                  {" "}
                  by <GlossaryTerm id="wallet">wallet</GlossaryTerm> <Address value={f.poolCreator.value} label="Pool creator" />
                </>
              ) : null}
              .{" "}
            </>
          ) : (
            <>
              <UntrustedText value={name} max={24} /> traded against a shared <GlossaryTerm id="pool">pot</GlossaryTerm>.{" "}
            </>
          )}
          {potBefore !== null ? (
            <>
              Just before the removal it held{" "}
              <Num r={f.potBefore} label={`${q} in the pot before the removal`}>
                {shortAmount(potBefore, q)}
              </Num>
              {potBeforeUsd !== null ? (
                <>
                  {" "}
                  (≈{" "}
                  <Num r={f.potBeforeUsd} label="The same, in dollars">
                    {shortUsd(potBeforeUsd)}
                  </Num>
                  )
                </>
              ) : null}
              .{" "}
              <span className="text-muted">How much of it was the creator&rsquo;s own money and how much came from buyers is not recorded.</span>
            </>
          ) : null}
        </Cell>

        <Cell
          step="Step 2:"
          tone="event"
          label="What happened"
          when={
            removed ? (
              <>
                <Num r={f.removedAt} label="Removal time">
                  {utcTime(removed)}
                </Num>
                {life !== null ? (
                  <>
                    ,{" "}
                    <Num r={f.potLifetime} label="Time from the pot's creation to the removal">
                      {plainDuration(life)}
                    </Num>{" "}
                    later
                  </>
                ) : null}
              </>
            ) : undefined
          }
        >
          {sameWallet ? (
            <>
              The{" "}
              <Num r={f.creatorIsRemover} label="Remover is the pool creator" className="face">
                same
              </Num>{" "}
              <GlossaryTerm id="wallet">wallet</GlossaryTerm> that created the pot{" "}
            </>
          ) : (
            <>
              A <GlossaryTerm id="wallet">wallet</GlossaryTerm>
              {f.remover && typeof f.remover.value === "string" ? (
                <>
                  {" "}
                  (<Address value={f.remover.value} label="Remover" />)
                </>
              ) : null}{" "}
            </>
          )}
          took out{" "}
          {words ? (
            <>
              <Num r={f.shareWords} label="Share taken, in plain words" className="face whitespace-nowrap">
                {words}
              </Num>{" "}
              of its <GlossaryTerm id="sol-side">{q}</GlossaryTerm>{" "}
              <span className="whitespace-nowrap">
                (<Num r={f.share} label={`Share of the pot's ${q} side taken`} />
                {usd !== null ? "," : null}
              </span>
              {usd !== null ? (
                <>
                  {" "}
                  <Num r={f.dollarsOut} label="Dollars taken out">
                    {shortUsd(usd)}
                  </Num>
                </>
              ) : null}
              )
            </>
          ) : usd !== null ? (
            <Num r={f.dollarsOut} label="Dollars taken out">
              {shortUsd(usd)}
            </Num>
          ) : (
            <>money</>
          )}{" "}
          in one <GlossaryTerm id="transaction">transaction</GlossaryTerm>.
        </Cell>

        <Cell
          step="Step 3:"
          tone="after"
          label="After"
          when={
            readAt ? (
              <>
                <Num r={f.moneyLeftAt} label="When the latest reading of the pot was taken">
                  {utcTime(readAt)}
                </Num>
                , {readWhen}
              </>
            ) : undefined
          }
        >
          {now !== null && left !== null ? (
            left < ALMOST_NOTHING_LEFT_PCT ? (
              <>
                Almost nothing left in this pot to sell into:{" "}
                <Num r={f.moneyLeft} label={`${q} in the pot at the latest reading`}>
                  {shortAmount(now, q)}
                </Num>
                .
              </>
            ) : (
              <>
                {left >= 50 ? <>Part of the pot was taken; most is still there: </> : null}
                <Num r={f.leftShare} label="Share of the pot still there" /> of {left >= 50 ? "its" : "the pot\u2019s"} {q}{left >= 50 ? null : " is still there"}{" "}
                <span className="whitespace-nowrap">
                  (
                  <Num r={f.moneyLeft} label={`${q} in the pot at the latest reading`}>
                    {shortAmount(now, q)}
                  </Num>
                  ).
                </span>
              </>
            )
          ) : null}
          {pb !== null && pa !== null ? (
            <>
              {now !== null && left !== null ? " " : null}
              {emptied ? "Quoted price" : "Price"}{" "}
              <Num r={f.priceBefore} label="Price before the removal">
                {prices![0]}
              </Num>{" "}
              →{" "}
              <Num r={f.priceAfter} label={f.priceAfterKind === "reported" ? "CoinGecko's price when the alert was written" : "Price after the removal"}>
                {prices![1]}
              </Num>
              {pc !== null ? (
                <>
                  {" "}
                  <span className="whitespace-nowrap">
                    (
                    <Num r={f.priceChange} label="Price change">
                      {changeWords(pc)}
                    </Num>
                    )
                  </span>
                </>
              ) : null}
              {emptied ? ", which means little with an empty pot." : "."}
              {!emptied ? (
                <span className="text-muted">
                  {" "}
                  Taking money out removes both halves of the pot in step, so on its own it does not move the price; trading does.
                </span>
              ) : null}
            </>
          ) : null}
          {(now === null || left === null) && (pb === null || pa === null) ? <>No later reading of this pot is on record.</> : null}
          {f.anythingPutBack?.value === false ? (
            <>
              {" "}
              <Num r={f.anythingPutBack} label="Anything put back" className="face">
                Nothing
              </Num>{" "}
              put back since.
            </>
          ) : f.anythingPutBack?.value === true && n(f.putBack?.value) !== null ? (
            <>
              {" "}
              Since then,{" "}
              <Num r={f.putBack} label={`${q} put back`}>
                {shortAmount(n(f.putBack?.value)!, q)}
              </Num>{" "}
              was put back.
            </>
          ) : null}
        </Cell>
      </ol>
    </section>
  );
}
