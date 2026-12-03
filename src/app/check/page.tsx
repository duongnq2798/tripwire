import type { Metadata } from "next";
import Link from "next/link";
import { cacheLife, io } from "next/cache";
import { Suspense, type ReactNode } from "react";
import { Address, Sig } from "@/components/address";
import { BlinkPreview, BlinkSkeleton } from "@/components/blink-preview";
import { ArrowRight, CheckMark, CrossMark, DashMark } from "@/components/icons";
import { Num } from "@/components/receipt";
import { SeverityBadge } from "@/components/severity-badge";
import { Tripline } from "@/components/tripline";
import { UntrustedText } from "@/components/untrusted-text";
import { ACTION_PATH } from "@/lib/actions";
import { DEX_LABEL } from "@/lib/alert-view";
import { checkMint, CHECK_WINDOW_HOURS, MINT_PROBLEM_TEXT, mintProblem, recentAlertedMints, type CheckData, type CheckRemoval } from "@/lib/check";
import { publicDataUrl } from "@/lib/data";
import { computed, fromEvidence } from "@/lib/receipts";
import { utcDateTime, utcTime } from "@/lib/time";

export const metadata: Metadata = {
  title: "Check a token",
  description:
    "Has liquidity left this token's pools in the last 24 hours? Tripwire's read-only Solana Action and its JSON API answer from the agent's committed records, each removal checked on Solana. Data by CoinGecko API.",
};

type Search = Promise<Record<string, string | string[] | undefined>>;

const mintOf = async (searchParams: Search) => {
  const v = (await searchParams).mint;
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
};

export default function CheckPage({ searchParams }: { searchParams: Search }) {
  return (
    <main className="mx-auto w-full max-w-frame px-4 pb-16 sm:px-6">
      <section aria-labelledby="check-title" className="grid gap-x-14 gap-y-6 pt-8 pb-10 sm:pt-12 lg:grid-cols-[minmax(0,1fr)_26rem] lg:grid-rows-[auto_1fr] lg:pt-14">
        <div className="flex flex-col gap-4 lg:col-start-1 lg:row-start-1">
          <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">Solana Action · read-only</p>
          <h1 id="check-title" className="face text-h1 font-bold">
            Has liquidity left this token&rsquo;s pools?
          </h1>
          <p className="max-w-measure text-lead">
            Paste a token&rsquo;s mint address. Tripwire answers from what its agent already recorded: liquidity removed in the last {CHECK_WINDOW_HOURS} hours from the PumpSwap and Meteora DAMM v2 pools it watches, each checked on Solana. Nothing to sign, nothing to connect.
          </p>
        </div>
        <div className="lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:min-h-[54rem] lg:pt-1">
          <Suspense fallback={<BlinkSkeleton />}>
            <BlinkFromParams searchParams={searchParams} />
          </Suspense>
        </div>
        <div className="flex flex-col gap-4 lg:col-start-1 lg:row-start-2">
          <p className="human max-w-measure italic text-muted">A removal of liquidity is not proof of wrongdoing, and no record is not a clean bill.</p>
          <Suspense fallback={<div className="h-28" aria-hidden="true" />}>
            <Examples />
          </Suspense>
        </div>
      </section>

      <Suspense fallback={null}>
        <AnswerFromParams searchParams={searchParams} />
      </Suspense>

      <section aria-labelledby="bots-title" className="mt-12 grid grid-cols-1 gap-8 border-t border-line pt-8 lg:grid-cols-2">
        <div>
          <h2 id="bots-title" className="face text-h2 font-bold">
            For bots and agents
          </h2>
          <p className="mt-2 max-w-measure text-small text-muted">A pre-trade liquidity guard: the same answer as JSON, CORS open, no key. Every number points at its evidence row on the data branch.</p>
          <pre className="ledger mt-4 overflow-x-auto rounded-md border border-line bg-surface p-4 text-caption">
            {`curl https://<this site>/api/check/<mint>

{ "mint", "watched", "window",
  "pools", "poolsDetail",
  "removals24h": [{ "sig", "pool", "sharePct",
     "quoteRemoved", "quoteSymbol", "verified",
     "status", "severity", "evidence", ... }],
  "openCases", "policyVersion",
  "evidenceUrls", "asOfSlot",
  "attribution": "Data by CoinGecko API" }`}
          </pre>
        </div>
        <div>
          <h2 className="face text-h2 font-bold">As a Solana Action</h2>
          <dl className="mt-4 grid gap-px overflow-hidden rounded-md border border-line bg-line text-small">
            <Row term="Rules">
              <a className="ledger link" href="/actions.json">
                /actions.json
              </a>{" "}
              maps <span className="ledger">/check</span> to the Action.
            </Row>
            <Row term="Card">
              <span className="ledger">GET {ACTION_PATH}</span>: one input, a token mint.
            </Row>
            <Row term="Answer">
              <span className="ledger">POST {ACTION_PATH}?mint=</span> returns type <span className="ledger">post</span> with an inline next action: the removals in the last {CHECK_WINDOW_HOURS} hours and a link to the evidence.
            </Row>
            <Row term="Never">Returns a transaction, asks for a signature, or reads the account it is sent.</Row>
            <Row term="Headers">
              <span className="ledger [overflow-wrap:anywhere]">X-Action-Version, X-Blockchain-Ids (Solana mainnet), CORS open</span>
            </Row>
          </dl>
          <p className="mt-4 max-w-measure text-small text-muted">
            Why it renders here: public Blink registries and unfurling services are paused, so links do not turn into cards on X today. This page calls the Action exactly as a Blink client would, so you can see it work.
          </p>
        </div>
      </section>
    </main>
  );
}

async function BlinkFromParams({ searchParams }: { searchParams: Search }) {
  const mint = await mintOf(searchParams);
  return <BlinkPreview endpoint={ACTION_PATH} initialMint={mintProblem(mint) ? "" : mint} />;
}

/* ======================================================================
 * Examples: mints Tripwire alerted on most recently (cached).
 * ==================================================================== */

async function Examples() {
  "use cache";
  cacheLife({ stale: 60, revalidate: 60, expire: 3600 });
  let items: Awaited<ReturnType<typeof recentAlertedMints>> = [];
  try {
    items = await recentAlertedMints(4);
  } catch {
    return null;
  }
  if (!items.length) return null;
  return (
    <div className="mt-2">
      <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">Tokens with a recent alert</p>
      <ul className="mt-2 flex flex-col divide-y divide-line border-y border-line">
        {items.map((it) => (
          <li key={it.mint} className="flex min-w-0 items-center justify-between gap-3 py-2">
            <span className="min-w-0 truncate text-small">
              <UntrustedText value={it.name} max={28} />
            </span>
            <Link href={`/check?mint=${it.mint}#answer`} className="face link inline-flex shrink-0 items-center gap-1.5 text-small font-semibold" aria-label={`Check mint ${it.mint}`}>
              <span className="ledger font-normal">{it.mint.slice(0, 4)}…{it.mint.slice(-4)}</span> Check <ArrowRight size={12} />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ======================================================================
 * The answer, server-rendered with a receipt on every number.
 * ==================================================================== */

async function AnswerFromParams({ searchParams }: { searchParams: Search }) {
  const mint = await mintOf(searchParams);
  if (!mint) return null;
  const problem = mintProblem(mint);
  if (problem) {
    return (
      <section id="answer" aria-labelledby="answer-title" className="border-t border-line pt-8">
        <div role="alert" className="rounded-md border border-fault bg-surface p-5">
          <h2 id="answer-title" className="face text-title font-semibold text-fault">
            No answer for that input
          </h2>
          <p className="mt-1 text-small">{MINT_PROBLEM_TEXT[problem]}</p>
        </div>
      </section>
    );
  }
  let d: CheckData;
  try {
    d = await checkNow(mint);
  } catch {
    return (
      <section id="answer" aria-labelledby="answer-title" className="border-t border-line pt-8">
        <div role="alert" className="rounded-md border border-fault bg-surface p-5">
          <h2 id="answer-title" className="face text-title font-semibold text-fault">
            The records could not be read
          </h2>
          <p className="mt-1 text-small">The data branch did not answer. Nothing is shown rather than something stale; try again in a minute.</p>
        </div>
      </section>
    );
  }
  return <Answer d={d} />;
}

/** The window ends at the request time (this runs after searchParams, so at request time). */
async function checkNow(mint: string): Promise<CheckData> {
  await io();
  return checkMint(mint, Date.now());
}

function Answer({ d }: { d: CheckData }) {
  const w = { fromMs: d.fromMs, toMs: d.nowMs };
  const head = (
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 id="answer-title" className="face text-h2 font-bold">
        The answer for <Address value={d.mint} label="Token mint" className="text-[0.8em] font-normal" />
      </h2>
      <p className="ledger text-caption text-muted">
        {utcDateTime(d.fromMs)} to {utcDateTime(d.nowMs)}
        {d.asOfSlot ? ` · last run ${d.asOfSlot.slice(11)} UTC` : ""}
      </p>
    </div>
  );

  if (!d.watched) {
    const size = computed({ id: "check-universe", label: "Pools in Tripwire's watch list", value: d.universeSize, unit: "count", formula: "pools in state/universe.json", inputs: [] });
    return (
      <section id="answer" aria-labelledby="answer-title" className="border-t border-line pt-8">
        {head}
        <div className="mt-6 rounded-md border border-dashed border-line-strong bg-surface p-6">
          <div className="h-px w-full bg-hair" aria-hidden="true" />
          <h3 className="face mt-4 text-title font-semibold">Tripwire does not watch this token&rsquo;s pools</h3>
          <p className="mt-1 max-w-measure text-small text-muted">
            None of the <Num r={size} /> pools it watches trades this mint, so it has no record either way. That is not a clean bill: the token may trade on another DEX, or in a pool too small for the watch list.
          </p>
          <p className="mt-3 text-small">
            <Link href="/limits" className="face link inline-flex items-center gap-1 font-semibold">
              What Tripwire cannot see <ArrowRight size={12} />
            </Link>
          </p>
        </div>
      </section>
    );
  }

  const verified = d.removals.filter((r) => r.status === "verified");
  const largest = verified.reduce<CheckRemoval | null>((m, r) => (r.sharePct !== null && (m === null || (m.sharePct ?? -1) < r.sharePct) ? r : m), null);
  const count = computed({
    id: "check-count",
    label: `Removals recorded in the last ${CHECK_WINDOW_HOURS} hours`,
    value: d.removals.length,
    unit: "count",
    formula: "verified removals in state/cases.json + pending checks in state/pending.json + not-confirmed ones in state/seen.json, for this mint's pools, in the window",
    inputs: [],
  });
  const openCases = computed({ id: "check-open", label: "Open cases on this token's pools", value: d.openCases.length, unit: "count", formula: "cases in state/cases.json for these pools whose state is not closed", inputs: [] });
  const largestR = largest ? fromEvidence(largest.pack, "sharePct") : null;

  return (
    <section id="answer" aria-labelledby="answer-title" className="border-t border-line pt-8">
      {head}
      <dl className="mt-6 grid gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-3">
        <Stat term="Removals, last 24 hours">
          <span className="readout block text-display font-bold leading-none">
            <Num r={count} voice="readout" />
          </span>
        </Stat>
        <Stat term="Largest share removed">
          {largestR ? (
            <>
              <span className="readout block text-display font-bold leading-none">
                <Num r={largestR} voice="readout" />
              </span>
              <span className="mt-1 block text-small text-muted">of a pool&rsquo;s {largest!.quoteSymbol} side, in one transaction</span>
            </>
          ) : (
            <span className="block text-small text-muted">n/a: no removal checked on Solana in the window</span>
          )}
        </Stat>
        <Stat term="Open cases">
          <span className="readout block text-display font-bold leading-none">
            <Num r={openCases} voice="readout" />
          </span>
        </Stat>
      </dl>

      <div className="mt-8 flex flex-col gap-6">
        {d.pools.map((p) => {
          const rs = d.removals.filter((r) => r.pool === p.address);
          const events = rs
            .filter((r) => r.status === "verified")
            .map((r) => ({ id: r.sig, atMs: Date.parse(r.at), sharePct: r.sharePct, kind: "remove" as const, severity: r.severity, backfilled: r.backfilled, disputed: r.disputed }));
          return (
            <article key={p.address} aria-label={`Pool ${p.address}`} className="rounded-md border border-line-strong bg-surface p-4 sm:p-5">
              <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <p className="min-w-0 truncate font-medium">
                  <UntrustedText value={p.name} />
                </p>
                <p className="text-caption text-muted">
                  <span className="face">{p.dex ? DEX_LABEL[p.dex] : "DEX n/a"}</span> · pool <Address value={p.address} label="Pool" /> · <span className="face">{p.watchedNow ? "watched now" : "no longer in the watch list"}</span>
                </p>
              </header>
              <div className="mt-4">
                <Tripline events={events} window={w} height={48} stroke={rs.some((r) => r.status === "pending") && !events.length ? "pending" : "recorded"} />
                <div className="ledger mt-1 flex justify-between text-[0.6875rem] text-muted" aria-hidden="true">
                  <span>{utcDateTime(w.fromMs)}</span>
                  <span>now, {utcTime(w.toMs)}</span>
                </div>
              </div>
              {rs.length === 0 ? (
                <p className="mt-3 text-small text-muted">No removals recorded on this pool in the window.</p>
              ) : (
                <ol className="mt-3 flex flex-col divide-y divide-line border-t border-line">
                  {rs.map((r) => (
                    <RemovalRow key={r.sig} r={r} />
                  ))}
                </ol>
              )}
            </article>
          );
        })}
      </div>

      <p className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-small">
        <a href={`/api/check/${d.mint}`} className="face link inline-flex items-center gap-1 font-semibold">
          The same answer as JSON <ArrowRight size={12} />
        </a>
        <span className="text-muted">Shares and severity are Tripwire computations under policy {d.policyVersion}, not CoinGecko fields.</span>
      </p>
    </section>
  );
}

function RemovalRow({ r }: { r: CheckRemoval }) {
  const share = fromEvidence(r.pack, "sharePct");
  const amount = fromEvidence(r.pack, "quoteRemoved");
  const usd = fromEvidence(r.pack, "quoteRemovedUsd");
  const at = fromEvidence(r.pack, "event.blockTimestamp");
  const verification = fromEvidence(r.pack, "verification.status");
  return (
    <li className="grid gap-x-4 gap-y-1.5 py-3 md:grid-cols-[11rem_minmax(0,1fr)_auto] md:items-center">
      <div className="flex items-center justify-between gap-2 md:block">
        <Status r={r} verification={verification} />
        <span className="ledger block text-caption text-muted md:mt-0.5">
          {at ? <Num r={at}>{utcDateTime(String(at.value))}</Num> : `${r.atKind === "decided" ? "decided " : ""}${utcDateTime(r.at)}`}
        </span>
      </div>
      <div className="min-w-0 text-small">
        {r.status === "verified" ? (
          <>
            <span className="text-title font-bold">
              <Num r={share} voice="readout" label="Share of the pool's quote side removed" />
            </span>{" "}
            <span className="text-muted">of the {r.quoteSymbol} side ·</span>{" "}
            <span className="whitespace-nowrap">
              <Num r={amount} /> <span className="text-muted">(<Num r={usd} />)</span>
            </span>
          </>
        ) : (
          <span className="text-muted">{r.note}</span>
        )}
        <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted">
          {r.severity ? <SeverityBadge severity={r.severity} className="text-caption!" /> : r.status === "verified" ? <span className="face">No alert: below the policy thresholds or in the quiet period</span> : null}
          {r.backfilled ? <span className="face uppercase tracking-[0.06em]">backfilled</span> : null}
          {r.disputed ? <span className="face uppercase tracking-[0.06em] text-warning">disputed</span> : null}
          <span>
            tx <Sig value={r.sig} label="Removal transaction" />
          </span>
        </span>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-small md:justify-end">
        {r.alerted ? (
          <Link href={`/alert/${r.sig}`} className="face link inline-flex items-center gap-1 font-semibold whitespace-nowrap" aria-label={`Open the alert for transaction ${r.sig}`}>
            Open the alert <ArrowRight size={12} />
          </Link>
        ) : null}
        {r.packRef ? (
          <a href={publicDataUrl(r.packRef)} target="_blank" rel="noopener noreferrer" className="face link whitespace-nowrap text-muted">
            Evidence pack
          </a>
        ) : null}
      </div>
    </li>
  );
}

function Status({ r, verification }: { r: CheckRemoval; verification: ReturnType<typeof fromEvidence> }) {
  if (r.status === "verified") {
    return (
      <span className="face inline-flex items-center gap-1.5 text-small font-semibold text-verified">
        <CheckMark size={13} />
        <Num r={verification} className="text-verified">
          Checked on Solana
        </Num>
      </span>
    );
  }
  if (r.status === "pending") {
    return (
      <span className="face inline-flex items-center gap-1.5 text-small font-semibold text-muted">
        <DashMark size={13} /> Waiting for Solana
      </span>
    );
  }
  return (
    <span className="face inline-flex items-center gap-1.5 text-small font-semibold text-fault">
      <CrossMark size={13} /> Not confirmed
    </span>
  );
}

function Stat({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="bg-surface p-4 sm:p-5">
      <dt className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">{term}</dt>
      <dd className="mt-2">{children}</dd>
    </div>
  );
}

function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 bg-surface p-3.5 sm:grid-cols-[6rem_1fr] sm:gap-4">
      <dt className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted sm:pt-0.5">{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}
