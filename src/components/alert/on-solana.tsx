import type { ReactNode } from "react";
import type { AlertFile, VerificationCheckId } from "../../../agent/types";
import { Sig } from "@/components/address";
import { Rc as Num } from "./rc";
import { DEX_LABEL } from "@/lib/alert-view";
import { solscanTx } from "@/lib/site";
import { CheckGlyph, Eyebrow } from "./section";
import { alertRec, ev } from "./records";

/**
 * The Solana transaction and the agent's seven checks against it. Each check names its evidence rows; the
 * agent's own expected/actual strings are quoted from the alert record (with its receipt) behind a disclosure.
 */
const CHECK: Record<VerificationCheckId, { label: (a: AlertFile) => string; rows: string[] }> = {
  "tx-found": { label: () => "The transaction exists on Solana", rows: ["tx.slot"] },
  "meta-err-null": { label: () => "It succeeded (no program error)", rows: ["tx.err"] },
  "signer-matches-tx-from": { label: () => "Its signer is the address CoinGecko names", rows: ["tx.signer", "event.txFrom"] },
  "program-invoked": { label: (a) => `It called the ${DEX_LABEL[a.pool.dex]} pool program`, rows: ["tx.program"] },
  "base-vault-delta": { label: () => "The pool's token vault fell by CoinGecko's token amount", rows: ["baseVault.pre", "baseVault.post", "event.baseAmount"] },
  "quote-vault-delta": { label: (a) => `The pool's ${a.pool.quoteSymbol} vault fell by CoinGecko's ${a.pool.quoteSymbol} amount`, rows: ["quoteVault.pre", "quoteVault.post", "event.quoteAmount"] },
  "block-time": { label: () => "Its block time matches CoinGecko's timestamp", rows: ["tx.blockTime", "event.blockTimestamp"] },
};

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="bg-surface p-4">
      <dt>
        <Eyebrow>{term}</Eyebrow>
      </dt>
      <dd className="mt-1.5 min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

export function OnSolana({ a }: { a: AlertFile }) {
  const v = a.verification;
  const checks = v?.checks ?? [];
  const vIndex = a.hits.findIndex((h) => h.rule === "V");
  const vHit = vIndex >= 0 ? a.hits[vIndex] : null;
  const passedR = vHit ? alertRec(a, `/hits/${vIndex}/inputs/checksPassed`, "Checks passed", vHit.inputs.checksPassed ?? null, "count") : null;
  const totalR = vHit ? alertRec(a, `/hits/${vIndex}/inputs/checksTotal`, "Checks run", vHit.inputs.checksTotal ?? null, "count") : null;
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <div>
        <dl className="grid gap-px overflow-hidden rounded-md border border-line bg-line">
          <Fact term="Transaction">
            <Sig value={a.id} label="Removal transaction" className="text-body" head={8} tail={8} />
            <a href={solscanTx(a.id)} target="_blank" rel="noopener noreferrer" className="face link mt-1 block w-fit text-small font-semibold">
              Open on Solscan
            </a>
          </Fact>
          <Fact term="Slot">
            <Num r={ev(a, "tx.slot")} />
          </Fact>
          <Fact term="Block time">
            <Num r={ev(a, "tx.blockTime")} />
          </Fact>
          <Fact term="Pool program">
            <Num r={ev(a, "tx.program")} /> <span className="face text-small text-muted">{DEX_LABEL[a.pool.dex]}</span>
          </Fact>
          <Fact term="Read from">
            <span className="ledger text-small">{v?.txProvenance?.request.host ?? "n/a"}</span>
            <span className="face block text-caption text-muted">getTransaction, commitment confirmed</span>
          </Fact>
        </dl>
      </div>
      <div>
        <p className="face text-title font-semibold">
          <span className="text-verified">
            <Num r={passedR} className="text-verified" />
          </span>{" "}
          of <Num r={totalR} /> checks passed
          <span className="text-small font-normal text-muted"> · status </span>
          <Num r={ev(a, "verification.status")} className="text-small" />
        </p>
        <ol className="mt-4 flex flex-col">
          {checks.map((c, i) => {
            const meta = CHECK[c.id];
            return (
              <li key={c.id} className="grid grid-cols-[1.25rem_1fr] gap-x-3 border-t border-line py-3">
                <CheckGlyph ok={c.pass} className="pt-1" />
                <div className="min-w-0">
                  <p className="face font-semibold">{meta ? meta.label(a) : c.id}</p>
                  {meta ? (
                    <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-small text-muted">
                      {meta.rows.map((k) => {
                        const r = ev(a, k);
                        return r ? (
                          <span key={k} className="whitespace-nowrap">
                            <span className="ledger">{r.id}</span> {k === "tx.err" && r.value === null ? <Num r={r}>null, no error</Num> : <Num r={r} />}
                          </span>
                        ) : null;
                      })}
                    </p>
                  ) : null}
                  <details className="mt-1 text-small">
                    <summary className="face cursor-pointer text-muted hover:text-ink">As the agent recorded it</summary>
                    <p className="mt-1 text-muted">
                      Expected{" "}
                      <Num r={alertRec(a, `/verification/checks/${i}/expected`, `Check ${c.id}: expected`, c.expected, "text")} className="[overflow-wrap:anywhere]" />
                    </p>
                    <p className="text-muted">
                      Found <Num r={alertRec(a, `/verification/checks/${i}/actual`, `Check ${c.id}: found`, c.actual, "text")} className="[overflow-wrap:anywhere]" />
                    </p>
                  </details>
                </div>
              </li>
            );
          })}
        </ol>
        {checks.length === 0 ? <p className="text-small text-muted">No checks are recorded for this alert.</p> : null}
      </div>
    </div>
  );
}
