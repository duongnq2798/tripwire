import type { ReactNode } from "react";
import type { AlertFile } from "../../../agent/types";
import { Address } from "@/components/address";
import { GlossaryTerm } from "@/components/glossary-term";
import { UntrustedText } from "@/components/untrusted-text";
import { coinName } from "@/components/story";
import { changeWords, plainDuration, potAlmostEmpty, pricePair, shortAmount, shortUsd, type AlertFacts } from "@/lib/facts";
import { RelativeTimeText } from "@/components/story/relative-time-text";
import type { Receipt } from "@/lib/receipts";
import { citeLabel } from "@/lib/receipt-id";
import { utcDateTime } from "@/lib/time";
import { Rc as Num } from "./rc";

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Evidence rows behind a set of facts: computations are replaced by their inputs (one level), duplicates dropped. */
function sources(rs: Array<Receipt | null | undefined>): Receipt[] {
  const out = new Map<string, Receipt>();
  for (const r of rs) {
    if (!r) continue;
    const list = r.origin === "computation" && r.inputs.length ? r.inputs : [r];
    for (const x of list) if (!out.has(x.id)) out.set(x.id, x);
  }
  return [...out.values()];
}

/**
 * The sources of one sentence, as small superscript chips at its end (e6, e31, …). Each chip opens the row's
 * receipt. Record fields show as "record".
 */
function Cite({ rs }: { rs: Array<Receipt | null | undefined> }) {
  const list = sources(rs);
  if (!list.length) return null;
  return (
    <sup className="ml-1 whitespace-nowrap text-[0.625rem] leading-none">
      <span className="sr-only-text">Sources: </span>
      {list.map((r, i) => (
        <span key={r.id}>
          {i ? " " : null}
          <Num r={r} className="rounded-sm bg-surface-2 px-1 py-px text-muted hover:text-ink">
            {r.origin === "record" ? "record" : citeLabel(r)}
          </Num>
        </span>
      ))}
    </sup>
  );
}

/**
 * "What happened", in three plain sentences built from the facts: what left and when; who took it (and whether
 * that wallet created the pot); what the price and the pot did after. A fact the evidence does not support is left
 * out of its sentence; a sentence with no facts is not written. Server component (receipts).
 */
export function PlainStory({ alert, facts: f, nowMs }: { alert: AlertFile; facts: AlertFacts; nowMs?: number }) {
  const q = f.quoteSymbol;
  const name = coinName(alert);
  const usd = n(f.dollarsOut?.value);
  const amt = n(f.amountOut?.value);
  const words = typeof f.shareWords?.value === "string" ? f.shareWords.value : null;
  const life = n(f.potLifetime?.value);
  const pc = n(f.priceChange?.value);
  const pb = n(f.priceBefore?.value);
  const pa = n(f.priceAfter?.value);
  const left = n(f.moneyLeft?.value);
  const removed = typeof f.removedAt?.value === "string" ? f.removedAt.value : null;
  const remover = typeof f.remover?.value === "string" ? f.remover.value : null;
  const prices = pb !== null && pa !== null ? pricePair(pb, pa) : null;

  const sentences: ReactNode[] = [];

  // 1. What left, when.
  sentences.push(
    <>
      {removed ? (
        nowMs !== undefined ? (
          <>
            <Num r={f.removedAt} label="Removal time" className="face">
              <RelativeTimeText iso={removed} nowMs={nowMs} />
            </Num>{" "}
            <span className="text-muted">({utcDateTime(removed)})</span>,{" "}
          </>
        ) : (
          <>
            On{" "}
            <Num r={f.removedAt} label="Removal time" className="face">
              {utcDateTime(removed)}
            </Num>
            ,{" "}
          </>
        )
      ) : null}
      {remover ? (
        <>
          <GlossaryTerm id="wallet">wallet</GlossaryTerm> <Address value={remover} label="Wallet that took the money out" />
        </>
      ) : (
        <>a wallet</>
      )}{" "}
      took{" "}
      {usd !== null ? (
        <Num r={f.dollarsOut} label="Dollars taken out" className="face">
          {shortUsd(usd)}
        </Num>
      ) : null}
      {usd !== null && amt !== null ? " " : null}
      {amt !== null ? (
        <span className="whitespace-nowrap">
          {usd !== null ? "(" : null}
          <Num r={f.amountOut} label={`${q} taken out`}>
            {shortAmount(amt, q)}
          </Num>
          {usd !== null ? ")" : null}
        </span>
      ) : null}
      {usd === null && amt === null ? "money" : null} out of <UntrustedText value={name} max={24} />
      &rsquo;s trading <GlossaryTerm id="pool">pot</GlossaryTerm> in one <GlossaryTerm id="transaction">transaction</GlossaryTerm>
      {words === "basically all" || words === "most" ? (
        <>
          :{" "}
          <Num r={f.shareWords} label="Share taken, in plain words" className="face">
            {words}
          </Num>{" "}
          of the {q} it held
        </>
      ) : f.share ? (
        <>
          : <Num r={f.share} label={`Share of the pot's ${q} side taken`} /> of the {q} it held
        </>
      ) : null}
      .<Cite rs={[f.removedAt, f.remover, f.dollarsOut, f.amountOut, f.share]} />
    </>,
  );

  // 2. Who: the pot's creator or not.
  if (f.creatorIsRemover?.value === true) {
    sentences.push(
      <>
        It was the{" "}
        <Num r={f.creatorIsRemover} label="Remover is the pool creator" className="face">
          same wallet
        </Num>{" "}
        that created the pot
        {life !== null ? (
          <>
            {" "}
            <Num r={f.potLifetime} label="Time from the pot's creation to the removal" className="face">
              {plainDuration(life)}
            </Num>{" "}
            earlier
          </>
        ) : null}
        .<Cite rs={[f.creatorIsRemover, f.poolCreator, f.potLifetime]} />
      </>,
    );
  } else if (f.creatorIsRemover?.value === false) {
    sentences.push(
      <>
        It was{" "}
        <Num r={f.creatorIsRemover} label="Remover is the pool creator" className="face">
          not the wallet
        </Num>{" "}
        that created the pot
        {life !== null ? (
          <>
            , which was{" "}
            <Num r={f.potLifetime} label="Time from the pot's creation to the removal" className="face">
              {plainDuration(life)}
            </Num>{" "}
            old
          </>
        ) : null}
        .<Cite rs={[f.creatorIsRemover, f.potLifetime]} />
      </>,
    );
  } else if (life !== null) {
    sentences.push(
      <>
        The pot was{" "}
        <Num r={f.potLifetime} label="Time from the pot's creation to the removal" className="face">
          {plainDuration(life)}
        </Num>{" "}
        old.
        <Cite rs={[f.potLifetime]} />
      </>,
    );
  }

  // 2b. The remover's swaps, from CoinGecko wallet PnL in the 1 h record (context only, never a reason).
  const rs = f.removerSwaps;
  if (rs) {
    const tokens = n(rs.tokens?.value);
    const realized = n(rs.realizedUsd?.value);
    const buys = n(rs.buys?.value);
    const sells = n(rs.sells?.value);
    const coinRealized = n(rs.coinRealizedUsd?.value);
    const swaps = (k: number) => (k === 1 ? "swap" : "swaps");
    const pnl = (r: Receipt | null, v: number, what: string) => (
      <>
        realized {v < 0 ? "loss" : "profit"} {what}{" "}
        <Num r={r} label={r?.label} className="face">
          {shortUsd(Math.abs(v))}
        </Num>
      </>
    );
    if (tokens === 0) {
      sentences.push(
        <>
          An hour after the removal, CoinGecko had{" "}
          <Num r={rs.tokens} label="Tokens the wallet swapped, as CoinGecko records them" className="face">
            no swaps
          </Num>{" "}
          on record for this wallet.
          <Cite rs={[rs.tokens]} />
        </>,
      );
    } else {
      if (rs.coin === "rows" && buys !== null && sells !== null) {
        sentences.push(
          <>
            An hour after the removal, CoinGecko&rsquo;s record of this wallet&rsquo;s swaps showed it{" "}
            {buys > 0 ? (
              <>
                bought the coin in{" "}
                <Num r={rs.buys} label="Swap buys of this coin by the wallet" className="face">
                  {buys}
                </Num>{" "}
                {swaps(buys)}
                {n(rs.boughtUsd?.value) !== null ? (
                  <>
                    {" "}
                    for{" "}
                    <Num r={rs.boughtUsd} label="Dollars it spent buying the coin in swaps" className="face">
                      {shortUsd(n(rs.boughtUsd?.value)!)}
                    </Num>
                  </>
                ) : null}
              </>
            ) : (
              <>never bought the coin in a swap</>
            )}{" "}
            and{" "}
            {sells > 0 ? (
              <>
                sold it in{" "}
                <Num r={rs.sells} label="Swap sells of this coin by the wallet" className="face">
                  {sells}
                </Num>{" "}
                {swaps(sells)}
                {n(rs.soldUsd?.value) !== null ? (
                  <>
                    {" "}
                    for{" "}
                    <Num r={rs.soldUsd} label="Dollars it got selling the coin in swaps" className="face">
                      {shortUsd(n(rs.soldUsd?.value)!)}
                    </Num>
                  </>
                ) : null}
                {coinRealized !== null && coinRealized !== 0 ? <>, a {pnl(rs.coinRealizedUsd, coinRealized, "of")} on this coin</> : null}
              </>
            ) : buys > 0 ? (
              <>
                had{" "}
                <Num r={rs.sells} label="Swap sells of this coin by the wallet" className="face">
                  not sold any
                </Num>
              </>
            ) : (
              <>
                <Num r={rs.sells} label="Swap sells of this coin by the wallet" className="face">
                  never sold it
                </Num>{" "}
                in one either
              </>
            )}
            .<Cite rs={[rs.buys, rs.boughtUsd, rs.sells, rs.soldUsd, sells > 0 ? rs.coinRealizedUsd : null]} />
          </>,
        );
      } else if (rs.coin === "none") {
        sentences.push(
          <>
            An hour after the removal, CoinGecko had no swaps of this coin on record for this wallet.
            <Cite rs={[rs.tokens]} />
          </>,
        );
      }
      if (tokens !== null && realized !== null) {
        const lead = rs.coin === "unknown" ? <>An hour after the removal, CoinGecko&rsquo;s record of this wallet&rsquo;s swaps covered</> : <>Across the</>;
        sentences.push(
          <>
            {lead}{" "}
            <Num r={rs.tokens} label="Tokens the wallet swapped, as CoinGecko records them" className="face">
              {tokens}
            </Num>{" "}
            {tokens === 1 ? "token" : "tokens"}
            {rs.coin === "unknown" ? ", with " : " it has swapped, CoinGecko puts its "}
            {realized === 0 ? (
              <>
                {rs.coin === "unknown" ? "no" : "realized profit or loss at"}{" "}
                <Num r={rs.realizedUsd} label="Realized PnL from swaps, all tokens" className="face">
                  {rs.coin === "unknown" ? "realized profit or loss" : "$0"}
                </Num>
              </>
            ) : rs.coin === "unknown" ? (
              <>a {pnl(rs.realizedUsd, realized, "of")}</>
            ) : (
              pnl(rs.realizedUsd, realized, "at")
            )}
            .<Cite rs={[rs.tokens, rs.realizedUsd]} />
          </>,
        );
      }
    }
  }

  // 3. After: what is left, and the price. With almost nothing left in the pot, the quoted price says little (a
  // withdrawal takes both halves, so the quote barely moves), so the pot comes first and the price is qualified.
  const empty = potAlmostEmpty(f) === true;
  const price =
    pc !== null && pb !== null && pa !== null ? (
      <>
        the coin&rsquo;s quoted price{" "}
        <Num r={f.priceChange} label="Price change" className="face">
          {changeWords(pc)}
        </Num>{" "}
        <span className="whitespace-nowrap">
          (
          <Num r={f.priceBefore} label="Price before the removal">
            {prices![0]}
          </Num>
        </span>{" "}
        →{" "}
        <Num r={f.priceAfter} label={f.priceAfterKind === "reported" ? "CoinGecko's price when the alert was written" : "Price after the removal"}>
          {prices![1]}
        </Num>
        )
      </>
    ) : null;
  const pot =
    left !== null ? (
      <>
        the pot held{" "}
        <Num r={f.moneyLeft} label={`${q} in the pot at the latest reading`}>
          {shortAmount(left, q)}
        </Num>{" "}
        at the latest reading
      </>
    ) : null;
  const putBackNothing =
    f.anythingPutBack?.value === false ? (
      <>
        ;{" "}
        <Num r={f.anythingPutBack} label="Anything put back" className="face">
          nothing
        </Num>{" "}
        was put back
      </>
    ) : null;
  if (empty && pot) {
    sentences.push(
      <>
        Afterwards, {pot}
        {putBackNothing}.<Cite rs={[f.moneyLeft, f.putBack]} />
      </>,
    );
    if (pc !== null && pb !== null && pa !== null)
      sentences.push(
        <>
          Its quoted price went from{" "}
          <Num r={f.priceBefore} label="Price before the removal">
            {prices![0]}
          </Num>{" "}
          to{" "}
          <Num r={f.priceAfter} label={f.priceAfterKind === "reported" ? "CoinGecko's price when the alert was written" : "Price after the removal"}>
            {prices![1]}
          </Num>{" "}
          (
          <Num r={f.priceChange} label="Price change" className="face">
            {changeWords(pc)}
          </Num>
          ), but a price means little with almost nothing left to sell into.
          <Cite rs={[f.priceBefore, f.priceAfter]} />
        </>,
      );
  } else if (price || pot) {
    sentences.push(
      <>
        Afterwards, {price ?? pot}
        {price && pot ? <>, and {pot}</> : null}
        {putBackNothing}.<Cite rs={[f.priceBefore, f.priceAfter, f.moneyLeft, f.putBack]} />
      </>,
    );
  }

  return (
    <div className="flex max-w-measure flex-col gap-3 text-lead [text-wrap:pretty]">
      {sentences.map((s, i) => (
        <p key={i} className="face">
          {s}
        </p>
      ))}
    </div>
  );
}
