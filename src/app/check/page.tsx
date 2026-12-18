import type { Metadata } from "next";
import Link from "next/link";
import { cacheLife, io } from "next/cache";
import { Suspense, type ReactNode } from "react";
import type { AftermathFile } from "../../../agent/types";
import { Address, Sig } from "@/components/address";
import { BlinkPreview, BlinkSkeleton } from "@/components/blink-preview";
import { GlossaryTerm } from "@/components/glossary-term";
import { ArrowRight, CheckMark, CrossMark, DashMark } from "@/components/icons";
import { PolicyNum } from "@/components/policy-num";
import { Num } from "@/components/receipt";
import { SeverityBadge } from "@/components/severity-badge";
import { NotProof, WhatThisMeans } from "@/components/story";
import { Tripline } from "@/components/tripline";
import { UntrustedText } from "@/components/untrusted-text";
import { ACTION_PATH } from "@/lib/actions";
import { DEX_LABEL } from "@/lib/alert-view";
import { checkMint, CHECK_WINDOW_HOURS, MINT_PROBLEM_TEXT, mintProblem, mintProblemPlain, recentAlertedMints, type CheckData, type CheckRemoval } from "@/lib/check";
import { getAftermath, publicDataUrl, runRefFor } from "@/lib/data";
import { alertFacts, changeWords, plainDuration, potAlmostEmpty, shareWord, shortAmount, shortUsd, type AlertFacts } from "@/lib/facts";
import { policy, pv } from "@/lib/policy-receipt";
import { computed, fromEvidence, fromRecord, type Receipt } from "@/lib/receipts";
import { countOf, plural } from "@/lib/text";
import { utcDateTime, utcTime } from "@/lib/time";

export const metadata: Metadata = {
  title: "Is my coin affected?",
  description:
    "Has money been pulled out of this coin's trading pots in the last 24 hours? Paste the coin's ID: Tripwire answers from its own records, each removal confirmed on Solana. Read-only, nothing to sign. Data by CoinGecko API.",
};

type Search = Promise<Record<string, string | string[] | undefined>>;

const mintOf = async (searchParams: Search) => {
  const v = (await searchParams).mint;
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
};

const HOUR = 3_600_000;
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/*
 * Order of the page (docs/STORY_PLAN.md): the question and the input first (server-rendered, so it is there on the
 * first paint, before any script); then the answer as one coloured sentence, the facts under it, and only then the
 * caveat; the Blink, the API and the Action spec last, under "For developers and bots".
 */
export default function CheckPage({ searchParams }: { searchParams: Search }) {
  return (
    <main className="mx-auto w-full max-w-frame px-4 pb-16 sm:px-6">
      <section aria-labelledby="check-title" className="grid gap-x-14 gap-y-8 pt-8 pb-10 sm:pt-12 lg:grid-cols-[minmax(0,1fr)_22rem] lg:pt-14">
        <div className="flex min-w-0 flex-col gap-4">
          <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">Read-only · nothing to sign, nothing to connect</p>
          <h1 id="check-title" className="face text-h1 font-bold">
            Has money been pulled out of this <GlossaryTerm id="coin">coin</GlossaryTerm>&rsquo;s&nbsp;<GlossaryTerm id="pool">pots</GlossaryTerm>?
          </h1>
          <p className="max-w-measure text-lead">
            Paste the <GlossaryTerm id="mint">coin&rsquo;s ID</GlossaryTerm>. Tripwire answers from what it already recorded about the busiest trading <GlossaryTerm id="pool">pots</GlossaryTerm> it watches: any money taken out in the last {CHECK_WINDOW_HOURS} hours, each removal confirmed on Solana&rsquo;s public ledger.
          </p>
          <Suspense fallback={<CheckForm value="" />}>
            <FormFromParams searchParams={searchParams} />
          </Suspense>
          <p className="max-w-measure text-small text-muted">
            <span className="face font-semibold text-ink">Where to find the ID:</span> in Phantom, tap the coin, then copy its address. On CoinGecko or an exchange page it is the &ldquo;token address&rdquo; or &ldquo;contract&rdquo;. Checked every 15 minutes, not real-time.
          </p>
        </div>
        <div className="min-w-0 lg:pt-10">
          <Suspense fallback={<div className="h-40" aria-hidden="true" />}>
            <Examples />
          </Suspense>
        </div>
      </section>

      <Suspense fallback={null}>
        <AnswerFromParams searchParams={searchParams} />
      </Suspense>

      <Developers searchParams={searchParams} />
    </main>
  );
}

/* ======================================================================
 * The input: a plain GET form, rendered on the server (works before and without any script).
 * ==================================================================== */

async function FormFromParams({ searchParams }: { searchParams: Search }) {
  return <CheckForm value={await mintOf(searchParams)} />;
}

function CheckForm({ value }: { value: string }) {
  return (
    <form action="/check" method="get" role="search" aria-label="Check a coin" className="flex max-w-[40rem] flex-col gap-2 min-[480px]:flex-row">
      <label htmlFor="check-mint" className="sr-only-text">
        The coin&rsquo;s ID (its mint address)
      </label>
      <input
        id="check-mint"
        name="mint"
        defaultValue={value}
        required
        placeholder="Paste the coin's ID"
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        inputMode="text"
        className="ledger h-12 w-full min-w-0 rounded-pill border border-line-strong bg-surface px-5 text-small placeholder:text-muted min-[480px]:flex-1"
      />
      <button type="submit" className="press face h-12 shrink-0 rounded-pill bg-ink px-6 text-body font-semibold text-on-ink">
        Check this coin
      </button>
    </form>
  );
}

/* ======================================================================
 * Examples: coins Tripwire alerted on most recently (cached).
 * ==================================================================== */

async function Examples() {
  "use cache";
  cacheLife({ stale: 300, revalidate: 900, expire: 86_400 });
  let items: Awaited<ReturnType<typeof recentAlertedMints>> = [];
  try {
    items = await recentAlertedMints(4);
  } catch {
    return null;
  }
  if (!items.length) return null;
  return (
    <div>
      <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">No ID at hand? Try a coin with a recent alert</p>
      <ul className="mt-2 flex flex-col divide-y divide-line border-y border-line">
        {items.map((it) => (
          <li key={it.mint} className="flex min-w-0 items-center justify-between gap-3 py-2.5">
            <span className="min-w-0 truncate text-small">
              <UntrustedText value={it.name} max={28} />
            </span>
            <Link href={`/check?mint=${it.mint}#answer`} className="face link inline-flex shrink-0 items-center gap-1.5 text-small font-semibold" aria-label={`Check coin ${it.mint}`}>
              <span className="ledger font-normal text-muted">
                {it.mint.slice(0, 4)}…{it.mint.slice(-4)}
              </span>{" "}
              Check <ArrowRight size={12} />
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-caption text-muted">Names are typed by whoever created the coin; a famous name does not mean a famous owner. Different coins can share a name: a different ID means a different coin.</p>
    </div>
  );
}

/* ======================================================================
 * The answer: verdict sentence first, facts under it, caveat after the facts.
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
            That is not a coin ID Tripwire can look up
          </h2>
          <p className="mt-1 text-body">{mintProblemPlain(problem, mint)}</p>
          {problem === "invalid" ? <p className="mt-2 text-small text-muted">Searching by a coin&rsquo;s name or ticker is not supported yet: names are not unique, and anyone can copy one.</p> : null}
          <p className="ledger mt-2 text-caption text-muted">For developers: {MINT_PROBLEM_TEXT[problem]}</p>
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
          <p className="mt-1 text-small">The data branch did not answer. Nothing is shown rather than something stale; try again in a few minutes.</p>
        </div>
      </section>
    );
  }
  // The largest removal confirmed on Solana carries the verdict; its alert (when there is one) gives the plain facts.
  const verified = d.removals.filter((r) => r.status === "verified");
  const largest = verified.reduce<CheckRemoval | null>((m, r) => (r.sharePct !== null && (m === null || (m.sharePct ?? -1) < r.sharePct) ? r : m), null);
  let facts: AlertFacts | null = null;
  if (largest?.alert) {
    const after: Array<AftermathFile | null> = await Promise.all([getAftermath(largest.sig, "1h").catch(() => null), getAftermath(largest.sig, "24h").catch(() => null)]);
    facts = alertFacts(largest.alert, { aftermath: after });
  }
  return <Answer d={d} largest={largest} facts={facts} />;
}

/** The window ends at the request time (this runs after searchParams, so at request time). */
async function checkNow(mint: string): Promise<CheckData> {
  await io();
  return checkMint(mint, Date.now());
}

type Tone = "signal" | "warning" | "quiet";

const TONE: Record<Tone, { word: string; text: string; bar: string; lamp: 0 | 1 | 2 }> = {
  signal: { word: "Money taken out", text: "text-signal", bar: "bg-signal", lamp: 0 },
  warning: { word: "Some money taken out", text: "text-warning", bar: "bg-warning", lamp: 1 },
  quiet: { word: "No record", text: "text-muted", bar: "bg-line-strong", lamp: 2 },
};

/** Three lamps, one lit: the position carries the level as well as the colour (never colour alone). */
function Lamp({ tone }: { tone: Tone }) {
  const lit = TONE[tone].lamp;
  const fill = ["var(--c-signal)", "var(--c-warning)", "var(--c-line-strong)"];
  return (
    <svg width="18" height="46" viewBox="0 0 18 46" aria-hidden="true" className="shrink-0">
      <rect x="0.75" y="0.75" width="16.5" height="44.5" rx="8.25" fill="none" stroke="var(--c-line-strong)" strokeWidth="1.5" />
      {[0, 1, 2].map((i) => (
        <circle key={i} cx="9" cy={9 + i * 14} r="4.5" fill={i === lit ? fill[i] : "none"} stroke={i === lit ? fill[i] : "var(--c-hair)"} strokeWidth="1.5" />
      ))}
    </svg>
  );
}

function Verdict({ tone, title, children }: { tone: Tone; title: ReactNode; children?: ReactNode }) {
  const t = TONE[tone];
  return (
    <div className="relative overflow-hidden rounded-md border border-line-strong bg-surface p-5 pl-6 sm:p-6 sm:pl-7">
      <span className={`absolute inset-y-0 left-0 w-1 ${t.bar}`} aria-hidden="true" />
      <div className="flex gap-4">
        <Lamp tone={tone} />
        <div className="min-w-0">
          <p className={`face text-caption font-semibold uppercase tracking-[0.08em] ${t.text}`}>{t.word}</p>
          <p className="face mt-1.5 max-w-[46rem] text-title font-semibold [text-wrap:pretty]">{title}</p>
          {children ? <div className="mt-2 max-w-measure text-body text-muted">{children}</div> : null}
        </div>
      </div>
    </div>
  );
}

function Answer({ d, largest, facts }: { d: CheckData; largest: CheckRemoval | null; facts: AlertFacts | null }) {
  const head = (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <h2 id="answer-title" className="face text-h2 font-bold">
        The answer for <Address value={d.mint} label="Coin ID (mint)" className="text-[0.8em] font-normal" />
      </h2>
      <p className="ledger text-caption text-muted">
        {utcDateTime(d.fromMs)} to {utcDateTime(d.nowMs)}
        {d.asOfSlot ? (
          <>
            {" "}
            · last check{" "}
            <Num r={fromRecord({ ref: runRefFor(d.asOfSlot), pointer: "/slot", label: "Last check (its schedule slot, UTC)", value: d.asOfSlot, unit: "text" })} className="text-muted">
              {utcTime(`${d.asOfSlot}:00Z`)}
            </Num>
          </>
        ) : null}
      </p>
    </div>
  );

  if (!d.watched) {
    const size = computed({ id: "check-universe", label: "Pools in Tripwire's watch list", value: d.universeSize, unit: "count", formula: "pools in state/universe.json", inputs: [] });
    return (
      <section id="answer" aria-labelledby="answer-title" className="border-t border-line pt-8">
        {head}
        <div className="mt-6">
          <Verdict tone="quiet" title={<>We don&rsquo;t watch this coin. No record does NOT mean it is safe.</>}>
            None of the <Num r={size} /> pots Tripwire watches trades this coin, so it has no record either way. The coin may trade on another exchange, or in a pot too small for the watch list.
          </Verdict>
          <p className="mt-4 text-small">
            <Link href="/limits" className="face link inline-flex items-center gap-1 font-semibold">
              What Tripwire cannot see <ArrowRight size={12} />
            </Link>
          </p>
        </div>
      </section>
    );
  }

  const verified = d.removals.filter((r) => r.status === "verified");
  const pending = d.removals.filter((r) => r.status === "pending");
  const unverified = d.removals.filter((r) => r.status === "unverified");
  const count = computed({
    id: "check-count",
    label: `Removals recorded in the last ${CHECK_WINDOW_HOURS} hours`,
    value: d.removals.length,
    unit: "count",
    formula: "verified removals in state/cases.json + pending checks in state/pending.json + not-confirmed ones in state/seen.json, for this coin's pools, in the window",
    inputs: [],
  });
  const verifiedCount = computed({ id: "check-verified", label: `Removals confirmed on Solana in the last ${CHECK_WINDOW_HOURS} hours`, value: verified.length, unit: "count", formula: "verified removals in state/cases.json for this coin's pools, in the window", inputs: [] });
  const openCases = computed({ id: "check-open", label: "Open cases on this coin's pools (still being followed)", value: d.openCases.length, unit: "count", formula: "cases in state/cases.json for these pools whose state is not closed", inputs: [] });
  const largestR = largest ? fromEvidence(largest.pack, "sharePct") : null;
  const pct = n(largestR?.value) ?? largest?.sharePct ?? null;
  const tone: Tone = largest && pct !== null && shareWord(pct) === "basically all" ? "signal" : largest || pending.length ? "warning" : "quiet";

  return (
    <section id="answer" aria-labelledby="answer-title" className="border-t border-line pt-8">
      {head}

      <div className="mt-6 flex flex-col gap-4">
        {largest ? (
          <Verdict tone={tone} title={<RemovalSentence r={largest} f={facts} poolCount={d.pools.length} />}>
            {verified.length > 1 ? (
              <>
                That is the largest of <Num r={verifiedCount} /> {plural(verified.length, "removal")} confirmed on Solana in the window; each is listed below.
              </>
            ) : null}
          </Verdict>
        ) : pending.length ? (
          <Verdict tone="warning" title={<>CoinGecko reported money leaving this coin&rsquo;s pot in the last {CHECK_WINDOW_HOURS} hours. Tripwire is still confirming it on Solana&rsquo;s public ledger.</>}>
            Until it is confirmed, no amount is shown. Lookups are retried every run.
          </Verdict>
        ) : (
          <Verdict tone="quiet" title={<>No money taken out of the watched pots for this coin in the last {CHECK_WINDOW_HOURS} hours. No record does NOT mean it is safe.</>}>
            Tripwire watches only the busiest pots on two exchanges, every 15 minutes, not in real time. A removal since the last check is not here yet.
            {unverified.length ? <> CoinGecko reported {unverified.length === 1 ? "a removal" : "removals"} that Solana&rsquo;s ledger did not confirm; listed below, never alerted.</> : null}
          </Verdict>
        )}

        {tone !== "quiet" && facts ? <WhatThisMeans facts={facts} /> : tone !== "quiet" ? <NotProof className="max-w-measure" /> : null}
      </div>

      <dl className="mt-8 grid gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-3">
        <Stat term={`Withdrawals reported by CoinGecko, ${CHECK_WINDOW_HOURS} h`}>
          <span className="readout block text-display font-bold leading-none">
            <Num r={count} voice="readout" />
          </span>
          <span className="mt-1 block text-small text-muted">
            <Num r={verifiedCount} /> of them confirmed on Solana&rsquo;s public ledger
            {pending.length ? (
              <>
                ,{" "}
                <Num r={computed({ id: "check-pending", label: `Removals still being confirmed on Solana, last ${CHECK_WINDOW_HOURS} hours`, value: pending.length, unit: "count", formula: "pending checks in state/pending.json for this coin's pools, in the window", inputs: [] })} /> still
                being confirmed
              </>
            ) : null}
          </span>
        </Stat>
        <Stat term="Largest share in one go">
          {largestR ? (
            <>
              <span className="readout block text-display font-bold leading-none">
                <Num r={largestR} voice="readout" />
              </span>
              <span className="mt-1 block text-small text-muted">of a pot&rsquo;s {largest!.quoteSymbol}, in one transaction</span>
            </>
          ) : (
            <span className="block text-small text-muted">n/a: no removal confirmed on Solana in the window</span>
          )}
        </Stat>
        <Stat term="Follow-up files still open">
          <span className="readout block text-display font-bold leading-none">
            <Num r={openCases} voice="readout" />
          </span>
          <span className="mt-1 block text-small text-muted">
            <GlossaryTerm id="case">follow-up {plural(countOf(openCases), "file", "files")}</GlossaryTerm> (one per pot and wallet): they stay watched until{" "}
            <PolicyNum v={pv("/cases/closeAfterHours", "A case with no activity closes after", "hours")} /> pass with no activity
          </span>
        </Stat>
      </dl>

      <h3 className="face mt-10 text-title font-semibold">Each pot, and every removal in the window</h3>
      <div className="mt-4 flex flex-col gap-6">
        {d.pools.map((p) => {
          const rs = d.removals.filter((r) => r.pool === p.address);
          const events = rs
            .filter((r) => r.status === "verified")
            .map((r) => ({ id: r.sig, atMs: Date.parse(r.at), sharePct: r.sharePct, kind: "remove" as const, severity: r.severity, backfilled: r.backfilled, disputed: r.disputed }));
          // Crop to one hour either side of the removals (inside the 24-hour window), so the drop is not squashed.
          const times = events.map((e) => e.atMs).filter(Number.isFinite);
          const cropped = times.length > 0;
          const w = cropped ? { fromMs: Math.max(d.fromMs, Math.min(...times) - HOUR), toMs: Math.min(d.nowMs, Math.max(...times) + HOUR) } : { fromMs: d.fromMs, toMs: d.nowMs };
          return (
            <article key={p.address} aria-label={`Pool ${p.address}`} className="rounded-md border border-line-strong bg-surface p-4 sm:p-5">
              <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <p className="min-w-0 truncate font-medium">
                  <UntrustedText value={p.name} />
                </p>
                <p className="text-caption text-muted">
                  <span className="face">{p.dex ? DEX_LABEL[p.dex] : "exchange n/a"}</span> · pot <Address value={p.address} label="Pool" /> · <span className="face">{p.watchedNow ? "watched now" : "no longer in the watch list"}</span>
                </p>
              </header>
              <div className="mt-4">
                <Tripline events={events} window={w} height={48} stroke={rs.some((r) => r.status === "pending") && !events.length ? "pending" : "recorded"} />
                <div className="ledger mt-1 flex justify-between gap-3 text-[0.6875rem] text-muted" aria-hidden="true">
                  <span>{utcDateTime(w.fromMs)}</span>
                  {cropped ? <span className="face hidden sm:inline">one hour either side of the removal</span> : null}
                  <span>{w.toMs === d.nowMs ? `now, ${utcTime(w.toMs)}` : utcDateTime(w.toMs)}</span>
                </div>
              </div>
              {rs.length === 0 ? (
                <p className="mt-3 text-small text-muted">No removals recorded on this pot in the window.</p>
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
        <span className="text-muted">Tripwire does not give financial advice.</span>
      </p>
      <p className="mt-2 text-caption text-muted">For developers: shares and levels are Tripwire computations under policy {d.policyVersion}, not CoinGecko fields.</p>
    </section>
  );
}

/**
 * "In the last 24 hours, the wallet that created this coin's pot took out basically all of its SOL ($16,982) in
 * one transaction, 35 min after creating it. The price fell >99.9%." Each fact is said only when the evidence
 * holds it; without an alert record the share and dollars come straight from the evidence pack.
 */
function RemovalSentence({ r, f, poolCount }: { r: CheckRemoval; f: AlertFacts | null; poolCount: number }) {
  const q = r.quoteSymbol;
  const pot = poolCount > 1 ? "one of this coin’s pots" : "this coin’s pot";
  const share: Receipt | null = f?.share ?? fromEvidence(r.pack, "sharePct");
  const usdR: Receipt | null = f?.dollarsOut ?? fromEvidence(r.pack, "quoteRemovedUsd");
  const usd = n(usdR?.value);
  const creatorR = f?.creatorIsRemover ?? null;
  const creator = creatorR?.value === true;
  const words = typeof f?.shareWords?.value === "string" ? f.shareWords.value : null;
  const life = n(f?.potLifetime?.value);
  const pc = n(f?.priceChange?.value);

  const amount = words ? (
    <>
      <Num r={f!.shareWords} label="Share taken, in plain words" className="face">
        {words}
      </Num>{" "}
      of {creator ? "its" : "the"} <GlossaryTerm id={q === "SOL" ? "sol" : "sol-side"}>{q}</GlossaryTerm>
    </>
  ) : (
    <>
      <Num r={share} label={`Share of the pot's ${q} taken`} /> of {creator ? "its" : "the"} {q}
    </>
  );
  const dollars =
    usd !== null ? (
      <>
        {" "}
        (
        <Num r={usdR} label="Dollars taken out">
          {shortUsd(usd)}
        </Num>
        )
      </>
    ) : null;

  return (
    <>
      In the last {CHECK_WINDOW_HOURS} hours,{" "}
      {creator ? (
        <>
          the <GlossaryTerm id="wallet">wallet</GlossaryTerm> that{" "}
          <Num r={creatorR} label="Remover is the pool creator" className="face">
            created
          </Num>{" "}
          {pot} took out {amount}
          {dollars}
        </>
      ) : (
        <>
          a <GlossaryTerm id="wallet">wallet</GlossaryTerm> took out {amount} in {pot}
          {dollars}
        </>
      )}{" "}
      in one <GlossaryTerm id="transaction">transaction</GlossaryTerm>
      {creator && life !== null ? (
        <>
          ,{" "}
          <Num r={f!.potLifetime} label="Time from the pot's creation to the removal" className="face">
            {plainDuration(life)}
          </Num>{" "}
          after creating it
        </>
      ) : null}
      .
      {f && potAlmostEmpty(f) === true ? (
        <>
          {" "}
          <Num r={f.leftShare} label="Share of the pot still there" className="face">
            Almost nothing
          </Num>{" "}
          is left in that pot to sell into.
        </>
      ) : pc !== null ? (
        <>
          {" "}
          The price{" "}
          <Num r={f!.priceChange} label="Price change across the removal" className="face">
            {changeWords(pc)}
          </Num>
          .
        </>
      ) : null}
    </>
  );
}

function RemovalRow({ r }: { r: CheckRemoval }) {
  const share = fromEvidence(r.pack, "sharePct");
  const amount = fromEvidence(r.pack, "quoteRemoved");
  const usd = fromEvidence(r.pack, "quoteRemovedUsd");
  const at = fromEvidence(r.pack, "event.blockTimestamp");
  const verification = fromEvidence(r.pack, "verification.status");
  const usdN = n(usd?.value);
  const amountN = n(amount?.value);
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
            {usdN !== null ? (
              <>
                <span className="text-title font-bold">
                  <Num r={usd} voice="readout" label="Dollars taken out">
                    {shortUsd(usdN)}
                  </Num>
                </span>{" "}
                <span className="text-muted">taken out ·</span>{" "}
              </>
            ) : null}
            <span className="whitespace-nowrap">
              <Num r={share} label={`Share of the pot's ${r.quoteSymbol} taken`} /> <span className="text-muted">of the {r.quoteSymbol} side</span>
            </span>
            {amountN !== null ? (
              <>
                {" "}
                <span className="text-muted">·</span>{" "}
                <Num r={amount} label={`${r.quoteSymbol} taken out`}>
                  {shortAmount(amountN, r.quoteSymbol)}
                </Num>
              </>
            ) : null}
          </>
        ) : (
          <span className="text-muted">{r.note}</span>
        )}
        <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted">
          {r.severity ? <SeverityBadge severity={r.severity} className="text-caption!" /> : r.status === "verified" ? <NoAlertReason r={r} /> : null}
          {r.backfilled ? (
            <span className="face">
              <GlossaryTerm id="found-on-first-look">found on first look</GlossaryTerm>
            </span>
          ) : null}
          {r.disputed ? <span className="face uppercase tracking-[0.06em] text-warning">disputed</span> : null}
          <span>
            <span className="face">transfer ID</span> <Sig value={r.sig} label="Removal transaction" />
          </span>
        </span>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-small md:justify-end">
        {r.alerted ? (
          <Link href={`/alert/${r.sig}`} className="face link inline-flex items-center gap-1 font-semibold whitespace-nowrap" aria-label={`See what happened: the alert for transaction ${r.sig}`}>
            See what happened <ArrowRight size={12} />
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

/**
 * Why a confirmed removal did not alert, from its own evidence pack: no rule fired (and which line it stayed under,
 * with the policy threshold's receipt), or a rule fired but the quiet period held the alert back. Without those rows,
 * the general sentence.
 */
function NoAlertReason({ r }: { r: CheckRemoval }) {
  const sevRow = fromEvidence(r.pack, "finding.severity");
  const share = fromEvidence(r.pack, "sharePct");
  const usd = fromEvidence(r.pack, "quoteRemovedUsd");
  if (sevRow && typeof sevRow.value === "string" && sevRow.value) {
    return (
      <span className="face">
        No alert: a rule fired (
        <Num r={sevRow} className="face">
          {sevRow.value}
        </Num>
        ), but the same level had already alerted on this pot and wallet within the quiet period
      </span>
    );
  }
  if (sevRow && sevRow.value === null) {
    const sharePct = n(share?.value);
    const usdN = n(usd?.value);
    const minShare = policy.rules.R1.minSharePct;
    const minUsd = policy.rules.R1.minQuoteUsd;
    return (
      <span className="face">
        <Num r={sevRow} className="face">
          No alert: no rule fired
        </Num>
        {sharePct !== null && sharePct < minShare ? (
          <>
            {" "}
            (<Num r={share} /> taken is below the <PolicyNum v={pv("/rules/R1/minSharePct", "R1: minimum share of the pot's SOL side", "pct")} /> line)
          </>
        ) : usdN !== null && usdN < minUsd ? (
          <>
            {" "}
            (<Num r={usd} label="Dollars taken out" /> is below the <PolicyNum v={pv("/rules/R1/minQuoteUsd", "R1: minimum dollars taken out", "usd")} /> line)
          </>
        ) : null}
      </span>
    );
  }
  return <span className="face">No alert: below the published rules&rsquo; lines, or in the quiet period</span>;
}

function Status({ r, verification }: { r: CheckRemoval; verification: ReturnType<typeof fromEvidence> }) {
  if (r.status === "verified") {
    return (
      <span className="face inline-flex items-center gap-1.5 text-small font-semibold text-verified">
        <CheckMark size={13} />
        <Num r={verification} className="face text-verified" label="Confirmed on Solana">
          Confirmed on Solana
        </Num>
      </span>
    );
  }
  if (r.status === "pending") {
    return (
      <span className="face inline-flex items-center gap-1.5 text-small font-semibold text-muted">
        <DashMark size={13} /> Still being confirmed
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

/* ======================================================================
 * For developers and bots: the Blink, the JSON API, the Action spec.
 * ==================================================================== */

function Developers({ searchParams }: { searchParams: Search }) {
  return (
    <section aria-labelledby="bots-title" className="mt-14 border-t border-line pt-8">
      <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">Solana Action · JSON API</p>
      <h2 id="bots-title" className="face mt-2 text-h2 font-bold">
        For developers and bots
      </h2>
      <p className="mt-2 max-w-measure text-small text-muted">The same answer, for a trading bot or a wallet: a pre-trade guard as JSON, and as a Solana Action (a Blink). Every number points at its evidence row on the data branch.</p>
      <div className="mt-6 grid gap-x-14 gap-y-8 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="flex min-w-0 flex-col gap-8">
          <div>
            <h3 className="face text-title font-semibold">JSON, CORS open, no key</h3>
            <pre className="ledger mt-3 overflow-x-auto rounded-md border border-line bg-surface p-4 text-caption">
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
            <h3 className="face text-title font-semibold">As a Solana Action</h3>
            <dl className="mt-3 grid gap-px overflow-hidden rounded-md border border-line bg-line text-small">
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
            <p className="mt-3 max-w-measure text-small text-muted">
              Why it renders here: public Blink registries and unfurling services are paused, so links do not turn into cards on X today. The card on this page calls the Action exactly as a Blink client would, so you can see it work.
            </p>
          </div>
        </div>
        <div className="min-w-0">
          <Suspense fallback={<BlinkSkeleton />}>
            <BlinkFromParams searchParams={searchParams} />
          </Suspense>
        </div>
      </div>
    </section>
  );
}

async function BlinkFromParams({ searchParams }: { searchParams: Search }) {
  const mint = await mintOf(searchParams);
  return <BlinkPreview endpoint={ACTION_PATH} initialMint={mintProblem(mint) ? "" : mint} />;
}

function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 bg-surface p-3.5 sm:grid-cols-[6rem_1fr] sm:gap-4">
      <dt className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted sm:pt-0.5">{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}
