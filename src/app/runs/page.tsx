import type { Metadata } from "next";
import Link from "next/link";
import { cacheLife } from "next/cache";
import type { ReactNode } from "react";
import type { RunFile } from "../../../agent/types";
import { DEGRADED_STREAK_LIMIT, isHealthyRun, STALE_AFTER_MIN } from "../../../agent/watchdog";
import { runHealth } from "@/lib/health";
import { isBudgetReason, plainReason } from "@/lib/run-reasons";
import { Address, Sig } from "@/components/address";
import { HeartbeatStrip } from "@/components/heartbeat";
import { ArrowRight } from "@/components/icons";
import { Num } from "@/components/receipt";
import { Empty, Section, Stat, Tag } from "@/components/runs/bits";
import { AnchorMark, RunStatusBadge, RunStatusGlyph } from "@/components/runs/run-status";
import { getRun, listRuns, type IndexResult, type RunIndexEntry } from "@/lib/data";
import { buildHeartbeat, LATE_AFTER_MIN, MISSED_AFTER_MIN, quantiles, type Heartbeat } from "@/lib/heartbeat";
import { computed, fromRecord, type Receipt } from "@/lib/receipts";
import { pointer, runHref } from "@/lib/run-slot";
import { AGENT_WALLET, REPO_URL, SCHEDULE_LABEL } from "@/lib/site";
import { ago, slotMs, utcDateTime, utcDay, utcTime } from "@/lib/time";
import { countOf, plural } from "@/lib/text";
import { AnchorSentence } from "@/components/anchor-sentence";
import { GlossaryTerm } from "@/components/glossary-term";

export const metadata: Metadata = {
  title: "Runs",
  description: "Every scheduled Tripwire run: scheduled and actual start, pools scanned, calls used, findings, status, hash chain and Solana anchor. Measured detection latency.",
};

/** Rows shown in full (with a receipt on every number). Older runs are listed compactly and open on /run/[slot]. */
const FULL_ROWS = 24;
const DAY = 86_400_000;
const WATCHDOG_ISSUES = `${REPO_URL}/issues?q=${encodeURIComponent('is:issue in:title "Tripwire watchdog" OR "Tripwire missed"')}`;

type Loaded =
  | { ok: true; nowMs: number; runs: IndexResult<RunIndexEntry>; hb: Heartbeat; recent: Array<{ e: RunIndexEntry; run: RunFile | null }> }
  | { ok: false; error: string };

async function load(): Promise<Loaded> {
  const nowMs = Date.now();
  try {
    const runs = await listRuns();
    const hb = buildHeartbeat(runs.items, nowMs);
    // Every run of the last 24 h is read in full (calls per day); the newest FULL_ROWS of them make the table.
    const newestFirst = [...runs.items].reverse();
    const window = newestFirst.filter((e, i) => i < FULL_ROWS || slotMs(e.slot) >= nowMs - DAY).slice(0, 96 + FULL_ROWS);
    const recent = await Promise.all(window.map(async (e) => ({ e, run: await getRun(e.slot) })));
    return { ok: true, nowMs, runs, hb, recent };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message.replace(/https?:\/\/\S+/g, "<url>") : "unknown error" };
  }
}

// Navigations into this page wait for the server. Its cached render has a 5 min stale time, which Next keeps
// out of the shared App Shell (only 5 min or more qualifies), so instant-navigation validation would flag it
// in dev. Blocking is the intended behaviour: the page is a summary of fresh data.
export const instant = false;

export default async function RunsPage() {
  "use cache";
  cacheLife({ stale: 300, revalidate: 900, expire: 86_400 });
  const d = await load();
  return (
    <main className="mx-auto w-full max-w-frame px-4 pb-16 sm:px-6">
      <section aria-labelledby="runs-title" className="flex flex-col gap-4 pt-7 pb-2 sm:pt-12">
        <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">Runs · scheduled {SCHEDULE_LABEL}</p>
        <h1 id="runs-title" className="face max-w-[22ch] text-h1 font-bold tracking-[-0.02em]">
          Every run, as it happened, gaps included.
        </h1>
        <p className="max-w-measure text-lead">
          Tripwire is a program that runs on its own every 15 minutes, not in real time. This page shows whether it really did: every check it was due to make, including the ones it missed.
        </p>
        <p className="human max-w-measure text-muted">
          The agent keeps its own log in public: when each run was due, when it really started, what it read, what it found, and the{" "}
          <GlossaryTerm id="hash">fingerprint</GlossaryTerm> that ties it to the run before. Open any run to check that fingerprint in your browser.
        </p>
        <p className="face max-w-measure text-small text-muted">
          Most of this page is for auditors: each row below is one check, a &ldquo;run&rdquo;. The first box answers &ldquo;is it running?&rdquo; in plain words.
        </p>
      </section>
      {d.ok ? <Body d={d} /> : <Unreachable error={d.error} />}
    </main>
  );
}

function Body({ d }: { d: Extract<Loaded, { ok: true }> }) {
  const runs = d.runs.items;
  if (runs.length === 0) {
    return (
      <div className="mt-8">
        <Empty title="No run recorded yet">The first scheduled run writes its record to the data branch; this page fills in from there.</Empty>
      </div>
    );
  }
  return (
    <>
      {d.runs.source !== "index" ? (
        <p className="face mt-4 rounded-sm border border-dashed border-line-strong px-3 py-2 text-small text-muted">
          {d.runs.source === "fallback-head"
            ? "The run index is not on the data branch yet, so only the newest run is listed. The next scheduled publish writes it."
            : "Listed from the data directory (no index file yet)."}
        </p>
      ) : null}
      <StatusLine d={d} />
      <Summary d={d} />
      <HeartbeatSection d={d} />
      <LatencySection d={d} />
      <RunTable d={d} />
      <Earlier d={d} />
    </>
  );
}

/* ======================================================================
 * Status line: one plain answer to "is it running?" before any tile.
 * ==================================================================== */

const STATUS_WORDS: Record<RunIndexEntry["status"], string> = {
  OK: "finished normally",
  DEGRADED: "finished, with some work left for the next check (degraded)",
  FAILED: "failed",
};

function StatusLine({ d }: { d: Extract<Loaded, { ok: true }> }) {
  const last = d.hb.lastRun!;
  const lastRec = (ptr: string, label: string, value: string, unit: Receipt["unit"]) => fromRecord({ ref: last.ref, pointer: ptr, label, value, unit, recordHash: last.hash });
  const finished = lastRec("/finishedAt", "Last run finished", last.finishedAt, "iso");
  const byTrigger = lastRec("/trigger", "What started the last run", last.trigger, "text");
  const h = runHealth(d.runs.items, d.hb, d.nowMs);
  const scheduleStartR = h.scheduleStart ? computed({ id: "schedule-start", label: "First check started by the automatic schedule", value: `${h.scheduleStart}:00Z`, unit: "iso", formula: 'slot of the first run with trigger "schedule" in index/runs.json', inputs: [] }) : null;
  const lat = latency(d.runs.items);
  const anchored = last.anchorStatus === "anchored";
  const falling = h.watchdog.stale && h.watchdog.why === "degraded-streak";
  return (
    <section aria-label="Is it running?" className="mt-6 rounded-md border border-line-strong bg-surface p-5 sm:p-6">
      <p className="face text-title font-semibold [text-wrap:pretty]">
        <Num r={byTrigger} className="face">
          {last.trigger === "schedule" ? (falling ? "Running on its own, but falling behind." : "Running on its own.") : "The last run was started by hand."}
        </Num>{" "}
        The last check {STATUS_WORDS[last.status]}{" "}
        <Num r={finished} className="face">
          {ago(Date.parse(last.finishedAt), d.nowMs)}
        </Num>{" "}
        (<Num r={finished}>{utcTime(last.finishedAt)}</Num>);{" "}
        {h.waitingR ? (
          <>
            no record yet for the{" "}
            <Num r={h.waitingR} className="face">
              {h.waiting.map((w) => utcTime(slotMs(w))).join(" and ")}
            </Num>{" "}
            checks (GitHub sometimes starts them late).
          </>
        ) : h.inFlight ? (
          <>
            the <Num r={h.next}>{utcTime(slotMs(h.inFlight))}</Num> check is due now (running or about to start).
          </>
        ) : (
          <>
            the next is due at <Num r={h.next}>{utcTime(slotMs(d.hb.nextSlot))}</Num>.
          </>
        )}
      </p>
      <p className="mt-2 max-w-measure text-body text-muted">
        {scheduleStartR ? (
          <>
            Since the automatic schedule started at <Num r={scheduleStartR}>{utcTime(slotMs(h.scheduleStart!))}</Num>, <Num r={h.ran} /> of <Num r={h.due} /> checks ran:{" "}
            <Num r={h.complete} /> complete, <Num r={h.leftWork} /> finished but left some work for the next check
            {countOf(h.missed) ? (
              <>
                , <Num r={h.missed} /> missed
              </>
            ) : null}
            .{" "}
            {h.byHand ? (
              <>
                Before that, it was started by hand <Num r={h.byHand} /> {plural(countOf(h.byHand), "time")}; those slots are not counted as missed.{" "}
              </>
            ) : null}
          </>
        ) : (
          <>
            Since the first run, <Num r={h.ran} /> of <Num r={h.due} /> scheduled checks ran.{" "}
          </>
        )}
        {lat ? (
          <>
            Median time from a removal to its alert: <Num r={lat.median} />.{" "}
          </>
        ) : (
          <>No removal has been caught live and timed yet. </>
        )}
        <AnchorSentence done={anchored} />
      </p>
      {falling && h.degradedStreakR ? (
        <p className="mt-3 max-w-measure text-body">
          <span className="face font-semibold text-warning">Falling behind:</span> the last <Num r={h.degradedStreakR} /> checks in a row each left work for the next one
          {h.budgetInStreakR ? (
            <>
              ; <Num r={h.budgetInStreakR} /> of them ran out of their CoinGecko call allowance and moved pots to the next check, so those pots are read about every 30
              minutes instead of 15
            </>
          ) : null}
          . That is past the watchdog&rsquo;s limit (see below).
        </p>
      ) : null}
    </section>
  );
}

/* ======================================================================
 * Summary
 * ==================================================================== */

function callsLastDay(d: Extract<Loaded, { ok: true }>) {
  const inDay = d.recent.filter((x) => x.run && slotMs(x.e.slot) >= d.nowMs - DAY);
  const inputs: Receipt[] = inDay.map((x) =>
    fromRecord({ ref: x.e.ref, pointer: "/calls/coingecko/total", label: `CoinGecko calls, run ${x.e.slot}`, value: x.run!.calls.coingecko.total, unit: "count", recordHash: x.e.hash }),
  );
  const total = inDay.reduce((s, x) => s + x.run!.calls.coingecko.total, 0);
  const budgetRuns = inDay.filter((x) => x.e.statusReasons.some(isBudgetReason));
  return {
    total: computed({ id: "cg-24h", label: "CoinGecko calls in the last 24 hours", value: total, unit: "count", formula: "sum of calls.coingecko.total over every run record scheduled in the last 24 h", inputs }),
    runs: computed({ id: "cg-24h-runs", label: "Run records in the last 24 hours", value: inDay.length, unit: "count", formula: "run records scheduled in the last 24 h", inputs: [] }),
    budget: computed({
      id: "cg-24h-budget",
      label: "Runs that ran out of their CoinGecko call allowance and moved pots to the next run (last 24 h)",
      value: budgetRuns.length,
      unit: "count",
      formula: 'runs scheduled in the last 24 h whose statusReasons name the call budget ("budget cap": pools skipped once the calls left reach the reserve kept for evidence)',
      inputs: budgetRuns.slice(0, 24).map((x) => fromRecord({ ref: x.e.ref, pointer: "/statusReasons", label: `Status reasons, run ${x.e.slot}`, value: x.e.statusReasons.join("; "), unit: "text", recordHash: x.e.hash })),
    }),
  };
}

function latency(runs: RunIndexEntry[]) {
  const samples: number[] = [];
  const inputs: Receipt[] = [];
  for (const r of runs) {
    r.latencySeconds.forEach((s, i) => {
      samples.push(s);
      if (inputs.length < 40) inputs.push(fromRecord({ ref: r.ref, pointer: `/latency/${i}/seconds`, label: `Latency, run ${r.slot}`, value: s, unit: "seconds", recordHash: r.hash }));
    });
  }
  const q = quantiles(samples);
  if (!q) return null;
  const note = inputs.length < samples.length ? ` (first ${inputs.length} inputs listed)` : "";
  return {
    q,
    samples,
    median: computed({ id: "lat-median", label: "Median detection latency (block time to alert commit)", value: q.median, unit: "seconds", formula: `median of run.latency[].seconds over every recorded run${note}`, inputs }),
    p90: computed({ id: "lat-p90", label: "90th percentile detection latency", value: q.p90, unit: "seconds", formula: `nearest-rank 90th percentile of run.latency[].seconds over every recorded run${note}`, inputs }),
    n: computed({ id: "lat-n", label: "Latency samples (live alerts; backfilled not counted)", value: q.n, unit: "count", formula: "count of run.latency[] entries over every recorded run", inputs: [] }),
    min: computed({ id: "lat-min", label: "Fastest detection", value: Math.min(...samples), unit: "seconds", formula: "minimum of run.latency[].seconds", inputs: [] }),
    max: computed({ id: "lat-max", label: "Slowest detection", value: Math.max(...samples), unit: "seconds", formula: "maximum of run.latency[].seconds", inputs: [] }),
  };
}

function Summary({ d }: { d: Extract<Loaded, { ok: true }> }) {
  const last = d.hb.lastRun!;
  const runsCount = computed({ id: "runs-count", label: "Run records", value: d.runs.items.length, unit: "count", formula: "entries in index/runs.json", inputs: [] });
  const calls = callsLastDay(d);
  const lat = latency(d.runs.items);
  const anchor = last.anchorStatus;
  return (
    <dl className="mt-8 grid gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
      <Stat term="Last run">
        <span className="block text-title font-medium">
          <Link href={runHref(last.slot)} className="ledger link">
            {utcTime(slotMs(last.slot))}
          </Link>{" "}
          <RunStatusBadge status={last.status} className="text-small" />
        </span>
        <span className="mt-1 block text-small text-muted">
          {ago(Date.parse(last.finishedAt), d.nowMs)} · <Num r={runsCount} /> {plural(countOf(runsCount), "run")} since <span className="ledger">{utcDateTime(slotMs(d.runs.items[0].slot))}</span>
        </span>
      </Stat>
      <Stat term="Catch time (measured)">
        {lat ? (
          <>
            <span className="block text-title font-medium">
              median <Num r={lat.median} />
            </span>
            <span className="mt-1 block text-small text-muted">
              <GlossaryTerm id="p90">9 in 10 within</GlossaryTerm> <Num r={lat.p90} />, over <Num r={lat.n} /> live alerts. Alerts <GlossaryTerm id="found-on-first-look">found on first look</GlossaryTerm> (backfilled) are excluded.
            </span>
          </>
        ) : (
          <span className="text-small text-muted">n/a, not counted: no live (non-backfilled) alert measured yet.</span>
        )}
      </Stat>
      <Stat term="CoinGecko calls, last 24 h">
        <span className="block text-title font-medium">
          <Num r={calls.total} />
        </span>
        <span className="mt-1 block text-small text-muted">
          over <Num r={calls.runs} /> {plural(countOf(calls.runs), "run")} · <Num r={calls.budget} /> of them ran out of call allowance; their skipped pots went first in the next run
        </span>
      </Stat>
      <Stat term="Stamped on Solana">
        <AnchorMark status={anchor} className="text-small font-semibold" />
        <span className="mt-1 block text-small text-muted">
          {anchor === "anchored" && last.memoSig ? (
            <>
              Last memo <Sig value={last.memoSig} label="Memo transaction" />.
            </>
          ) : (
            <>
              Not yet (see the box above). Runs are <GlossaryTerm id="hash">hash-chained</GlossaryTerm> meanwhile; wallet <Address value={AGENT_WALLET} label="Agent wallet" />.
            </>
          )}
        </span>
      </Stat>
    </dl>
  );
}

/* ======================================================================
 * Heartbeat + watchdog
 * ==================================================================== */

function HeartbeatSection({ d }: { d: Extract<Loaded, { ok: true }> }) {
  const h = runHealth(d.runs.items, d.hb, d.nowMs);

  // Watchdog, computed the way agent/watchdog.ts does (last completed run's age; DEGRADED streak). The site says
  // "completed (OK or Degraded)" where the agent says "healthy", so a Degraded tick is never called healthy here.
  const newest = [...d.runs.items].reverse();
  const healthy = newest.find((r) => isHealthyRun({ status: r.status, statusReasons: r.statusReasons, pools: { universeSize: r.universeSize, scanned: r.poolsScanned, skipped: [], rollover: [] } }));
  let streak = 0;
  for (const r of newest) {
    if (r.status !== "DEGRADED") break;
    streak++;
  }
  const ageMin = healthy ? Math.floor((d.nowMs - Date.parse(healthy.finishedAt)) / 60_000) : null;
  const stale = ageMin === null || ageMin > STALE_AFTER_MIN || streak >= DEGRADED_STREAK_LIMIT;
  const ageR = ageMin === null ? null : computed({ id: "wd-age", label: "Minutes since the last completed run (OK or Degraded) finished", value: ageMin, unit: "count", formula: `now (${utcDateTime(d.nowMs)}) − finishedAt of the newest run that is OK or DEGRADED and scanned pools`, inputs: [] });

  return (
    <Section
      id="heartbeat"
      title="Every scheduled slot since launch"
      aside={
        <>
          {h.scheduleStart ? <>since {utcTime(slotMs(h.scheduleStart))}: </> : null}
          <Num r={h.complete} /> OK · <Num r={h.leftWork} /> <GlossaryTerm id="degraded">degraded</GlossaryTerm> · <Num r={h.failed} /> failed · <Num r={h.missed} /> missed ·{" "}
          <Num r={h.late} /> late, of <Num r={h.due} /> slots
          {h.byHand ? (
            <>
              {" "}
              · before that, <Num r={h.byHand} /> started by hand
            </>
          ) : null}
        </>
      }
      lede="One tick per 15-minute slot. Once the automatic schedule started, a slot with no record is drawn as missed; nothing is filled in after the fact. Before that, the agent was started by hand, and the empty slots are drawn as a faint line, not as missed."
    >
      <HeartbeatStrip hb={d.hb} />
      <p className="mt-3 text-caption text-muted">
        Late = started more than {LATE_AFTER_MIN} min after its slot. Missed = no record {MISSED_AFTER_MIN} min after it.{" "}
        {d.hb.counts.anchored === 0 ? "None of these checks is stamped on Solana yet (a stamped one gets a green cap)." : null}
      </p>

      <div className="mt-6 grid gap-4 rounded-md border border-line bg-surface p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:p-5">
        <div>
          <h3 className="face font-semibold">
            Watchdog: <span className={stale ? "text-fault" : "text-verified"}>{stale ? "would open an issue now" : "quiet"}</span>
          </h3>
          {stale ? (
            <p className="mt-1 text-body">
              {streak >= DEGRADED_STREAK_LIMIT && h.degradedStreakR ? (
                <>
                  Why: <Num r={h.degradedStreakR} /> checks in a row each left work for the next one (the limit is {DEGRADED_STREAK_LIMIT})
                  {h.budgetInStreakR ? (
                    <>
                      ; <Num r={h.budgetInStreakR} /> of them ran out of their CoinGecko call allowance, so pots were left unchecked until the next check
                    </>
                  ) : null}
                  .
                </>
              ) : healthy ? (
                <>Why: the last completed check is more than {STALE_AFTER_MIN} minutes old.</>
              ) : (
                <>Why: no completed check is on record.</>
              )}
            </p>
          ) : null}
          <p className="mt-1 text-small text-muted">
            {healthy ? (
              <>
                Last completed run (OK or Degraded) finished <Num r={ageR} /> min ago (
                <Link className="link ledger" href={runHref(healthy.slot)}>
                  {utcTime(slotMs(healthy.slot))}
                </Link>
                ).{" "}
              </>
            ) : (
              "No completed run on record. "
            )}
            An hourly GitHub Action opens a public &ldquo;Tripwire watchdog&rdquo; issue, titled with its reason, when the last completed run (OK or Degraded) is more than {STALE_AFTER_MIN} minutes old or {DEGRADED_STREAK_LIMIT} runs in a row are degraded, and closes it when runs resume.
          </p>
        </div>
        <a href={WATCHDOG_ISSUES} target="_blank" rel="noopener noreferrer" className="press face inline-flex min-h-11 items-center gap-1.5 justify-self-start rounded-pill border border-line-strong px-4 text-small font-semibold hover:border-ink">
          Watchdog issues on GitHub <ArrowRight size={12} />
        </a>
      </div>
    </Section>
  );
}

/* ======================================================================
 * Latency
 * ==================================================================== */

function LatencySection({ d }: { d: Extract<Loaded, { ok: true }> }) {
  const lat = latency(d.runs.items);
  return (
    <Section
      id="latency"
      title="How fast a removal shows up here"
      lede="Measured, not claimed (catch time): from the removal's block time on CoinGecko to the moment the run committed the alert. It includes CoinGecko's indexing and the 15-minute schedule. Alerts found on first look (backfilled) are left out, since they were not caught live."
    >
      {!lat ? (
        <Empty title="Nothing measured yet">n/a, not counted: no live alert has been committed yet. Backfilled alerts are never measured.</Empty>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[auto_minmax(0,1fr)] lg:items-end lg:gap-12">
          <dl className="flex flex-wrap gap-x-8 gap-y-4">
            <div>
              <dt className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">Median (half are faster)</dt>
              <dd className="mt-1 whitespace-nowrap text-title font-bold">
                <Num r={lat.median} voice="readout" />
              </dd>
            </div>
            <div>
              <dt className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">
                <GlossaryTerm id="p90">9 in 10 within</GlossaryTerm>
              </dt>
              <dd className="mt-1 whitespace-nowrap text-title font-bold">
                <Num r={lat.p90} voice="readout" />
              </dd>
            </div>
            <div>
              <dt className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">Alerts timed</dt>
              <dd className="mt-1 whitespace-nowrap text-title font-bold">
                <Num r={lat.n} voice="readout" />
              </dd>
            </div>
          </dl>
          <figure>
            <LatencyStrip samples={lat.samples} median={lat.q.median} p90={lat.q.p90} />
            <figcaption className="ledger mt-1.5 flex justify-between text-[0.6875rem] text-muted">
              <span>instant</span>
              <span className="face">each tick is one live alert</span>
              <span>
                slowest <Num r={lat.max} />
              </span>
            </figcaption>
          </figure>
        </div>
      )}
    </Section>
  );
}

/** One tick per measured alert on a 0…max axis, median and p90 marked. Drawn from the samples; aria-hidden (numbers above). */
function LatencyStrip({ samples, median, p90 }: { samples: number[]; median: number; p90: number }) {
  const max = Math.max(...samples, 1);
  const x = (s: number) => (s / max) * 100;
  return (
    <div className="relative h-14 w-full" aria-hidden="true">
      <svg viewBox="0 0 100 56" preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
        <line x1={0} x2={100} y1={40} y2={40} className="tl-stroke" stroke="var(--c-ink)" strokeWidth={1.5} />
        {samples.map((s, i) => (
          <line key={i} x1={x(s)} x2={x(s)} y1={26} y2={40} className="tl-stroke" stroke="var(--c-ink)" strokeWidth={1.25} />
        ))}
      </svg>
      <Marker at={x(median)} label="median" />
      <Marker at={x(p90)} label="9 in 10" />
    </div>
  );
}

function Marker({ at, label }: { at: number; label: string }) {
  return (
    <span className="absolute top-0 flex -translate-x-1/2 flex-col items-center" style={{ left: `${Math.min(97, Math.max(3, at))}%` }}>
      <span className="face text-[0.625rem] font-semibold uppercase tracking-[0.06em] text-signal">{label}</span>
      <span className="mt-0.5 block h-[30px] w-px bg-signal" />
    </span>
  );
}

/* ======================================================================
 * Run table
 * ==================================================================== */

function RunTable({ d }: { d: Extract<Loaded, { ok: true }> }) {
  const rows = d.recent.slice(0, FULL_ROWS);
  return (
    <Section
      id="table"
      title="Run records"
      aside={<>newest first · the latest {rows.length}</>}
      lede={
        <>
          Tap any number for its <GlossaryTerm id="receipt">receipt</GlossaryTerm>: the run file, the JSON pointer and the run&rsquo;s hash.
        </>
      }
    >
      <div className="face hidden grid-cols-[9rem_10rem_minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1fr)_8.5rem] gap-x-5 border-b border-line-strong pb-2 text-caption font-semibold uppercase tracking-[0.08em] text-muted lg:grid" aria-hidden="true">
        <span>Slot · status</span>
        <span>Start · duration</span>
        <span>Pools</span>
        <span>Calls</span>
        <span>Findings</span>
        <span>Fingerprint</span>
      </div>
      <ol className="flex flex-col">
        {rows.map(({ e, run }) => (
          <RunRow key={e.slot} e={e} run={run} />
        ))}
      </ol>
    </Section>
  );
}

function Cell({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={`min-w-0 ${className}`}>
      <span className="face block text-caption font-semibold uppercase tracking-[0.08em] text-muted lg:sr-only">{label}</span>
      {children}
    </div>
  );
}

function RunRow({ e, run }: { e: RunIndexEntry; run: RunFile | null }) {
  const rec = (ptr: string, label: string, value: number | string | boolean | null, unit: Receipt["unit"]) => fromRecord({ ref: e.ref, pointer: ptr, label, value, unit, recordHash: e.hash });
  const delaySec = Math.max(0, Math.round((Date.parse(e.startedAt) - Date.parse(e.scheduledAt)) / 1000));
  const late = delaySec > LATE_AFTER_MIN * 60;
  const delay = computed({
    id: `delay-${e.slot}`,
    label: "Start delay after the scheduled slot",
    value: delaySec,
    unit: "seconds",
    formula: "startedAt − scheduledAt",
    inputs: [rec("/startedAt", "Actual start", e.startedAt, "iso"), rec("/scheduledAt", "Scheduled slot time", e.scheduledAt, "iso")],
  });
  const duration = computed({ id: `dur-${e.slot}`, label: "Run duration", value: e.durationMs / 1000, unit: "seconds", formula: "durationMs ÷ 1000", inputs: [rec("/durationMs", "Duration in milliseconds", e.durationMs, "count")] });
  const count = (id: string, label: string, value: number, formula: string) => computed({ id: `${id}-${e.slot}`, label, value, unit: "count", formula: `${formula} (run ${e.slot})`, inputs: [] });

  const skipped = new Map<string, number>();
  for (const s of run?.pools.skipped ?? []) skipped.set(s.reason, (skipped.get(s.reason) ?? 0) + 1);
  const endpoints = run ? Object.entries(run.calls.coingecko.byEndpoint).sort((a, b) => b[1].count - a[1].count) : [];

  return (
    <li className="grid grid-cols-2 gap-x-5 gap-y-3 border-b border-line py-4 sm:grid-cols-3 lg:grid-cols-[9rem_11rem_minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1fr)_8.5rem] lg:items-start">
      <div className="col-span-2 flex items-start justify-between gap-3 sm:col-span-3 lg:col-span-1 lg:block">
        <div>
          <Link href={runHref(e.slot)} className="ledger link text-title font-medium">
            {utcTime(slotMs(e.slot))}
          </Link>
          <span className="ledger block text-caption text-muted">{utcDay(slotMs(e.slot))}</span>
        </div>
        <div className="text-right lg:mt-1.5 lg:text-left">
          <RunStatusBadge status={e.status} className="text-small" />
          {e.statusReasons.length ? (
            <span className="face mt-0.5 block text-caption text-muted [overflow-wrap:anywhere]">
              {e.statusReasons.map((raw, i) => (
                <span key={i} className="block">
                  <Num r={rec(`/statusReasons/${i}`, "Status reason, as recorded", raw, "text")} className="face text-muted">
                    {plainReason(raw)}
                  </Num>
                </span>
              ))}
            </span>
          ) : null}
          {e.attempt > 1 ? <span className="mt-1 block"><Tag>re-run, attempt {e.attempt}</Tag></span> : null}
        </div>
      </div>

      <Cell label="Start · duration">
        <span className="block text-small">
          <Num r={rec("/startedAt", "Actual start", e.startedAt, "iso")}>{utcTime(e.startedAt)}</Num>
        </span>
        <span className={`block text-caption ${late ? "text-warning" : "text-muted"}`}>
          +<Num r={delay} className={late ? "text-warning" : ""} /> after its slot{late ? ", late" : ""}
        </span>
        <span className="block text-caption text-muted">
          ran <Num r={duration} />
        </span>
        {e.trigger !== "schedule" ? <span className="face mt-0.5 block text-caption text-muted">{e.trigger === "local" ? "started by hand (local)" : e.trigger === "dispatch" ? "started by hand (dispatch)" : "fixtures"}</span> : null}
      </Cell>

      <Cell label="Pools">
        <span className="block text-small">
          <Num r={rec("/pools/scanned", "Pools scanned", e.poolsScanned, "count")} /> <span className="text-muted">of</span> <Num r={rec("/pools/universeSize", "Pools in the universe", e.universeSize, "count")} />{" "}
          <span className="text-muted">scanned</span>
        </span>
        {e.poolsQuiet ? (
          <span className="block text-caption text-muted">
            <Num r={count("quiet", "Kept-on-watch pots whose Solana balances matched a confirmed earlier reading (not read from CoinGecko)", e.poolsQuiet, "length of /pools/quiet")} /> unchanged on Solana, not read
          </span>
        ) : null}
        {e.poolsSkipped ? (
          <span className="block text-caption text-muted">
            {[...skipped.entries()].map(([reason, n]) => (
              <span key={reason} className="block">
                <Num r={count(`skip-${reason}`, `Pools skipped: ${reason}`, n, `count of /pools/skipped with reason "${reason}"`)} />{" "}
                {reason === "budget cap" ? "moved to the next run (call allowance used up)" : <>skipped: <span className="ledger">{reason}</span></>}
              </span>
            ))}
          </span>
        ) : (
          <span className="block text-caption text-muted">none skipped</span>
        )}
      </Cell>

      <Cell label="Calls">
        {run ? (
          <>
            <span className="block text-small">
              <Num r={rec("/calls/coingecko/total", "CoinGecko API calls", run.calls.coingecko.total, "count")} /> <span className="text-muted">CoinGecko</span> ·{" "}
              <Num r={rec("/calls/rpc/total", "Solana RPC calls", run.calls.rpc.total, "count")} /> <span className="text-muted">Solana</span>
            </span>
            {run.calls.coingecko.capped ? <span className="block text-caption text-warning">hard call limit reached; the rest moved to the next run</span> : null}
            {endpoints.length ? (
              <details className="mt-1 text-caption">
                <summary className="face cursor-pointer font-semibold text-muted hover:text-ink">calls by CoinGecko address (endpoint)</summary>
                <ul className="mt-1 flex flex-col gap-0.5">
                  {endpoints.map(([k, v]) => (
                    <li key={k} className="flex items-baseline justify-between gap-2">
                      <span className="ledger min-w-0 truncate text-muted" title={k}>
                        {k.replace("/onchain/networks/solana", "…")}
                      </span>
                      <Num r={rec(pointer("calls", "coingecko", "byEndpoint", k, "count"), `Calls to ${k}`, v.count, "count")} />
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </>
        ) : (
          <span className="text-small text-muted">run file not readable</span>
        )}
      </Cell>

      <Cell label="Findings">
        <span className="block text-small">
          <Num r={count("alerts", "Alerts posted", e.alerts, "length of /alerts")} /> <span className="text-muted">{e.alerts === 1 ? "alert" : "alerts"} of</span>{" "}
          <Num r={count("findings", "Findings", e.findings, "length of /findings")} /> <span className="text-muted">{e.findings === 1 ? "finding" : "findings"}</span>
        </span>
        {e.unverified || e.pending ? (
          <span className="block text-caption text-muted">
            {e.unverified ? (
              <>
                <Num r={count("unverified", "Not confirmed on Solana", e.unverified, "length of /unverified")} /> not confirmed on Solana
                {e.pending ? " · " : null}
              </>
            ) : null}
            {e.pending ? (
              <>
                <Num r={count("pending", "Waiting for Solana RPC", e.pending, "length of /pending")} /> pending
              </>
            ) : null}
          </span>
        ) : null}
      </Cell>

      <Cell label="Fingerprint" className="col-span-2 sm:col-span-1">
        <span className="ledger block text-caption" title={e.hash}>
          {e.hash.slice(0, 12)}…
        </span>
        <AnchorMark status={e.anchorStatus} short className="mt-0.5 text-caption" />
        {e.memoSig ? (
          <span className="block text-caption">
            <Sig value={e.memoSig} label="Memo transaction" />
          </span>
        ) : null}
        <Link href={runHref(e.slot)} className="face link mt-1 flex w-fit items-center gap-1 text-small font-semibold" aria-label={`Open and verify the ${e.slot} run`}>
          Open, verify <ArrowRight size={12} />
        </Link>
      </Cell>
    </li>
  );
}

/* ======================================================================
 * Earlier runs (compact)
 * ==================================================================== */

function Earlier({ d }: { d: Extract<Loaded, { ok: true }> }) {
  const shown = new Set(d.recent.slice(0, FULL_ROWS).map((x) => x.e.slot));
  const rest = [...d.runs.items].reverse().filter((e) => !shown.has(e.slot));
  if (rest.length === 0) return null;
  const byDay = new Map<string, RunIndexEntry[]>();
  for (const e of rest) {
    const k = e.slot.slice(0, 10);
    byDay.set(k, [...(byDay.get(k) ?? []), e]);
  }
  return (
    <Section id="earlier" title="Earlier runs" lede="Each opens its full record and Verify.">
      <div className="flex flex-col gap-5">
        {[...byDay.entries()].map(([day, list]) => (
          <div key={day}>
            <h3 className="ledger text-small text-muted">{utcDay(`${day}T00:00:00Z`)}</h3>
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-small">
              {list.map((e) => (
                <li key={e.slot}>
                  <Link href={runHref(e.slot)} className={`ledger link inline-flex items-center gap-1 ${e.status === "OK" ? "" : e.status === "DEGRADED" ? "text-warning" : "text-fault"}`}>
                    <RunStatusGlyph status={e.status} size={11} />
                    {e.slot.slice(11)}
                    <span className="sr-only">{e.status === "OK" ? " OK" : e.status === "DEGRADED" ? " degraded" : " failed"}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Section>
  );
}

function Unreachable({ error }: { error: string }) {
  return (
    <section className="mt-8 rounded-md border border-fault bg-surface p-6" role="alert">
      <h2 className="face text-title font-semibold text-fault">The run log could not be read</h2>
      <p className="mt-1 text-small">The data branch did not answer. Nothing is shown rather than something stale; this page retries within five minutes.</p>
      <p className="ledger mt-3 text-caption text-muted [overflow-wrap:anywhere]">{error}</p>
    </section>
  );
}
