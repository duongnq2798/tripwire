import Link from "next/link";
import { cacheLife } from "next/cache";
import type { ReactNode } from "react";
import policy from "../../agent/policy/policy.v1.json";
import type { AlertFile, RunFile } from "../../agent/types";
import { Sig } from "@/components/address";
import { GlossaryTerm } from "@/components/glossary-term";
import { HeartbeatStrip } from "@/components/heartbeat";
import { CheckTicker } from "@/components/home/check-ticker";
import { PotsChart, type PotLabel, type PotLine } from "@/components/home/pots-chart";
import { ArrowRight, CheckMark } from "@/components/icons";
import { Num } from "@/components/receipt";
import { SeverityBadge } from "@/components/severity-badge";
import { BigNumber, FactChips, NotProof, RelativeTime, StoryStrip, coinName } from "@/components/story";
import { Tripline } from "@/components/tripline";
import { tripDrawPlan } from "@/components/tripline-geometry";
import { TripDrawStart, TriplineDraw } from "@/components/trip-draw";
import { UntrustedText } from "@/components/untrusted-text";
import { VerifyTripline } from "@/components/verify-tripline";
import { alertView, DEX_LABEL, type AlertView } from "@/lib/alert-view";
import { getAftermath, getAlert, getRun, getUniverse, listAlerts, listRuns, publicDataBase, type AlertIndexEntry, type RunIndexEntry } from "@/lib/data";
import { alertFacts, plainDuration, potAlmostEmpty, shortAmount, shortUsd, type AlertFacts } from "@/lib/facts";
import { buildHeartbeat, quantiles, type Heartbeat } from "@/lib/heartbeat";
import { computed, formatDuration, fromRecord, type Receipt } from "@/lib/receipts";
import { runHealth } from "@/lib/health";
import { plainReason } from "@/lib/run-reasons";
import { utcDateTime, utcTime } from "@/lib/time";
import { runHref } from "@/lib/run-slot";
import { countOf, plural } from "@/lib/text";
import { AnchorSentence } from "@/components/anchor-sentence";
import { clock, DEMO, spokenLength } from "@/lib/demo";
import { runsForStrip, stripRun } from "@/lib/check-strip";

const DAY = 86_400_000;
/** The feed covers the last 24 hours; with fewer removals than this in that window it shows the newest ones instead. */
const FEED_MIN = 20;
/** At most this many alert files are read for one render (the 24-hour feed and its counts). */
const LOAD_CAP = 150;
/** Full rows per feed group, biggest first; the rest of the group is a compact list behind a disclosure. */
const GROUP_ROWS = 10;
/** Receipt inputs listed per count (the formula names every source; the list is for spot checks). */
const MAX_INPUTS = 60;
/** "Emptied": a single removal at or above R2's single-transaction share (policy v1). */
const EMPTIED_PCT = policy.rules.R2.singleTxSharePct;

interface Item {
  entry: AlertIndexEntry;
  file: AlertFile;
  facts: AlertFacts;
}

type Loaded =
  | {
      ok: true;
      nowMs: number;
      hb: Heartbeat;
      runs: RunIndexEntry[];
      lastRun: RunFile | null;
      totalAlerts: number;
      /** Newest live (not backfilled) alert, else the newest; its facts include the aftermath readings. */
      hero: { v: AlertView; facts: AlertFacts } | null;
      feed: Item[];
      feedScope: "24h" | "newest";
      /** Removals in the 24-hour window (index), and the loaded files among them. */
      window24: AlertIndexEntry[];
      loaded: Map<string, Item>;
      pots: PotLine[];
      armedAtMs: number | null;
      armed: Receipt | null;
      /** Watch list makeup (state/universe.json): pools from CoinGecko's busiest list, and pools kept only for an open follow-up. */
      busiest: Set<string>;
      keptOnly: number;
      /** True when the hero is the newest alert whose pot was emptied rather than the newest alert. */
      heroIsNewestEmptied: boolean;
    }
  | { ok: false; nowMs: number; error: string };

async function load(): Promise<Loaded> {
  const nowMs = Date.now();
  try {
    const [runs, alerts, universe] = await Promise.all([listRuns(), listAlerts(), getUniverse()]);
    const hb = buildHeartbeat(runs.items, nowMs);
    const lastRun = hb.lastRun ? await getRun(hb.lastRun.slot) : null;
    const from = nowMs - DAY;
    const inWindow = (a: AlertIndexEntry) => {
      const t = Date.parse(a.eventAt);
      return t >= from && t <= nowMs;
    };
    const window24 = alerts.items.filter(inWindow);
    const feedScope: "24h" | "newest" = window24.length >= FEED_MIN ? "24h" : "newest";
    const feedEntries = (feedScope === "24h" ? window24 : alerts.items.slice(0, FEED_MIN)).slice(0, LOAD_CAP);
    const byEvent = [...alerts.items].sort((a, b) => Date.parse(b.eventAt) - Date.parse(a.eventAt));
    const newestLive = byEvent.find((a) => !a.backfilled) ?? byEvent[0] ?? null;

    const want = new Map<string, AlertIndexEntry>();
    for (const e of feedEntries) want.set(e.id, e);
    if (newestLive) want.set(newestLive.id, newestLive);
    const files = await Promise.all([...want.values()].map(async (e) => ({ e, file: await getAlert(e.id) })));
    const loaded = new Map<string, Item>();
    for (const { e, file } of files) if (file) loaded.set(e.id, { entry: e, file, facts: alertFacts(file) });
    // The hero tells the story the headline tells: the newest live alert whose pot was left almost empty (by the
    // alert's own reading). Without one, the newest live alert, told as it is (StoryStrip says how much is left).
    const emptiedLive = byEvent.find((a) => !a.backfilled && loaded.has(a.id) && potAlmostEmpty(loaded.get(a.id)!.facts) === true) ?? null;
    const heroEntry = emptiedLive ?? newestLive;
    const heroIsNewestEmptied = !!emptiedLive && !!newestLive && emptiedLive.id !== newestLive.id;

    let hero: Extract<Loaded, { ok: true }>["hero"] = null;
    const heroItem = heroEntry ? loaded.get(heroEntry.id) : undefined;
    if (heroItem) {
      const [a1, a24] = await Promise.all([getAftermath(heroItem.file.id, "1h"), getAftermath(heroItem.file.id, "24h")]);
      hero = { v: alertView(heroItem.file), facts: alertFacts(heroItem.file, { aftermath: [a1, a24] }) };
    }
    const feed = feedEntries.map((e) => loaded.get(e.id)).filter((x): x is Item => !!x);

    // Pots: every watched pool (universe order), plus alerted pools in the window that left the universe.
    const names = new Map<string, string | null>();
    for (const p of universe?.pools ?? []) names.set(p.address, p.name ?? null);
    for (const it of loaded.values()) if (!names.get(it.file.pool.address)) names.set(it.file.pool.address, coinName(it.file));
    const byPool = new Map<string, AlertIndexEntry[]>();
    for (const a of window24) byPool.set(a.pool, [...(byPool.get(a.pool) ?? []), a]);
    const order = (universe?.pools ?? []).map((p) => p.address);
    for (const k of byPool.keys()) if (!order.includes(k)) order.push(k);
    const pots: PotLine[] = order.map((k) => {
      const evs = byPool.get(k) ?? [];
      const biggest = [...evs].sort((a, b) => (b.sharePct ?? 0) - (a.sharePct ?? 0))[0];
      return {
        key: k,
        name: names.get(k) ?? null,
        href: biggest ? `/alert/${biggest.id}` : null,
        events: evs.map((a) => ({ id: a.id, atMs: Date.parse(a.eventAt), sharePct: a.sharePct })),
      };
    });
    const first = runs.items[0] ?? null;
    const armedAtMs = first?.startedAt ? Date.parse(first.startedAt) : null;
    const armed = first?.startedAt ? fromRecord({ ref: first.ref, pointer: "/startedAt", label: "Tripwire's first check started at", value: first.startedAt, unit: "iso", recordHash: first.hash }) : null;
    const busiest = new Set((universe?.pools ?? []).filter((p) => p.inclusion.some((x) => x.kind === "megafilter")).map((p) => p.address));
    const keptOnly = (universe?.pools ?? []).filter((p) => !p.inclusion.some((x) => x.kind === "megafilter") && p.inclusion.some((x) => x.kind === "open-case")).length;
    return { ok: true, nowMs, hb, runs: runs.items, lastRun, totalAlerts: alerts.items.length, hero, feed, feedScope, window24, loaded, pots, armedAtMs, armed, busiest, keptOnly, heroIsNewestEmptied };
  } catch (e) {
    return { ok: false, nowMs, error: e instanceof Error ? e.message.replace(/https?:\/\/\S+/g, "<url>") : "unknown error" };
  }
}

// Navigations into this page wait for the server. Its cached render has a 5 min stale time, which Next keeps
// out of the shared App Shell (only 5 min or more qualifies), so instant-navigation validation would flag it
// in dev. Blocking is the intended behaviour: the page is a summary of fresh data.
export const instant = false;

const num = (r: Receipt | null | undefined): number | null => (r && typeof r.value === "number" && Number.isFinite(r.value) ? r.value : null);

export default async function Home() {
  "use cache";
  cacheLife({ stale: 300, revalidate: 900, expire: 86_400 });
  const d = await load();
  const dataBase = publicDataBase();

  const potsWatched =
    d.ok && d.lastRun && d.hb.lastRun
      ? fromRecord({ ref: d.hb.lastRun.ref, pointer: "/pools/universeSize", label: "Pots watched in the last check", value: d.lastRun.pools.universeSize, unit: "count", recordHash: d.lastRun.hash })
      : null;
  const quietN = d.ok && d.lastRun ? (d.lastRun.pools.quiet?.length ?? 0) : 0;
  const scannedR =
    d.ok && d.lastRun && d.hb.lastRun && (d.lastRun.pools.scanned < d.lastRun.pools.universeSize || quietN > 0)
      ? fromRecord({ ref: d.hb.lastRun.ref, pointer: "/pools/scanned", label: "Pots read from CoinGecko in the last check", value: d.lastRun.pools.scanned, unit: "count", recordHash: d.lastRun.hash })
      : null;
  const quietR =
    d.ok && d.lastRun && d.hb.lastRun && quietN > 0
      ? computed({ id: "last-quiet", label: "Kept-on-watch pots whose Solana balances matched a confirmed earlier reading (not read from CoinGecko this time)", value: quietN, unit: "count", formula: `length of /pools/quiet in ${d.hb.lastRun.ref}`, inputs: [fromRecord({ ref: d.hb.lastRun.ref, pointer: "/pools/universeSize", label: "Pots watched in the last check", value: d.lastRun.pools.universeSize, unit: "count", recordHash: d.lastRun.hash })] })
      : null;
  const restLeft = d.ok && d.lastRun ? d.lastRun.pools.scanned + quietN < d.lastRun.pools.universeSize : false;
  const busiestR = d.ok && d.busiest.size ? computed({ id: "watch-busiest", label: "Pots Tripwire watches from CoinGecko's list of the busiest pools", value: d.busiest.size, unit: "count", formula: 'pools in state/universe.json with an inclusion of kind "megafilter" (CoinGecko\'s busiest PumpSwap and Meteora DAMM v2 pools by 24 h volume)', inputs: [] }) : null;
  const keptR = d.ok && d.keptOnly ? computed({ id: "watch-kept", label: "Pots kept on watch only because money left them (open follow-up)", value: d.keptOnly, unit: "count", formula: 'pools in state/universe.json with an "open-case" inclusion and no "megafilter" inclusion', inputs: [] }) : null;

  return (
    <main className="mx-auto w-full max-w-frame px-4 pb-16 sm:px-6">
      {/* 1. Hero: the consequence, then the newest catch as a story, its card with the proof, the neutral sentence, the lookup. */}
      {d.ok ? <Checks d={d} dataBase={dataBase} /> : null}

      <section aria-labelledby="hero-title" className="grid gap-x-14 gap-y-8 pt-6 pb-12 sm:pt-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,29rem)] lg:pt-12">
        {/* Phones read: headline, the sentence, the newest catch (its line draws in), then the rest. */}
        <div className="flex flex-col gap-4 lg:col-start-1 lg:row-start-1">
          <h1 id="hero-title" className="face text-[clamp(1.875rem,1.45rem+1.9vw,3rem)] leading-[1.06] font-bold tracking-[-0.02em] [text-wrap:balance]">
            When the money behind a new <GlossaryTerm id="coin">coin</GlossaryTerm> is pulled out, people holding it are left with almost nothing to sell into.
          </h1>
          <p className="face max-w-measure text-lead [text-wrap:pretty]">
            Tripwire watches {busiestR ? <><Num r={busiestR} /> of the</> : "the"} busiest Solana trading <GlossaryTerm id="pool">pots</GlossaryTerm>
            {keptR ? (
              <>
                , plus <Num r={keptR} /> kept on watch after money left them
              </>
            ) : null}
            . Every 15&nbsp;minutes (not real-time) it checks them for withdrawals and shows the proof.
            {scannedR && potsWatched ? (
              <>
                {" "}
                <span className="text-muted">
                  The last check read <Num r={scannedR} /> of the <Num r={potsWatched} />
                  {quietR ? (
                    <>
                      {" "}from CoinGecko; for <Num r={quietR} /> more, kept on watch, the balances on Solana were exactly what an earlier, double-checked reading showed, so they were not read from CoinGecko this time
                    </>
                  ) : (
                    " within its CoinGecko call allowance"
                  )}
                  {restLeft ? "; the rest go first in the next one." : "."}
                </span>
              </>
            ) : null}
          </p>
        </div>

        {d.ok ? (
          <div className="flex flex-col gap-4 lg:col-start-2 lg:row-span-4 lg:row-start-1">
            <LatestTrip hero={d.hero} nowMs={d.nowMs} dataBase={dataBase} emptiedLabel={d.heroIsNewestEmptied} />
            {d.hero ? <NotProof className="text-small" /> : null}
          </div>
        ) : null}

        <div className="flex flex-col gap-4 lg:col-start-1 lg:row-start-2 lg:-mt-4">
          <p className="face max-w-measure text-small text-muted [text-wrap:pretty]">
            A <GlossaryTerm id="agent">program that runs on its own</GlossaryTerm>, with no one pressing a button. It watches pots on two Solana{" "}
            <GlossaryTerm id="exchanges">exchanges</GlossaryTerm> (PumpSwap, Meteora), using CoinGecko data. Fixed public rules decide every alert; an{" "}
            <GlossaryTerm id="ai-wording">AI model</GlossaryTerm> only words some of them, and every number in its text is locked to a receipt (if it changes one, the plain
            template is posted instead).{" "}
            <span className="text-ink">For experts:</span> when liquidity leaves a new Solana token&rsquo;s pool, this line trips.
          </p>
          <p className="face text-small">
            <a href="#demo" className="whitespace-nowrap underline underline-offset-2">
              <span aria-hidden="true">{"▶︎"} </span>Watch the demo
            </a>{" "}
            <span className="whitespace-nowrap font-mono text-caption text-muted">{clock(DEMO.seconds)}</span>
          </p>
        </div>

        {d.ok && d.hero ? (
          <div className="lg:col-start-1 lg:row-start-3">
            <h2 className="face text-small font-semibold uppercase tracking-[0.08em] text-muted">
              {d.hero.v.alert.backfilled ? "The newest removal on record" : d.heroIsNewestEmptied ? "The newest catch that emptied a pot" : "The newest catch"}, step by step
            </h2>
            <StoryStrip alert={d.hero.v.alert} facts={d.hero.facts} className="mt-4" />
          </div>
        ) : null}

        <div className="lg:col-start-1 lg:row-start-4">
          <CheckBox potsWatched={potsWatched} />
        </div>
      </section>

      <DemoVideo />

      {d.ok ? <HowCommon d={d} /> : <Unreachable error={d.error} />}

      {d.ok ? <Feed d={d} /> : null}

      {d.ok ? <StatusBand d={d} /> : null}

      <GetAlerts />

      <nav aria-label="More" className="mt-14 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <NextCard href="/policy" title="The rules" body="The fixed public rules that turn a checked withdrawal into an alert, with their thresholds." />
        <NextCard href="/limits" title="What it cannot see" body="Two exchanges only, every 15 minutes not real-time, and no guessing at motives." />
        <NextCard href="/glossary" title="The words, in plain English" body="Pot, wallet, SOL, transfer ID: every term on this site, with an everyday comparison." />
        <NextCard href="/runs" title="Every check" body="Each scheduled check: when it ran, what it read, what it found, and its fingerprint." />
      </nav>
    </main>
  );
}

/* ======================================================================
 * Hero: the newest catch, dollars first, with Verify
 * ==================================================================== */

function LatestTrip({ hero, nowMs, dataBase, emptiedLabel }: { hero: Extract<Loaded, { ok: true }>["hero"]; nowMs: number; dataBase: string; emptiedLabel: boolean }) {
  if (!hero) {
    return (
      <div className="flex flex-col justify-center rounded-md border border-dashed border-line-strong bg-surface p-6">
        <Tripline events={[]} window={{ fromMs: nowMs - DAY, toMs: nowMs }} height={56} marks={false} />
        <h2 className="face mt-4 text-title font-semibold">No withdrawals caught yet</h2>
        <p className="mt-1 text-small text-muted">The line stays taut until money leaves a watched pot. &ldquo;Is it running?&rdquo; below shows the checks are happening.</p>
      </div>
    );
  }
  const { v, facts: f } = hero;
  // The line starts when the pot was created (when that is on record and recent), so its whole life is in view.
  const created = typeof f.poolCreatedAt?.value === "string" ? Date.parse(f.poolCreatedAt.value) : NaN;
  const fromCreated = Number.isFinite(created) && created < v.eventMs && nowMs - created < 2 * DAY;
  const fromMs = fromCreated ? created - Math.max(60_000, (nowMs - created) * 0.04) : nowMs - Math.max(90 * 60_000, (nowMs - v.eventMs) * 1.6);
  const w = { fromMs, toMs: nowMs };
  const line = (stroke: "recorded" | "solid" | "mismatch") => (
    <Tripline events={[v.event]} window={w} height={88} stroke={stroke} weight={stroke === "solid" ? 2.5 : 2} className="sm:h-[112px]!" />
  );
  // On first view the recorded line draws itself: taut from the left, then it trips at the removal (same geometry).
  const plan = tripDrawPlan([v.event], w, 88);
  return (
    <>
    <article
      id="latest-trip"
      suppressHydrationWarning
      aria-label={v.alert.backfilled ? "Newest removal on record" : emptiedLabel ? "Newest emptied pot" : "Newest catch"}
      className="rounded-md border border-line-strong bg-surface p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SeverityBadge severity={v.alert.severity} />
        <span className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">
          {v.alert.backfilled ? <GlossaryTerm id="found-on-first-look">Found on first look</GlossaryTerm> : emptiedLabel ? "Newest emptied pot" : "Newest catch"} ·{" "}
          <RelativeTime r={f.removedAt} nowMs={nowMs} label="Removal time" className="normal-case tracking-normal" />
        </span>
      </div>
      <BigNumber facts={f} as="h2" className={`mt-4 [&>:first-child]:text-[clamp(2rem,1.6rem+1.6vw,2.75rem)] [&>:first-child]:leading-[1.02] ${plan ? "trip-settle" : ""}`} />
      <p className="face mt-2 text-small text-muted">
        <UntrustedText value={coinName(v.alert)} max={28} className="text-ink" /> on {DEX_LABEL[v.alert.pool.dex]}
      </p>
      <FactChips facts={f} className="mt-3" />

      <div className="mt-5">
        <VerifyTripline
          dataBase={dataBase}
          alertId={v.id}
          recorded={plan ? <TriplineDraw plan={plan} event={v.event} height={88} className="sm:h-[112px]!" /> : line("recorded")}
          solid={line("solid")}
          mismatchLine={line("mismatch")}
          axis={
            <div className="ledger mt-1.5 flex justify-between text-[0.6875rem] text-muted">
              {fromCreated ? (
                <span>
                  pot created{" "}
                  <Num r={f.poolCreatedAt} label="Pool created at" className="text-muted">
                    {utcTime(created)}
                  </Num>
                </span>
              ) : (
                <span aria-hidden="true">{utcTime(w.fromMs)}</span>
              )}
              <span aria-hidden="true">now, {utcTime(nowMs)}</span>
            </div>
          }
        />
      </div>

      <div className="mt-4 flex flex-col gap-3 border-t border-line pt-4 text-small">
        <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1 text-verified">
          <CheckMark />
          <span className="face">This withdrawal is</span>
          <Num r={v.verification} className="face text-verified">
            confirmed
          </Num>
          <span className="face">on Solana&rsquo;s public ledger</span>
          <span className="text-muted">
            · <GlossaryTerm id="transaction">transfer ID</GlossaryTerm> <Sig value={v.id} label="Removal transaction" />
          </span>
        </span>
        <Link
          href={`/alert/${v.id}`}
          className="press face inline-flex min-h-11 w-fit items-center gap-2 rounded-pill border border-ink px-5 font-semibold hover:bg-ink hover:text-on-ink"
        >
          See what happened <ArrowRight size={12} />
        </Link>
      </div>
    </article>
    {plan ? <TripDrawStart targetId="latest-trip" /> : null}
    </>
  );
}

/**
 * The checks strip above the hero: the latest scheduled checks as their run files state them (each slot links to its
 * run page, where every number has its receipt), and the countdown to the next scheduled slot
 * (src/components/home/check-ticker.tsx).
 */
function Checks({ d, dataBase }: { d: Extract<Loaded, { ok: true }>; dataBase: string }) {
  const since = d.hb.scheduleStart ?? d.hb.firstSlot;
  return <CheckTicker dataBase={dataBase} runs={runsForStrip(d.runs.map(stripRun), d.nowMs)} since={since} renderedAtMs={d.nowMs} className="pt-4 sm:pt-6" />;
}

/** "Is my coin in here?": a plain form to /check (works without JS). */
/* The narrated demo: a recording of the live site on 4 Dec 2026. Loads nothing until pressed (preload none). */
function DemoVideo() {
  return (
    <section id="demo" aria-labelledby="demo-title" className="mb-14 border-t border-line pt-8">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 id="demo-title" className="face text-h2 font-bold">
          Watch the demo
        </h2>
        <p className="whitespace-nowrap font-mono text-small text-muted">{clock(DEMO.seconds)} · narrated, with captions</p>
      </div>
      <p className="face mt-3 max-w-measure text-small text-muted [text-wrap:pretty]">
        A recording of this site on 4 Dec 2026: one live alert from that morning, the receipt behind each number, a check&rsquo;s fingerprint compared with its
        Solana memo in your browser, and the Check page for a coin you hold. Also on{" "}
        <a href={DEMO.youtube} className="underline underline-offset-2">
          YouTube
        </a>
        .
      </p>
      <div className="mt-6 overflow-hidden rounded-md border border-line bg-ink">
        <video
          controls
          preload="none"
          playsInline
          poster={DEMO.poster}
          src={DEMO.src}
          width={DEMO.width}
          height={DEMO.height}
          aria-label={`Tripwire demo video, ${spokenLength(DEMO.seconds)}`}
          className="block aspect-video h-auto w-full"
        >
          Your browser can&apos;t play this video. <a href={DEMO.src}>Download the demo (MP4)</a>.
        </video>
      </div>
    </section>
  );
}

function CheckBox({ potsWatched }: { potsWatched: Receipt | null }) {
  return (
    <section aria-labelledby="mycoin-title" className="rounded-md border border-line-strong bg-surface-2 p-5 sm:p-6">
      <h2 id="mycoin-title" className="face text-title font-bold">
        Is my coin in here?
      </h2>
      <p className="face mt-1 max-w-measure text-body">Before you buy, paste the coin here. You see at once whether money left its pots in the last 24 hours.</p>
      <form action="/check" method="get" className="mt-4 flex flex-col gap-2 sm:flex-row">
        <label htmlFor="home-mint" className="sr-only-text">
          The coin&rsquo;s ID (its mint address)
        </label>
        <input
          id="home-mint"
          name="mint"
          type="text"
          required
          autoComplete="off"
          spellCheck={false}
          inputMode="text"
          placeholder="Paste the coin's ID"
          className="ledger min-h-11 min-w-0 flex-1 rounded-pill border border-line-strong bg-surface px-4 text-small placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
        />
        <button type="submit" className="press face min-h-11 rounded-pill bg-ink px-6 text-small font-semibold text-on-ink hover:opacity-90">
          Check
        </button>
      </form>
      <p className="face mt-3 text-caption text-muted">
        In Phantom: tap the coin, then copy its address (the coin&rsquo;s <GlossaryTerm id="mint">ID</GlossaryTerm>). Read-only: nothing to sign, nothing to connect. No record does NOT mean the
        coin is safe: we only watch {potsWatched ? <><Num r={potsWatched} /> pots</> : "the busiest pots"}.
      </p>
    </section>
  );
}

/* ======================================================================
 * How common is this? Every watched pot, last 24 hours
 * ==================================================================== */

function HowCommon({ d }: { d: Extract<Loaded, { ok: true }> }) {
  const w = { fromMs: d.nowMs - DAY, toMs: d.nowMs };
  const trippedPools = new Set(d.window24.map((a) => a.pool));
  const emptiedEntries = d.window24.filter((a) => (a.sharePct ?? 0) >= EMPTIED_PCT);
  const emptiedPools = new Set(emptiedEntries.map((a) => a.pool));
  const emptiedBusiest = [...emptiedPools].filter((p) => d.busiest.has(p));
  const emptiedElsewhere = emptiedPools.size - emptiedBusiest.length;
  const shareInputs = emptiedEntries
    .map((a) => d.loaded.get(a.id)?.facts.share ?? null)
    .filter((r): r is Receipt => !!r)
    .slice(0, MAX_INPUTS);
  const emptiedR = computed({
    id: "pots-emptied-24h",
    label: "Pots emptied in the last 24 hours",
    value: emptiedPools.size,
    unit: "count",
    formula: `count of pools with at least one alert whose CoinGecko block_timestamp is in the last 24 h and whose single-transaction share is ≥ ${EMPTIED_PCT}% (policy ${policy.version} rules.R2.singleTxSharePct); shares from index/alerts.json, the same values as each alert's sharePct evidence row${shareInputs.length < emptiedEntries.length ? ` (first ${shareInputs.length} of ${emptiedEntries.length} listed)` : ""}`,
    inputs: shareInputs,
  });
  const trippedR = computed({
    id: "pots-tripped-24h",
    label: "Pots that lost any money in the last 24 hours",
    value: trippedPools.size,
    unit: "count",
    formula: "count of pools with at least one alert whose CoinGecko block_timestamp is in the last 24 h (index/alerts.json)",
    inputs: [],
  });
  const busiestEmptiedR = computed({
    id: "pots-emptied-24h-busiest",
    label: "Of the pots now on CoinGecko's busiest list, emptied in the last 24 hours",
    value: emptiedBusiest.length,
    unit: "count",
    formula: `${emptiedR.id}, counting only pools that have a "megafilter" inclusion in state/universe.json now`,
    inputs: [emptiedR],
  });
  const busiestR = computed({
    id: "pots-busiest",
    label: "Pots on CoinGecko's busiest list that Tripwire watches now",
    value: d.busiest.size,
    unit: "count",
    formula: 'pools in state/universe.json with an inclusion of kind "megafilter"; pots kept on watch only because money left them (open follow-up) are not counted, so the fraction is not inflated by them',
    inputs: [],
  });
  const elsewhereR = computed({
    id: "pots-emptied-24h-other",
    label: "Pots emptied in the last 24 hours that are not on CoinGecko's busiest list now",
    value: emptiedElsewhere,
    unit: "count",
    formula: `${emptiedR.id} − ${busiestEmptiedR.id}`,
    inputs: [emptiedR, busiestEmptiedR],
  });
  const linesR = computed({
    id: "pots-drawn",
    label: "Pots watched (drawn here)",
    value: d.pots.length,
    unit: "count",
    formula: "pools in state/universe.json plus alerted pools no longer in it",
    inputs: [],
  });
  const quietR = computed({
    id: "pots-quiet",
    label: "Pots with no money taken out in the last 24 hours",
    value: d.pots.length - trippedPools.size,
    unit: "count",
    formula: `${linesR.id} − ${trippedR.id}`,
    inputs: [linesR, trippedR],
  });

  // Direct labels: the three largest withdrawals in the window, in dollars (one per pot).
  const ranked = d.window24
    .map((a) => d.loaded.get(a.id))
    .filter((x): x is Item => !!x && num(x.facts.dollarsOut) !== null)
    .sort((a, b) => num(b.facts.dollarsOut)! - num(a.facts.dollarsOut)!);
  const labels: PotLabel[] = [];
  const seen = new Set<string>();
  for (const it of ranked) {
    if (labels.length >= 3) break;
    if (seen.has(it.entry.pool)) continue;
    seen.add(it.entry.pool);
    labels.push({
      key: it.entry.pool,
      children: (
        <>
          <UntrustedText value={coinName(it.file)} max={16} className="font-semibold text-ink" />{" "}
          <Num r={it.facts.dollarsOut} label="Dollars taken out">
            {shortUsd(num(it.facts.dollarsOut)!)}
          </Num>
        </>
      ),
    });
  }
  const armedIn = d.armedAtMs !== null && d.armedAtMs > w.fromMs;

  return (
    <section aria-labelledby="common-title" className="border-t border-line pt-8">
      <p className="face text-small font-semibold uppercase tracking-[0.08em] text-muted">How common is this?</p>
      <h2 id="common-title" className="face mt-2 max-w-[40ch] text-h2 font-bold [text-wrap:balance]">
        {trippedPools.size === 0 ? (
          <>No pot Tripwire watches lost money in the last 24&nbsp;hours.</>
        ) : (
          d.busiest.size ? (
            <>
              In the last 24&nbsp;hours, <Num r={busiestEmptiedR} voice="readout" /> of the <Num r={busiestR} voice="readout" /> busiest pots Tripwire watches were emptied.
            </>
          ) : (
            <>
              In the last 24&nbsp;hours, <Num r={emptiedR} voice="readout" /> {plural(countOf(emptiedR), "pot")} Tripwire watches {countOf(emptiedR) === 1 ? "was" : "were"} emptied.
            </>
          )
        )}
      </h2>
      <p className="face mt-3 max-w-measure text-body text-muted">
        {d.busiest.size ? <>&ldquo;Busiest&rdquo; means on CoinGecko&rsquo;s list of the busiest pots by 24-hour trading right now. </> : null}
        {d.busiest.size && emptiedElsewhere > 0 ? (
          <>
            <Num r={elsewhereR} /> more emptied {plural(emptiedElsewhere, "pot")} {emptiedElsewhere === 1 ? "is" : "are"} not on that list now.{" "}
          </>
        ) : null}
        {emptiedPools.size < trippedPools.size ? (
          <>
            Money was taken out of <Num r={trippedR} /> {plural(countOf(trippedR), "pot")} in all.{" "}
          </>
        ) : null}
        Each line is one pot Tripwire watches (all <Num r={linesR} />, including pots kept on watch after money left them). A step down = money taken out; the deeper, the more. It never springs back here: an orange line is a pot after it was emptied.
      </p>
      <figure className="mt-6">
        <PotsChart
          lines={d.pots}
          window={w}
          armedAtMs={d.armedAtMs}
          armed={d.armed}
          labels={labels}
          quietCaption={
            <>
              <Num r={quietR} /> {plural(countOf(quietR), "pot")}: no money taken out
            </>
          }
        />
        <figcaption className="mt-2">
          <span className="ledger flex justify-between text-[0.6875rem] text-muted" aria-hidden="true">
            <span>24 h ago, {utcDateTime(w.fromMs)}</span>
            <span>now, {utcTime(d.nowMs)}</span>
          </span>
          <span className="face mt-3 block max-w-measure text-small text-muted">
            {armedIn ? (
              <>
                Shaded: before Tripwire was watching. Withdrawals there were{" "}
                <GlossaryTerm id="found-on-first-look">found on its first look</GlossaryTerm>. Tap a line for its coin; the list below has every one.
              </>
            ) : (
              <>Tap a line for its coin; the list below has every one.</>
            )}
          </span>
        </figcaption>
      </figure>
    </section>
  );
}

/* ======================================================================
 * Feed: grouped by who took the money out, biggest first
 * ==================================================================== */

type GroupKey = "creator" | "other" | "unknown";

const GROUP_TEXT: Record<GroupKey, string> = {
  creator: "the wallet that created the pot took the money out",
  other: "a wallet other than the pot's creator took money out",
  unknown: "who created the pot is not on record",
};

function groupOf(f: AlertFacts): GroupKey {
  return f.creatorIsRemover?.value === true ? "creator" : f.creatorIsRemover?.value === false ? "other" : "unknown";
}

function Feed({ d }: { d: Extract<Loaded, { ok: true }> }) {
  const byDollars = [...d.feed].sort((a, b) => (num(b.facts.dollarsOut) ?? -1) - (num(a.facts.dollarsOut) ?? -1) || (a.entry.id < b.entry.id ? -1 : 1));
  const groups = (["creator", "other", "unknown"] as GroupKey[])
    .map((k) => ({ k, items: byDollars.filter((it) => groupOf(it.facts) === k) }))
    .filter((g) => g.items.length > 0);
  const heading = d.feedScope === "24h" ? "Every withdrawal in the last 24 hours, biggest first" : "The newest withdrawals, biggest first";
  const feedR = computed({
    id: "feed-count",
    label: d.feedScope === "24h" ? "Removals in the last 24 hours (listed here)" : "Newest removals listed here",
    value: d.feed.length,
    unit: "count",
    formula: d.feedScope === "24h" ? "alerts in index/alerts.json whose CoinGecko block_timestamp is in the last 24 h" : `the ${FEED_MIN} newest alerts in index/alerts.json, by CoinGecko block_timestamp`,
    inputs: [],
  });
  const total = computed({ id: "alerts-total", label: "Alerts recorded", value: d.totalAlerts, unit: "count", formula: "entries in index/alerts.json", inputs: [] });

  return (
    <section id="feed" aria-labelledby="feed-title" className="mt-14 border-t border-line pt-8">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="feed-title" className="face text-h2 font-bold">
          {heading}
        </h2>
        <p className="face text-small text-muted">
          <Num r={feedR} /> listed · <Num r={total} /> on record since Tripwire started (older ones are on each check&rsquo;s page)
        </p>
      </div>
      <p className="face mt-2 max-w-measure text-small text-muted">
        Coin names are typed by whoever creates the coin: a coin named after a company or a famous person has nothing to do with them, and different coins can share a name.
        The short code under each name is the coin&rsquo;s <GlossaryTerm id="mint">ID</GlossaryTerm>: a different ID means a different coin. Tap any number for where it comes from.
      </p>
      {groups.length === 0 ? (
        <div className="mt-6 rounded-md border border-dashed border-line-strong p-6">
          <h3 className="face font-semibold">No withdrawals caught yet</h3>
          <p className="mt-1 text-small text-muted">Every check is still recorded under &ldquo;Is it running?&rdquo;, with or without an alert.</p>
        </div>
      ) : (
        groups.map((g) => <FeedGroup key={g.k} k={g.k} items={g.items} feedR={feedR} nowMs={d.nowMs} />)
      )}
    </section>
  );
}

function FeedGroup({ k, items, feedR, nowMs }: { k: GroupKey; items: Item[]; feedR: Receipt; nowMs: number }) {
  const inputs = items
    .map((it) => it.facts.creatorIsRemover)
    .filter((r): r is Receipt => !!r)
    .slice(0, MAX_INPUTS);
  const nR = computed({
    id: `feed-group-${k}`,
    label: `Listed removals where ${GROUP_TEXT[k]}`,
    value: items.length,
    unit: "count",
    formula:
      k === "unknown"
        ? "listed alerts without a remover.isPoolCreator evidence row"
        : `listed alerts whose remover.isPoolCreator evidence row is ${k === "creator" ? "true" : "false"}${inputs.length < items.length ? ` (first ${inputs.length} of ${items.length} listed)` : ""}`,
    inputs,
  });
  const head = items.slice(0, GROUP_ROWS);
  const rest = items.slice(GROUP_ROWS);
  return (
    <div className="mt-8">
      <h3 className="face text-title font-semibold [text-wrap:balance]">
        <Num r={nR} /> of <Num r={feedR} />: {GROUP_TEXT[k]}
      </h3>
      <ol className="mt-3 flex flex-col">
        {head.map((it) => (
          <FeedRow key={it.entry.id} it={it} nowMs={nowMs} />
        ))}
      </ol>
      {rest.length ? (
        <details className="group mt-3">
          <summary className="face cursor-pointer text-small font-semibold text-muted hover:text-ink">
            Show the smaller ones in this group
          </summary>
          <ol className="mt-2 flex flex-col">
            {rest.map((it) => (
              <SmallRow key={it.entry.id} it={it} />
            ))}
          </ol>
        </details>
      ) : null}
    </div>
  );
}

function FeedRow({ it, nowMs }: { it: Item; nowMs: number }) {
  const { file: a, facts: f } = it;
  const usd = num(f.dollarsOut);
  const amount = num(f.amountOut);
  const q = f.quoteSymbol;
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 border-b border-line py-4 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto] md:items-center">
      <div className="col-start-1 row-start-1 min-w-0">
        <p className="truncate font-medium">
          <UntrustedText value={coinName(a)} max={40} />
        </p>
        <p className="face mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted">
          <span className="ledger" title={`Coin ID ${a.pool.baseMint}`}>
            <span className="sr-only-text">Coin ID </span>
            {a.pool.baseMint.slice(0, 4)}…{a.pool.baseMint.slice(-4)}
          </span>
          <span aria-hidden="true">·</span>
          <span>{DEX_LABEL[a.pool.dex]}</span>
          <span aria-hidden="true">·</span>
          <RelativeTime r={f.removedAt} nowMs={nowMs} label="Removal time" />
          {a.backfilled ? (
            <Tag>
              <GlossaryTerm id="found-on-first-look">found on first look</GlossaryTerm>
            </Tag>
          ) : null}
          {a.disputed ? <Tag tone="warning">sources disagree</Tag> : null}
        </p>
      </div>
      <div className="col-start-2 row-start-1 text-right md:row-span-2 md:text-left">
        {usd !== null ? (
          <span className="block text-title font-bold leading-none">
            <Num r={f.dollarsOut} voice="readout" label="Dollars taken out">
              {shortUsd(usd)}
            </Num>
          </span>
        ) : amount !== null ? (
          <span className="block text-title font-bold leading-none">
            <Num r={f.amountOut} voice="readout" label={`${q} taken out`}>
              {shortAmount(amount, q)}
            </Num>
          </span>
        ) : null}
        <span className="face mt-1 block text-caption text-muted">
          taken out
          {usd !== null && amount !== null ? (
            <>
              <span className="hidden md:inline"> · </span>
              <span className="block whitespace-nowrap md:inline">
                <Num r={f.amountOut} label={`${q} taken out`}>
                  {shortAmount(amount, q)}
                </Num>
              </span>
            </>
          ) : null}
          {f.share ? (
            <>
              <span className="hidden md:inline"> · </span>
              <span className="block whitespace-nowrap md:inline">
                <Num r={f.share} label={`Share of the pot's ${q} side taken`} /> of the pot
              </span>
            </>
          ) : null}
        </span>
      </div>
      <FactChips facts={f} className="col-span-2 row-start-2 md:col-span-1 md:col-start-1" />
      <div className="col-span-2 row-start-3 md:col-span-1 md:col-start-3 md:row-span-2 md:row-start-1">
        <Link href={`/alert/${a.id}`} className="face link inline-flex items-center gap-1 whitespace-nowrap text-small font-semibold" aria-label={`See what happened: transfer ${a.id}`}>
          See what happened <ArrowRight size={12} />
        </Link>
      </div>
    </li>
  );
}

/** The rest of a group: one line each (name, dollars, link). Kept light: one receipt per row. */
function SmallRow({ it }: { it: Item }) {
  const { file: a, facts: f } = it;
  const usd = num(f.dollarsOut);
  return (
    <li className="flex items-baseline justify-between gap-x-4 border-b border-line py-2.5 text-small">
      <span className="min-w-0 truncate">
        <UntrustedText value={coinName(a)} max={32} />{" "}
        <span className="ledger text-caption text-muted" title={`Coin ID ${a.pool.baseMint}`}>
          {a.pool.baseMint.slice(0, 4)}…{a.pool.baseMint.slice(-4)}
        </span>
      </span>
      <span className="flex shrink-0 items-baseline gap-3">
        {usd !== null ? (
          <Num r={f.dollarsOut} label="Dollars taken out">
            {shortUsd(usd)}
          </Num>
        ) : (
          <Num r={f.share} label="Share of the pot taken" />
        )}
        <Link href={`/alert/${a.id}`} className="face link text-caption font-semibold" aria-label={`See what happened: transfer ${a.id}`}>
          Open
        </Link>
      </span>
    </li>
  );
}

function Tag({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "warning" }) {
  return (
    <span className={`face inline-flex items-center gap-1 rounded-pill border px-2 py-px text-[0.6875rem] font-semibold ${tone === "warning" ? "border-warning text-warning" : "border-line-strong text-muted"}`}>
      {children}
    </span>
  );
}

/* ======================================================================
 * Is it running? One sentence, then the detail
 * ==================================================================== */



function StatusBand({ d }: { d: Extract<Loaded, { ok: true }> }) {
  const last = d.hb.lastRun;
  const run = d.lastRun;
  const rec = (pointer: string, label: string, value: number | string | null, unit: "count" | "seconds" | "text" | "iso") =>
    last && run ? fromRecord({ ref: last.ref, pointer, label, value, unit, recordHash: run.hash }) : null;

  // Catch time: every measured sample across recorded runs (Tripwire computation over run records).
  const samples: number[] = [];
  const inputs: Receipt[] = [];
  for (const r of d.runs) {
    r.latencySeconds.forEach((s, i) => {
      samples.push(s);
      if (inputs.length < 40) inputs.push(fromRecord({ ref: r.ref, pointer: `/latency/${i}/seconds`, label: `Catch time, run ${r.slot}`, value: s, unit: "seconds", recordHash: r.hash }));
    });
  }
  const q = quantiles(samples);
  const median = q ? computed({ id: "latency-median", label: "Median catch time (removal on Solana to the alert being written)", value: q.median, unit: "seconds", formula: "median of run.latency[].seconds over every recorded run", inputs }) : null;
  const p90 = q ? computed({ id: "latency-p90", label: "90th percentile catch time: 9 in 10 alerts were written within this", value: q.p90, unit: "seconds", formula: "nearest-rank 90th percentile of run.latency[].seconds over every recorded run", inputs }) : null;
  const n = q ? computed({ id: "latency-n", label: "Catch-time samples (alerts caught live, not found on first look)", value: q.n, unit: "count", formula: "count of run.latency[] entries over every recorded run", inputs }) : null;

  // One window and one set of words, shared with /runs (src/lib/health.ts).
  const h = runHealth(d.runs, d.hb, d.nowMs);
  const lastSlotMissed = d.hb.counts.missed > 0 && (() => {
    const slots = d.hb.days.flatMap((day) => day.slots).filter((s) => s.state !== "future" && s.state !== "due");
    return slots.length > 0 && slots[slots.length - 1].state === "missed";
  })();
  const onItsOwn = !!last && last.trigger === "schedule" && !lastSlotMissed;
  const falling = h.watchdog.stale && h.watchdog.why === "degraded-streak";
  const limitR = computed({ id: "watchdog-limit", label: "Degraded checks in a row before the watchdog raises a public alarm", value: h.watchdog.streakLimit, unit: "count", formula: "DEGRADED_STREAK_LIMIT in agent/watchdog.ts", inputs: [] });

  const anchored = last?.anchorStatus === "anchored" && !!last.memoSig;
  const startedR = rec("/startedAt", "Last check started at", run?.startedAt ?? null, "iso");
  const scheduleStartR = h.scheduleStart ? computed({ id: "schedule-start", label: "First check started by the automatic schedule", value: `${h.scheduleStart}:00Z`, unit: "iso", formula: 'slot of the first run with trigger "schedule" in index/runs.json', inputs: [] }) : null;
  const firstReason = last && run && last.statusReasons.length ? rec("/statusReasons/0", "Why the last check is degraded (as recorded)", last.statusReasons[0], "text") : null;

  return (
    <section aria-labelledby="status-title" className="mt-14 border-t border-line pt-8">
      <h2 id="status-title" className="face text-h2 font-bold">
        Is it running?
      </h2>
      {last && run ? (
        <p className="face mt-3 max-w-[62ch] text-lead [text-wrap:pretty]">
          <strong className="font-semibold">
            {onItsOwn ? (falling ? "Running on its own, but falling behind." : "Running on its own.") : lastSlotMissed ? "A scheduled check did not run." : "The last check was started by hand, not by the schedule."}
          </strong>{" "}
          Last check <Num r={startedR}>{utcTime(run.startedAt)}</Num> (<RelativeTime r={startedR} nowMs={d.nowMs} />
          {h.lastBudgetSkipped ? (
            <>
              ; <Num r={h.lastBudgetSkipped} /> {plural(countOf(h.lastBudgetSkipped), "pot")} moved to the next check
            </>
          ) : last.pending > 0 ? (
            <>
              ; <Num r={computed({ id: "last-pending", label: "Lookups to retry next check", value: last.pending, unit: "count", formula: `entries in /pending of ${last.ref}`, inputs: [] })} />{" "}
              {plural(last.pending, "lookup")} to retry
            </>
          ) : null}
          ),{" "}
          {h.waitingR ? (
            <>
              no record yet for the{" "}
              <Num r={h.waitingR} className="face">
                {h.waiting.map((w) => utcTime(`${w}:00Z`)).join(" and ")}
              </Num>{" "}
              checks (GitHub sometimes starts them late).
            </>
          ) : h.inFlight ? (
            <>
              the <Num r={h.next}>{utcTime(`${h.inFlight}:00Z`)}</Num> check is due now (running or about to start).
            </>
          ) : (
            <>
              next at <Num r={h.next}>{utcTime(`${d.hb.nextSlot}:00Z`)}</Num>.
            </>
          )}{" "}
          {scheduleStartR ? (
            <>
              Since the automatic schedule started at <Num r={scheduleStartR}>{utcTime(`${h.scheduleStart}:00Z`)}</Num>, <Num r={h.ran} /> of <Num r={h.due} />{" "}
              {plural(countOf(h.due), "check")} ran: <Num r={h.complete} /> complete, <Num r={h.leftWork} /> finished but left some work for the next check
              {countOf(h.missed) ? (
                <>
                  , <Num r={h.missed} /> missed
                </>
              ) : null}
              .{" "}
            </>
          ) : null}
          {median ? (
            <>
              Median catch time <Num r={median}>{plainDuration(q!.median)}</Num>.{" "}
            </>
          ) : null}
          <span className="text-muted">{anchored ? <>Each check is <GlossaryTerm id="anchor">stamped</GlossaryTerm> on Solana&rsquo;s public ledger.</> : <AnchorSentence />}</span>
        </p>
      ) : (
        <p className="face mt-3 text-lead">No check has been recorded yet. The first one runs at <span className="ledger">{d.hb.nextSlot.slice(11)} UTC</span>.</p>
      )}

      {falling && h.degradedStreakR ? (
        <p className="face mt-3 max-w-[62ch] rounded-md border border-warning bg-surface px-4 py-3 text-body [text-wrap:pretty]">
          <span className="font-semibold text-warning">Falling behind:</span> the last <Num r={h.degradedStreakR} /> checks in a row each left work for the next one
          {h.budgetInStreakR ? (
            <>
              {" "}
              (<Num r={h.budgetInStreakR} /> of them ran out of their CoinGecko call allowance and moved pots to the next check, so those pots are read about every 30 minutes, not 15)
            </>
          ) : null}
          . The watchdog raises a public alarm after <Num r={limitR} /> in a row.{" "}
          <Link href="/runs#heartbeat" className="link font-semibold">
            Details on the Runs page
          </Link>
          .
        </p>
      ) : null}

      <dl className="mt-6 grid gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
        <Stat term="Last check">
          {last && run ? (
            <>
              <Link href={runHref(last.slot)} className="ledger link block w-fit text-title font-medium" aria-label={`Open the ${last.slot} check`}>
                {last.slot.slice(11)} UTC
              </Link>
              <span className="mt-1 block text-small text-muted">
                <RunStatusLabel status={last.status} />, started <Num r={rec("/startedAt", "Actual start", run.startedAt, "iso")}>{Math.max(0, Math.round((Date.parse(last.startedAt) - Date.parse(last.scheduledAt)) / 60_000))} min</Num> after its slot ·{" "}
                <Num r={rec("/pools/scanned", "Pots scanned", run.pools.scanned, "count")} /> of <Num r={rec("/pools/universeSize", "Pots watched", run.pools.universeSize, "count")} /> pots read
              </span>
              {last.status === "DEGRADED" && firstReason ? (
                <span className="mt-1 block text-small text-muted">
                  <GlossaryTerm id="degraded">Finished, some work left</GlossaryTerm>:{" "}
                  <Num r={firstReason} className="face">
                    {plainReason(last.statusReasons[0])}
                  </Num>
                  .
                </span>
              ) : null}
            </>
          ) : (
            <span className="text-small text-muted">No check recorded yet.</span>
          )}
        </Stat>
        <Stat term={h.inFlight ? "Due now" : "Next check"}>
          <span className="block text-title font-medium">
            <Num r={h.next}>{utcTime(`${h.inFlight ?? d.hb.nextSlot}:00Z`)}</Num>
          </span>
          <span className="mt-1 block text-small text-muted">
            {h.inFlight ? "Running or about to start. " : null}Every 15 minutes, not real-time. GitHub may start it a few minutes late.
          </span>
        </Stat>
        <Stat term="Catch time">
          {q ? (
            <>
              <span className="block text-title font-medium">
                median <Num r={median}>{plainDuration(q.median)}</Num>
              </span>
              <span className="mt-1 block text-small text-muted">
                9 in 10 within <Num r={p90}>{formatDuration(q.p90)}</Num>, over <Num r={n} /> {plural(countOf(n), "alert")}: from the withdrawal on Solana to the alert. Withdrawals found on first look are not counted.
              </span>
            </>
          ) : (
            <span className="text-small text-muted">Not measured yet: no withdrawal has been caught live (only found on first look).</span>
          )}
        </Stat>
        <Stat term="Stamped on Solana">
          {anchored ? (
            <>
              <span className="block text-title font-medium text-verified">Stamped</span>
              <span className="mt-1 block text-small text-muted">
                The last check&rsquo;s fingerprint is in Solana memo <Sig value={last!.memoSig!} label="Memo transaction" />.
              </span>
            </>
          ) : !last ? (
            <>
              <span className="block text-title font-medium">n/a</span>
              <span className="mt-1 block text-small text-muted">No check recorded yet, so there is nothing to stamp.</span>
            </>
          ) : (
            <>
              <span className="block text-title font-medium">Not yet</span>
              <span className="mt-1 block text-small text-muted">See the sentence above. Every check is already chained to the one before it, so an edit to a past check shows.</span>
            </>
          )}
        </Stat>
      </dl>

      <div className="mt-8">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="face text-title font-semibold">Every scheduled check</h3>
          {scheduleStartR ? (
            <p className="text-small text-muted">
              Since <Num r={scheduleStartR}>{utcTime(`${h.scheduleStart}:00Z`)}</Num>: <Num r={h.complete} /> OK · <Num r={h.leftWork} /> degraded · <Num r={h.failed} /> failed ·{" "}
              <Num r={h.missed} /> missed · <Num r={h.late} /> late
              {h.byHand ? (
                <>
                  {" "}
                  · before that, <Num r={h.byHand} /> started by hand
                </>
              ) : null}
            </p>
          ) : null}
        </div>
        <HeartbeatStrip hb={d.hb} className="mt-4" />
        <p className="mt-3 text-small">
          <Link href="/runs" className="face link inline-flex items-center gap-1 font-semibold">
            Every check, with what it read and its fingerprint <ArrowRight size={12} />
          </Link>
        </p>
      </div>
    </section>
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

function RunStatusLabel({ status }: { status: RunIndexEntry["status"] }) {
  const cls = status === "OK" ? "text-ink" : status === "DEGRADED" ? "text-warning" : "text-fault";
  return <span className={`face font-semibold ${cls}`}>{status === "OK" ? "OK" : status === "DEGRADED" ? "Degraded" : "Failed"}</span>;
}

/* ======================================================================
 * Get alerts
 * ==================================================================== */

function GetAlerts() {
  return (
    <section aria-labelledby="get-title" className="mt-14 grid gap-6 rounded-md border border-line-strong bg-surface p-5 sm:p-6 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <div>
        <h2 id="get-title" className="face text-h2 font-bold">
          Get alerts
        </h2>
        <p className="face mt-2 max-w-measure text-body">
          Every alert goes into a public feed, updated by each check (every 15&nbsp;minutes, not real-time). Add it to any feed reader, or point a bot at it.
        </p>
        <ul className="face mt-4 flex flex-wrap gap-2 text-small font-semibold">
          <li>
            <a href="/feed.xml" className="press inline-flex min-h-11 items-center gap-2 rounded-pill bg-ink px-5 text-on-ink hover:opacity-90">
              RSS feed <ArrowRight size={12} />
            </a>
          </li>
          <li>
            <a href="/feed.json" className="press inline-flex min-h-11 items-center gap-2 rounded-pill border border-line-strong px-5 hover:border-ink">
              JSON feed <ArrowRight size={12} />
            </a>
          </li>
          <li>
            <Link href="/check#bots-title" className="press inline-flex min-h-11 items-center gap-2 rounded-pill border border-line-strong px-5 hover:border-ink">
              For developers and bots <ArrowRight size={12} />
            </Link>
          </li>
        </ul>
      </div>
      <div className="flex flex-col justify-center border-t border-line pt-5 md:border-t-0 md:border-l md:pt-0 md:pl-6">
        <p className="face text-title font-semibold">Before you buy, paste the coin here.</p>
        <p className="face mt-1 text-small text-muted">See whether money left its pots in the last 24 hours. Read-only: nothing to sign, nothing to connect.</p>
        <Link href="/check" className="face link mt-3 inline-flex w-fit items-center gap-1 text-small font-semibold">
          Check a coin <ArrowRight size={12} />
        </Link>
      </div>
    </section>
  );
}

/* ======================================================================
 * Shared bits
 * ==================================================================== */

function Unreachable({ error }: { error: string }) {
  return (
    <section className="mt-6 rounded-md border border-fault bg-surface p-6" role="alert">
      <h2 className="face text-title font-semibold text-fault">The records could not be read</h2>
      <p className="mt-1 text-small">The data branch did not answer. Nothing is shown rather than something stale; this page retries within five minutes.</p>
      <p className="ledger mt-3 text-caption text-muted [overflow-wrap:anywhere]">{error}</p>
    </section>
  );
}

function NextCard({ href, title, body }: { href: string; title: string; body: string }) {
  return (
    <Link href={href} className="press group rounded-md border border-line-strong bg-surface p-4 hover:border-ink">
      <span className="face flex items-center justify-between font-semibold">
        {title} <ArrowRight size={13} className="text-muted group-hover:text-ink" />
      </span>
      <span className="mt-1 block text-small text-muted">{body}</span>
    </Link>
  );
}
