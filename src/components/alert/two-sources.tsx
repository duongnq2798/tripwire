import type { ReactNode } from "react";
import type { AlertFile, VerificationCheckId } from "../../../agent/types";
import { Rc as Num } from "./rc";
import { computed, type Receipt } from "@/lib/receipts";
import { CheckGlyph, Eyebrow } from "./section";
import { alertRec, ev } from "./records";
import { PolicyNum } from "@/components/policy-num";
import { policy, pv } from "@/lib/policy-receipt";

/** The policy's tolerances, with their receipts, in plain words ("0.5%", "2 minutes"). Null for another policy version. */
function tolerances(a: AlertFile) {
  if (a.policyVersion !== policy.version) return null;
  const amount = pv("/verification/vaultDeltaTolerance", "Amounts must match within (vault change against the event amount)", "fraction-pct");
  const time = pv("/verification/blockTimeToleranceSec", "Times must match within (block time against CoinGecko's timestamp)", "seconds");
  const sec = typeof time.value === "number" ? time.value : null;
  return { amount, time: sec !== null && sec % 60 === 0 ? { ...time, shown: `${sec / 60} minute${sec === 60 ? "" : "s"}` } : time };
}

/**
 * CoinGecko's event next to what the Solana transaction itself shows, one pair per line, with the agent's
 * check for that pair. DISPUTED (D0) renders the USD line as two sources disagreeing, decided on chain amounts.
 */

function relDiffPct(a: AlertFile, side: "quoteVault" | "baseVault", rel: number): Receipt {
  const rec = alertRec(a, `/verification/${side}/relDiff`, "Relative difference, chain vault change vs CoinGecko amount", rel, "ratio");
  return computed({
    id: `${side}-reldiff`,
    label: "Chain vault change vs CoinGecko amount, difference",
    value: 100 * rel,
    unit: "pct",
    formula: `100 × |removed − eventAmount| ÷ eventAmount (verification.${side}.relDiff)`,
    inputs: [rec],
  });
}

function checkOf(a: AlertFile, id: VerificationCheckId): boolean | null {
  return a.verification?.checks.find((c) => c.id === id)?.pass ?? null;
}

function Pair({
  what,
  cg,
  chain,
  ok,
  note,
  disputed = false,
}: {
  what: string;
  cg: ReactNode;
  chain: ReactNode;
  ok: boolean | null;
  note?: ReactNode;
  disputed?: boolean;
}) {
  return (
    <li className={`grid gap-x-6 gap-y-2 border-b border-line py-4 md:grid-cols-[11rem_minmax(0,1fr)_2rem_minmax(0,1fr)] md:items-baseline ${disputed ? "-mx-2 rounded-sm bg-surface px-2 sm:-mx-3 sm:px-3" : ""}`}>
      <span className="face text-small font-semibold">{what}</span>
      <span className="min-w-0">
        <Eyebrow className="md:hidden">CoinGecko event</Eyebrow>
        <span className="block min-w-0 [overflow-wrap:anywhere]">{cg}</span>
      </span>
      <span className="hidden md:flex md:justify-center">
        {disputed ? (
          <span className="face text-small font-semibold text-warning">
            <span aria-hidden="true">≠</span>
            <span className="sr-only-text">disagree</span>
          </span>
        ) : (
          <CheckGlyph ok={ok} />
        )}
      </span>
      <span className="min-w-0">
        <Eyebrow className="md:hidden">Solana transaction</Eyebrow>
        <span className="block min-w-0 [overflow-wrap:anywhere]">{chain}</span>
      </span>
      {note ? (
        <span className={`flex items-start gap-2 text-small md:col-start-2 md:col-end-5 ${disputed ? "text-warning" : "text-muted"}`}>
          <span className="md:hidden">{disputed ? null : <CheckGlyph ok={ok} />}</span>
          <span>{note}</span>
        </span>
      ) : (
        <span className="flex items-center gap-2 text-small text-muted md:hidden">
          <CheckGlyph ok={ok} /> {ok === true ? "matches" : ok === false ? "does not match" : "not checked"}
        </span>
      )}
    </li>
  );
}

export function TwoSources({ a }: { a: AlertFile }) {
  const q = a.pool.quoteSymbol;
  const usd = ev(a, "quoteRemovedUsd");
  const twoSided: Receipt | null =
    usd && typeof usd.value === "number"
      ? computed({
          id: "chain-two-sided-usd",
          label: "Both sides by the chain, in USD (2 × quote side removed)",
          value: 2 * usd.value,
          unit: "USD",
          formula: `2 × ${usd.id}`,
          inputs: [usd],
        })
      : null;
  const ratio = ev(a, "disputeRatio");
  const d0 = a.hits.findIndex((h) => h.rule === "D0");
  const threshold = d0 >= 0 ? alertRec(a, `/hits/${d0}/inputs/ratioThreshold`, "D0 threshold (ratio, either direction)", a.hits[d0].inputs.ratioThreshold ?? null, "ratio") : null;
  const qv = a.verification?.quoteVault;
  const bv = a.verification?.baseVault;
  const tol = tolerances(a);
  const within = (diff: Receipt) =>
    tol ? (
      <>
        Amounts match within <PolicyNum v={tol.amount} /> (difference <Num r={diff} />
        ).
      </>
    ) : (
      <>
        Difference <Num r={diff} />, within the policy tolerance.
      </>
    );

  return (
    <div>
      <div className="hidden grid-cols-[11rem_minmax(0,1fr)_2rem_minmax(0,1fr)] gap-x-6 border-b border-line-strong pb-2 md:grid">
        <span />
        <Eyebrow>CoinGecko event says</Eyebrow>
        <span />
        <Eyebrow>The Solana transaction shows</Eyebrow>
      </div>
      <ul>
        <Pair
          what={`${q} that left the pool`}
          cg={<Num r={ev(a, "event.quoteAmount")} className="text-title font-medium" />}
          chain={
            <>
              <Num r={ev(a, "quoteRemoved")} className="text-title font-medium" />
              <span className="mt-0.5 block text-small text-muted">
                vault <Num r={ev(a, "quoteVault.pre")} /> → <Num r={ev(a, "quoteVault.post")} />
              </span>
            </>
          }
          ok={checkOf(a, "quote-vault-delta")}
          note={
            qv ? within(relDiffPct(a, "quoteVault", qv.relDiff)) : undefined
          }
        />
        <Pair
          what="Tokens that left the pool"
          cg={<Num r={ev(a, "event.baseAmount")} />}
          chain={
            <>
              <Num r={ev(a, "baseRemoved")} />
              <span className="mt-0.5 block text-small text-muted">
                vault <Num r={ev(a, "baseVault.pre")} /> → <Num r={ev(a, "baseVault.post")} />
              </span>
            </>
          }
          ok={checkOf(a, "base-vault-delta")}
          note={
            bv ? within(relDiffPct(a, "baseVault", bv.relDiff)) : undefined
          }
        />
        <Pair what="Sent by" cg={<Num r={ev(a, "event.txFrom")} />} chain={<Num r={ev(a, "tx.signer")} />} ok={checkOf(a, "signer-matches-tx-from")} />
        <Pair
          what="When"
          cg={<Num r={ev(a, "event.blockTimestamp")} />}
          chain={<Num r={ev(a, "tx.blockTime")} />}
          ok={checkOf(a, "block-time")}
          note={
            tol ? (
              <>
                Times match within <PolicyNum v={tol.time} /> (block time minus CoinGecko&rsquo;s timestamp: <Num r={ev(a, "tx.blockTimeDeltaSec")} />
                ).
              </>
            ) : (
              <>
                Block time minus CoinGecko timestamp: <Num r={ev(a, "tx.blockTimeDeltaSec")} />.
              </>
            )
          }
        />
        <Pair
          what="Value in USD (both halves of the pot)"
          cg={<Num r={ev(a, "event.volumeUsd")} className="font-medium" />}
          chain={
            <>
              <Num r={twoSided} className="font-medium" />
              <span className="mt-0.5 block text-small text-muted">
                2 × <Num r={usd} /> at the event&rsquo;s own {q} price
              </span>
              <span className="face mt-1 block text-small text-muted">
                CoinGecko counts both halves of the pot ({q} and the coin), so its figure is about twice the {q} side.
              </span>
            </>
          }
          ok={a.disputed ? false : true}
          disputed={a.disputed}
          note={
            a.disputed ? (
              <>
                <strong className="face font-semibold">Disputed: two sources disagree.</strong> CoinGecko&rsquo;s figure is <Num r={ratio} /> the chain&rsquo;s, past the{" "}
                <Num r={threshold} /> threshold. Tripwire decided on the chain amounts; the ghost step on the line marks the depth CoinGecko&rsquo;s figure would imply.
              </>
            ) : (
              <>
                Ratio <Num r={ratio} />: the two sources agree (Tripwire computation; D0 flags a ratio past its threshold in either direction).
              </>
            )
          }
        />
      </ul>
    </div>
  );
}
