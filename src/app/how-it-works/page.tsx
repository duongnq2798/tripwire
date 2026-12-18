import type { Metadata } from "next";
import Link from "next/link";
import { cacheLife } from "next/cache";
import type { ReactNode } from "react";
import type { AlertFile } from "../../../agent/types";
import { QUIET_RESCAN_HOURS, QUIET_RESCAN_MAX_HOURS } from "../../../agent/remove-gate";
import { GlossaryTerm } from "@/components/glossary-term";
import { ArrowRight, CrossMark } from "@/components/icons";
import { Num } from "@/components/receipt";
import { FactChips, NotProof, StoryStrip, coinName } from "@/components/story";
import { UntrustedText } from "@/components/untrusted-text";
import { getAftermath, getAlert, getUniverse, listAlerts } from "@/lib/data";
import { alertFacts, type AlertFacts } from "@/lib/facts";
import { computed, type Receipt } from "@/lib/receipts";
import { PotDrawing } from "./pot-drawing";

export const metadata: Metadata = {
  title: "How it works",
  description:
    "Tripwire in 60 seconds, no crypto knowledge needed: what a trading pot is, what happens when its money is taken out, and what Tripwire does about it every 15 minutes. Data by CoinGecko API.",
};

/**
 * The worked example: the PQC alert of 3 Dec (its pot's creator took out essentially all of it 35 minutes after
 * creating it). Pinned so the page and the demo video tell the same story; when it is not in the index, the newest
 * alert whose remover created the pot is used, then the newest alert.
 */
const EXAMPLE_SIG = "3pStjWTkGKgccCy24ZnbGzdiTwNiiTWuhUTL1w3wVpx9G6r4isbQ2qkLk4Wte8SHgy6qSQboFBbHUh6LD2t1MpKT";

interface Example {
  alert: AlertFile;
  facts: AlertFacts;
}

async function loadExample(): Promise<Example | null> {
  try {
    const idx = await listAlerts();
    const pick = async (sig: string): Promise<Example | null> => {
      const alert = await getAlert(sig);
      if (!alert) return null;
      const after = await Promise.all([getAftermath(sig, "1h").catch(() => null), getAftermath(sig, "24h").catch(() => null)]);
      return { alert, facts: alertFacts(alert, { aftermath: after }) };
    };
    if (idx.items.some((a) => a.id === EXAMPLE_SIG)) {
      const ex = await pick(EXAMPLE_SIG);
      if (ex) return ex;
    }
    for (const a of idx.items.slice(0, 12)) {
      const ex = await pick(a.id);
      if (ex?.facts.creatorIsRemover?.value === true) return ex;
    }
    return idx.items[0] ? await pick(idx.items[0].id) : null;
  } catch {
    return null;
  }
}

async function loadUniverse(): Promise<{ busiest: Receipt; kept: Receipt | null } | null> {
  try {
    const u = await getUniverse();
    if (!u) return null;
    const busiest = u.pools.filter((p) => p.inclusion.some((x) => x.kind === "megafilter")).length;
    const kept = u.pools.filter((p) => !p.inclusion.some((x) => x.kind === "megafilter") && p.inclusion.some((x) => x.kind === "open-case")).length;
    return {
      busiest: computed({ id: "hiw-universe", label: "Pots Tripwire watches from CoinGecko's list of the busiest pools (by 24-hour trading)", value: busiest, unit: "count", formula: 'pools in state/universe.json with an inclusion of kind "megafilter", written by the latest run', inputs: [] }),
      kept: kept ? computed({ id: "hiw-kept", label: "Pots kept on watch only because money left them (open follow-up)", value: kept, unit: "count", formula: 'pools in state/universe.json with an "open-case" inclusion and no "megafilter" inclusion', inputs: [] }) : null,
    };
  } catch {
    return null;
  }
}

// Navigations into this page wait for the server (its cached render has a 5 min stale time, like /policy).
export const instant = false;

const quietRescan = computed({ id: "quiet-rescan-hours", label: "Hours after which a kept-on-watch pot whose balances did not change is read from CoinGecko again when the run has calls to spare", value: QUIET_RESCAN_HOURS, unit: "count", formula: "QUIET_RESCAN_HOURS in agent/remove-gate.ts", inputs: [] });
const quietRescanMax = computed({ id: "quiet-rescan-max-hours", label: "Hours after which a kept-on-watch pot is read from CoinGecko in any case, even when its balances did not change", value: QUIET_RESCAN_MAX_HOURS, unit: "count", formula: "QUIET_RESCAN_MAX_HOURS in agent/remove-gate.ts", inputs: [] });

export default async function HowItWorksPage() {
  "use cache";
  cacheLife({ stale: 300, revalidate: 900, expire: 86_400 });
  const [ex, universe] = await Promise.all([loadExample(), loadUniverse()]);

  return (
    <main className="mx-auto w-full max-w-frame px-4 pb-16 sm:px-6">
      {/* 1. The analogy: the pot, and the moment it is emptied. */}
      <section aria-labelledby="hiw-title" className="grid items-start gap-x-14 gap-y-8 pt-8 pb-12 sm:pt-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,32rem)] lg:pt-14">
        <div className="flex flex-col gap-5">
          <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">How it works · in about a minute</p>
          <h1 id="hiw-title" className="face text-h1 font-bold">
            Every new <GlossaryTerm id="coin">coin</GlossaryTerm> trades against a <GlossaryTerm id="pool">pot</GlossaryTerm> of money. Tripwire watches for the moment it&nbsp;is&nbsp;emptied.
          </h1>
          <p className="max-w-measure text-lead">
            Anyone can create a coin on Solana in minutes. To make it tradable, its creator sets up a shared pot: the coin on one side, <GlossaryTerm id="sol">SOL</GlossaryTerm> (Solana&rsquo;s own currency) on the other. Buyers put SOL in; sellers are paid SOL out.
          </p>
          <p className="max-w-measure text-lead">
            It works like the cash drawer of a currency-exchange counter. Whoever filled the drawer can empty it. Then the coin is still in people&rsquo;s hands, but there is almost nothing left in the pot to pay anyone who sells it.
          </p>
        </div>
        <PotDrawing />
      </section>

      {/* 2. What Tripwire does. */}
      <section aria-labelledby="does-title" className="border-t border-line pt-8">
        <h2 id="does-title" className="face text-h2 font-bold">
          What Tripwire does, every 15 minutes
        </h2>
        <p className="human mt-2 max-w-measure text-muted">A program that runs on its own on a schedule, with no one pressing a button. Not real-time: a removal shows up after the next run.</p>
        <ol className="mt-6 grid gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
          <Step n="1" verb="Reads">
            CoinGecko&rsquo;s record of money put into and taken out of the{" "}
            {universe ? (
              <>
                <Num r={universe.busiest} />{" "}
              </>
            ) : null}
            busiest pots on two Solana <GlossaryTerm id="exchanges">exchanges</GlossaryTerm>, PumpSwap and Meteora
            {universe?.kept ? (
              <>
                , plus <Num r={universe.kept} /> kept on watch after money left them. A kept pot is read from CoinGecko again only when its balances on Solana changed, or after{" "}
                <Num r={quietRescan} /> to <Num r={quietRescanMax} /> hours
              </>
            ) : null}
            .
          </Step>
          <Step n="2" verb="Checks">
            Each removal against the <GlossaryTerm id="transaction">transfer</GlossaryTerm> itself on Solana&rsquo;s public ledger. If the two do not match, there is no alert.
          </Step>
          <Step n="3" verb="Decides">
            With <Link href="/policy" className="link">published rules</Link>, the same on every run: how much of the pot left sets the <GlossaryTerm id="levels">level</GlossaryTerm>, and the
            same wallet taking more, or selling the coin soon after, raises it.
          </Step>
          <Step n="4" verb="Posts">
            An alert with a <GlossaryTerm id="receipt">receipt</GlossaryTerm> for every number. The rules decide; an <GlossaryTerm id="ai-wording">AI model</GlossaryTerm> only words
            some alerts, and every number in its text is locked to a receipt (if it changes one, the plain template is posted instead). Tap any underlined number to see
            where it came from.
          </Step>
        </ol>
      </section>

      {/* 3. A real example (facts first, the caveat after them). */}
      <section aria-labelledby="example-title" className="mt-12 border-t border-line pt-8">
        <h2 id="example-title" className="face text-h2 font-bold">
          A real one
        </h2>
        {ex ? (
          <>
            <p className="mt-2 max-w-measure text-small text-muted">
              Caught by Tripwire on Solana. The coin&rsquo;s name, <UntrustedText value={coinName(ex.alert)} max={24} />, is whatever its creator typed: anyone can name a coin anything.
            </p>
            <StoryStrip alert={ex.alert} facts={ex.facts} className="mt-6" />
            <div className="mt-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-4 border-t border-line pt-5">
              <FactChips facts={ex.facts} />
              <Link href={`/alert/${ex.alert.id}`} className="press face inline-flex min-h-11 items-center gap-2 rounded-pill bg-ink px-5 text-small font-semibold text-on-ink">
                See what happened, with the proof <ArrowRight size={13} />
              </Link>
            </div>
          </>
        ) : (
          <div className="mt-6 rounded-md border border-dashed border-line-strong p-5">
            <p className="face font-semibold">The example could not be read right now</p>
            <p className="mt-1 text-small text-muted">The data branch did not answer. Every alert is listed on the home page.</p>
          </div>
        )}
      </section>

      {/* 4. What it does not do. */}
      <section aria-labelledby="not-title" className="mt-12 border-t border-line pt-8">
        <h2 id="not-title" className="face text-h2 font-bold">
          What Tripwire does not do
        </h2>
        <ul className="mt-6 grid gap-x-10 gap-y-5 md:grid-cols-2">
          <Not title="It does not say why.">
            <NotProof className="mt-1" />
          </Not>
          <Not title="It is not real-time.">
            It checks every 15 minutes, and CoinGecko needs a little time to list a removal. How long it really takes is measured on{" "}
            <Link href="/runs" className="link">
              Runs
            </Link>
            .
          </Not>
          <Not title="It does not watch every coin.">
            Only the busiest pots on two exchanges. No record does NOT mean a coin is safe.{" "}
            <Link href="/limits" className="link">
              What it cannot see
            </Link>
            .
          </Not>
          <Not title="It gives no financial advice.">
            It shows what a transfer did, with the proof. It never tells anyone to buy or sell, and a <GlossaryTerm id="wallet">wallet</GlossaryTerm> address says nothing about who is behind it.
          </Not>
        </ul>
      </section>

      {/* 5. Where to go next. */}
      <nav aria-label="Next" className="mt-12 grid gap-3 sm:grid-cols-3">
        <Card href="/check" title="Is my coin in here?" body="Paste a coin's ID and get a one-sentence answer from Tripwire's records." />
        <Card href="/glossary" title="The words, in plain English" body="Pot, SOL, wallet, transfer ID and the rest: one line each." />
        <Card href="/" title="Every alert so far" body="Newest first, with RSS and JSON feeds to follow them." />
      </nav>
    </main>
  );
}

function Step({ n, verb, children }: { n: string; verb: string; children: ReactNode }) {
  return (
    <li className="flex flex-col gap-2 bg-surface p-4 sm:p-5">
      <span className="flex items-center gap-2.5">
        <span className="ledger grid size-6 place-items-center rounded-pill border border-line-strong text-caption" aria-hidden="true">
          {n}
        </span>
        <span className="face text-title font-semibold">{verb}</span>
      </span>
      <span className="text-body">{children}</span>
    </li>
  );
}

function Not({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <CrossMark size={14} className="mt-1.5 shrink-0 text-muted" />
      <div className="min-w-0">
        <p className="face font-semibold">{title}</p>
        <div className="mt-0.5 max-w-measure text-body text-muted">{children}</div>
      </div>
    </li>
  );
}

function Card({ href, title, body }: { href: string; title: string; body: string }) {
  return (
    <Link href={href} className="press group rounded-md border border-line-strong bg-surface p-4 hover:border-ink">
      <span className="face flex items-center justify-between font-semibold">
        {title} <ArrowRight size={13} className="text-muted group-hover:text-ink" />
      </span>
      <span className="mt-1 block text-small text-muted">{body}</span>
    </Link>
  );
}
