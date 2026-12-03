import Link from "next/link";
import { cacheLife } from "next/cache";
import type { ReactNode } from "react";
import type { AlertFile, RunFile } from "../../agent/types";
import { Address, Sig } from "@/components/address";
import { HeartbeatStrip } from "@/components/heartbeat";
import { ArrowRight, CheckMark } from "@/components/icons";
import { Num } from "@/components/receipt";
import { SeverityBadge } from "@/components/severity-badge";
import { Tripline, TriplineField, type FieldLine, type TripEvent } from "@/components/tripline";
import { UntrustedText } from "@/components/untrusted-text";
import { VerifyTripline } from "@/components/verify-tripline";
import { alertView, DEX_LABEL, type AlertView } from "@/lib/alert-view";
import { getAlert, getCursors, getRun, getUniverse, listAlerts, listRuns, publicDataBase, type RunIndexEntry } from "@/lib/data";
import { buildHeartbeat, quantiles, type Heartbeat } from "@/lib/heartbeat";
import { computed, display, fromRecord, type Receipt } from "@/lib/receipts";
import { AGENT_WALLET } from "@/lib/site";
import { utcDateTime, utcTime } from "@/lib/time";
import { runHref } from "@/lib/run-slot";
import { countOf, plural } from "@/lib/text";

const FEED_LIMIT = 20;
const DAY = 86_400_000;

type Loaded =
  | { ok: true; nowMs: number; hb: Heartbeat; runs: RunIndexEntry[]; lastRun: RunFile | null; views: AlertView[]; totalAlerts: number; field: FieldLine[]; armedAtMs: number | null; firstScan: Record<string, number> }
  | { ok: false; nowMs: number; error: string };

async function load(): Promise<Loaded> {
  const nowMs = Date.now();
  try {
    const [runs, alerts, universe, cursors] = await Promise.all([listRuns(), listAlerts(), getUniverse(), getCursors()]);
    const hb = buildHeartbeat(runs.items, nowMs);
    const lastRun = hb.lastRun ? await getRun(hb.lastRun.slot) : null;
    const files = (await Promise.all(alerts.items.slice(0, FEED_LIMIT).map((a) => getAlert(a.id)))).filter((a): a is AlertFile => a !== null);
    const views = files.map(alertView);

    // Field: every watched pool (universe order), plus pools with an alert in the window that left the universe.
    const from = nowMs - DAY;
    const byPool = new Map<string, TripEvent[]>();
    for (const a of alerts.items) {
      const t = Date.parse(a.eventAt);
      if (t < from || t > nowMs) continue;
      const list = byPool.get(a.pool) ?? [];
      list.push({ id: a.id, atMs: t, sharePct: a.sharePct, kind: "remove", severity: a.severity, backfilled: a.backfilled, disputed: a.disputed });
      byPool.set(a.pool, list);
    }
    const order = (universe?.pools ?? []).map((p) => p.address);
    for (const k of byPool.keys()) if (!order.includes(k)) order.push(k);
    const field = order.map((k) => ({ key: k, events: byPool.get(k) ?? [] }));
    const firstRunStart = runs.items[0]?.startedAt ? Date.parse(runs.items[0].startedAt) : null;
    const firstScan: Record<string, number> = {};
    for (const [k, c] of Object.entries(cursors)) firstScan[k] = Date.parse(c.firstScannedAt);
    return { ok: true, nowMs, hb, runs: runs.items, lastRun, views, totalAlerts: alerts.items.length, field, armedAtMs: firstRunStart, firstScan };
  } catch (e) {
    return { ok: false, nowMs, error: e instanceof Error ? e.message.replace(/https?:\/\/\S+/g, "<url>") : "unknown error" };
  }
}

// Navigations into this page wait for the server. Its cached render has a 60 s stale time, which Next keeps
// out of the shared App Shell (only 5 min or more qualifies), so instant-navigation validation would flag it
// in dev. Blocking is the intended behaviour: the page is a summary of fresh data.
export const instant = false;

export default async function Home() {
  "use cache";
  cacheLife({ stale: 60, revalidate: 60, expire: 3600 });
  const d = await load();
  const dataBase = publicDataBase();

  return (
    <main className="mx-auto w-full max-w-frame px-4 pb-16 sm:px-6">
      {/* Hero: the question, the answer in one sentence, and the newest trip with Verify. */}
      <section aria-labelledby="hero-title" className="grid gap-x-14 gap-y-5 pt-5 pb-10 sm:gap-y-6 sm:pt-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,29rem)] lg:grid-rows-[auto_1fr] lg:pt-16">
        <div className="flex flex-col gap-4 lg:col-start-1 lg:row-start-1">
          <h1 id="hero-title" className="face text-h1 font-bold tracking-[-0.02em]">
            When liquidity leaves a new Solana token&rsquo;s pool, this line trips.
          </h1>
          <p className="max-w-measure text-lead">
            Tripwire is an unattended agent. Scheduled every 15 minutes, it reads CoinGecko&rsquo;s liquidity events for{" "}
            {d.ok && d.lastRun ? (
              <Num
                r={fromRecord({ ref: d.hb.lastRun!.ref, pointer: "/pools/universeSize", label: "Pools watched in the last run", value: d.lastRun.pools.universeSize, unit: "count", recordHash: d.lastRun.hash })}
              />
            ) : (
              "about 100"
            )}{" "}
            busy PumpSwap and Meteora DAMM v2 pools, checks every removal against the Solana transaction itself, and posts it with a receipt for every number.
          </p>
        </div>
        <div className="flex flex-col gap-5 lg:col-start-1 lg:row-start-2">
          <p className="human max-w-measure text-body italic text-muted">
            A removal of liquidity is not proof of wrongdoing. It is a fact, and every fact here can be checked.
          </p>
          <ul className="face flex flex-wrap gap-x-5 gap-y-2 text-small font-semibold">
            <li>
              <a href="#feed" className="link inline-flex items-center gap-1">
                Removals caught <ArrowRight size={12} />
              </a>
            </li>
            <li>
              <Link href="/check" className="link inline-flex items-center gap-1">
                Check a token <ArrowRight size={12} />
              </Link>
            </li>
            <li>
              <Link href="/policy" className="link inline-flex items-center gap-1">
                The rules <ArrowRight size={12} />
              </Link>
            </li>
          </ul>
        </div>
        {d.ok ? (
          <div className="order-first row-start-2 lg:order-none lg:col-start-2 lg:row-span-2 lg:row-start-1">
            <LatestTrip v={d.views[0] ?? null} nowMs={d.nowMs} dataBase={dataBase} />
          </div>
        ) : null}
      </section>

      {d.ok ? <StatusBand d={d} /> : <Unreachable error={d.error} />}

      {d.ok ? <FieldBand d={d} /> : null}

      {d.ok ? <Feed d={d} /> : null}

      <nav aria-label="More" className="mt-14 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <NextCard href="/runs" title="Runs" body="Every scheduled run: start time, pools scanned, calls used, status, hash." />
        <NextCard href="/policy" title="Policy v1" body="The published rules that turn a verified removal into an alert, with their thresholds." />
        <NextCard href="/limits" title="Limits" body="What Tripwire cannot see: two DEXes, scheduled not real-time, no intent." />
        <NextCard href="/check" title="Check a token" body="Has liquidity left this mint's pools in the last 24 hours? For people and for bots." />
      </nav>
    </main>
  );
}

/* ======================================================================
 * Hero: the newest trip
 * ==================================================================== */

function LatestTrip({ v, nowMs, dataBase }: { v: AlertView | null; nowMs: number; dataBase: string }) {
  if (!v) {
    return (
      <div className="flex flex-col justify-center rounded-md border border-dashed border-line-strong bg-surface p-6">
        <Tripline events={[]} window={{ fromMs: nowMs - DAY, toMs: nowMs }} height={56} marks={false} />
        <h2 className="face mt-4 text-title font-semibold">No removals caught yet</h2>
        <p className="mt-1 text-small text-muted">The line stays taut until a watched pool loses liquidity. The heartbeat below shows the agent is running.</p>
      </div>
    );
  }
  const span = Math.max(90 * 60_000, (nowMs - v.eventMs) * 1.6);
  const w = { fromMs: nowMs - span, toMs: nowMs };
  const line = (stroke: "recorded" | "solid" | "mismatch") => (
    <Tripline events={[v.event]} window={w} height={88} stroke={stroke} weight={stroke === "solid" ? 2.5 : 2} className="sm:h-[120px]!" />
  );
  const quote = v.alert.pool.quoteSymbol;
  return (
    <article aria-label="Newest removal" className="rounded-md border border-line-strong bg-surface p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SeverityBadge severity={v.alert.severity} />
        <span className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">Newest removal{v.alert.backfilled ? " · backfilled" : ""}</span>
      </div>
      <h2 id="latest-title" className="mt-4" aria-label={`${v.share ? display(v.share) : "Liquidity"} of the pool's ${quote} withdrawn in one transaction`}>
        <span className="block text-display font-bold leading-none">
          <Num r={v.share} voice="readout" label="Share of the pool's quote side removed" className="decoration-2 underline-offset-[6px]" />
        </span>
        <span className="face mt-2 block text-body font-semibold">
          of the pool&rsquo;s {quote} withdrawn in one transaction
        </span>
      </h2>
      <p className="mt-1 text-small text-muted">
        <UntrustedText value={v.poolName} className="text-ink" /> on {DEX_LABEL[v.alert.pool.dex]} ·{" "}
        <span className="whitespace-nowrap">
          <Num r={v.quoteRemoved} /> (<Num r={v.quoteRemovedUsd} />)
        </span>{" "}
        · <Num r={v.eventAt}>{v.eventAt ? utcTime(String(v.eventAt.value)) : "n/a"}</Num>
      </p>

      <div className="mt-5">
        <VerifyTripline
          dataBase={dataBase}
          alertId={v.id}
          recorded={line("recorded")}
          solid={line("solid")}
          mismatchLine={line("mismatch")}
          axis={
            <div className="ledger mt-1.5 flex justify-between text-[0.6875rem] text-muted" aria-hidden="true">
              <span>{utcTime(w.fromMs)}</span>
              <span>now, {utcTime(nowMs)}</span>
            </div>
          }
        />
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4 text-small">
        <span className="inline-flex items-center gap-1.5 text-verified">
          <CheckMark />
          <Num r={v.verification} className="text-verified">
            Checked on Solana
          </Num>
          <span className="text-muted">
            · tx <Sig value={v.id} label="Removal transaction" />
          </span>
        </span>
        <Link href={`/alert/${v.id}`} className="face link inline-flex items-center gap-1 font-semibold">
          Open the alert <ArrowRight size={12} />
        </Link>
      </div>
    </article>
  );
}

/* ======================================================================
 * Status: last run, latency, anchor, heartbeat
 * ==================================================================== */

function StatusBand({ d }: { d: Extract<Loaded, { ok: true }> }) {
  const last = d.hb.lastRun;
  const run = d.lastRun;
  const rec = (pointer: string, label: string, value: number | string | null, unit: "count" | "seconds" | "text" | "iso") =>
    last && run ? fromRecord({ ref: last.ref, pointer, label, value, unit, recordHash: run.hash }) : null;

  // Latency: every measured sample across recorded runs (Tripwire computation over run records).
  const samples: number[] = [];
  const inputs: Receipt[] = [];
  for (const r of d.runs) {
    r.latencySeconds.forEach((s, i) => {
      samples.push(s);
      if (inputs.length < 40) inputs.push(fromRecord({ ref: r.ref, pointer: `/latency/${i}/seconds`, label: `Latency, run ${r.slot}`, value: s, unit: "seconds", recordHash: r.hash }));
    });
  }
  const q = quantiles(samples);
  const median = q ? computed({ id: "latency-median", label: "Median detection latency (block time to alert commit)", value: q.median, unit: "seconds", formula: "median of run.latency[].seconds over every recorded run", inputs }) : null;
  const p90 = q ? computed({ id: "latency-p90", label: "90th percentile detection latency", value: q.p90, unit: "seconds", formula: "nearest-rank 90th percentile of run.latency[].seconds over every recorded run", inputs }) : null;
  const n = q ? computed({ id: "latency-n", label: "Latency samples (alerts not backfilled)", value: q.n, unit: "count", formula: "count of run.latency[] entries over every recorded run", inputs }) : null;

  const hbCount = (k: keyof Heartbeat["counts"], label: string) =>
    computed({ id: `hb-${k}`, label, value: d.hb.counts[k], unit: "count", formula: `count of scheduled slots since the first run (${d.hb.firstSlot ?? "n/a"}) in state "${k}", from run records and the clock at ${utcDateTime(d.nowMs)}`, inputs: [] });

  const anchor = last?.anchorStatus ?? null;
  const delay = last ? Math.max(0, Math.round((Date.parse(last.startedAt) - Date.parse(last.scheduledAt)) / 60_000)) : null;

  return (
    <section aria-labelledby="status-title" className="border-t border-line pt-8">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="status-title" className="face text-h2 font-bold">
          Is it running?
        </h2>
        <p className="ledger text-caption text-muted">as of {utcDateTime(d.nowMs)}</p>
      </div>

      <dl className="mt-5 grid gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
        <Stat term="Last run">
          {last && run ? (
            <>
              <Link href={runHref(last.slot)} className="ledger link block w-fit text-title font-medium" aria-label={`Open the ${last.slot} run`}>{last.slot.slice(11)} UTC</Link>
              <span className="mt-1 block text-small text-muted">
                Slot <RunStatusLabel status={last.status} />, started <Num r={rec("/startedAt", "Actual start", run.startedAt, "iso")}>{delay} min</Num> after its slot ·{" "}
                <Num r={rec("/pools/scanned", "Pools scanned", run.pools.scanned, "count")} /> of <Num r={rec("/pools/universeSize", "Pools in the universe", run.pools.universeSize, "count")} /> pools scanned
              </span>
            </>
          ) : (
            <span className="text-small text-muted">No run recorded yet.</span>
          )}
        </Stat>
        <Stat term="Next scheduled run">
          <span className="ledger block text-title font-medium">{d.hb.nextSlot.slice(11)} UTC</span>
          <span className="mt-1 block text-small text-muted">Scheduled every 15 minutes, not real-time. GitHub may start it a few minutes late.</span>
        </Stat>
        <Stat term="Measured latency">
          {q ? (
            <>
              <span className="block text-title font-medium">
                median <Num r={median} />
              </span>
              <span className="mt-1 block text-small text-muted">
                p90 <Num r={p90} /> over <Num r={n} /> {plural(countOf(n), "alert")}, from the removal&rsquo;s block time to the alert commit. Backfilled alerts are not counted.
              </span>
            </>
          ) : (
            <span className="text-small text-muted">n/a, not counted: no live (non-backfilled) alert measured yet.</span>
          )}
        </Stat>
        <Stat term="Solana anchor">
          {anchor === "anchored" && last?.memoSig ? (
            <>
              <span className="block text-title font-medium text-verified">Anchored</span>
              <span className="mt-1 block text-small text-muted">
                Last run&rsquo;s hash is in memo <Sig value={last.memoSig} label="Memo transaction" />.
              </span>
            </>
          ) : !last ? (
            <>
              <span className="block text-title font-medium">n/a</span>
              <span className="mt-1 block text-small text-muted">No run recorded yet, so there is no run hash to anchor.</span>
            </>
          ) : anchor === "not-configured" ? (
            <>
              <span className="block text-title font-medium">Not configured yet</span>
              <span className="mt-1 block text-small text-muted">
                Runs are hash-chained, but the agent wallet <Address value={AGENT_WALLET} label="Agent wallet" /> is not funded, so no memo has been sent.
              </span>
            </>
          ) : (
            <>
              <span className="block text-title font-medium">Pending</span>
              <span className="mt-1 block text-small text-muted">
                The memo for the last run has not landed yet; it is retried on later runs. Wallet <Address value={AGENT_WALLET} label="Agent wallet" />.
              </span>
            </>
          )}
        </Stat>
      </dl>

      <div className="mt-8">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="face text-title font-semibold">Every scheduled slot since launch</h3>
          <p className="text-small text-muted">
            <Num r={hbCount("ok", "Runs OK")} /> OK · <Num r={hbCount("degraded", "Runs degraded")} /> degraded · <Num r={hbCount("failed", "Runs failed")} /> failed ·{" "}
            <Num r={hbCount("missed", "Slots missed")} /> missed · <Num r={hbCount("late", "Runs started late")} /> late
          </p>
        </div>
        <HeartbeatStrip hb={d.hb} className="mt-4" />
        <p className="mt-3 text-small">
          <Link href="/runs" className="face link inline-flex items-center gap-1 font-semibold">
            All runs, with hashes and calls used <ArrowRight size={12} />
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
 * Field: every watched pool, last 24 h
 * ==================================================================== */

function FieldBand({ d }: { d: Extract<Loaded, { ok: true }> }) {
  const w = { fromMs: d.nowMs - DAY, toMs: d.nowMs };
  const tripped = d.field.filter((l) => l.events.length > 0).length;
  const trippedR = computed({
    id: "field-tripped",
    label: "Pools with a removal alert in the last 24 hours",
    value: tripped,
    unit: "count",
    formula: "count of pools with at least one alert whose CoinGecko block_timestamp is in the last 24 h (index/alerts.json)",
    inputs: [],
  });
  const linesR = computed({
    id: "field-lines",
    label: "Pools drawn (watched now, or alerted in the window)",
    value: d.field.length,
    unit: "count",
    formula: "pools in state/universe.json plus alerted pools no longer in it",
    inputs: [],
  });
  const armedIn = d.armedAtMs !== null && d.armedAtMs > w.fromMs;
  return (
    <section aria-labelledby="field-title" className="mt-12 border-t border-line pt-8">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="field-title" className="face text-h2 font-bold">
          Every watched pool, last 24 hours
        </h2>
        <p className="text-small text-muted">
          <Num r={trippedR} /> of <Num r={linesR} /> pools tripped
        </p>
      </div>
      <p className="human mt-2 max-w-measure text-muted">
        Each hairline is one pool. A notch is a removal; the deeper it cuts, the more of the pool&rsquo;s SOL or USDC side left in that transaction.
      </p>
      <figure className="mt-6">
        <TriplineField lines={d.field} window={w} armedAtMs={d.armedAtMs} spacing={3} amplitude={18} />
        <figcaption className="ledger mt-2 grid grid-cols-3 text-[0.6875rem] text-muted">
          <span>24 h ago, {utcDateTime(w.fromMs)}</span>
          <span className="text-center">{armedIn ? `| Tripwire started watching ${utcTime(d.armedAtMs!)}` : ""}</span>
          <span className="text-right">now, {utcTime(d.nowMs)}</span>
        </figcaption>
      </figure>
      {armedIn ? (
        <p className="mt-3 text-small text-muted">
          Shaded: before Tripwire&rsquo;s first look at the pools. Removals there, and any found during that first look, are labelled &ldquo;found on first look&rdquo; (backfilled).
        </p>
      ) : null}
    </section>
  );
}

/* ======================================================================
 * Feed
 * ==================================================================== */

function Feed({ d }: { d: Extract<Loaded, { ok: true }> }) {
  const total = computed({ id: "alerts-total", label: "Alerts recorded", value: d.totalAlerts, unit: "count", formula: "entries in index/alerts.json", inputs: [] });
  const w = { fromMs: d.nowMs - DAY, toMs: d.nowMs };
  return (
    <section id="feed" aria-labelledby="feed-title" className="mt-12 border-t border-line pt-8">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="feed-title" className="face text-h2 font-bold">
          Removals caught
        </h2>
        <p className="text-small text-muted">
          newest first · {Math.min(FEED_LIMIT, d.views.length)} of <Num r={total} />
        </p>
      </div>
      <p className="mt-2 max-w-measure text-small text-muted">
        Severity and shares are Tripwire computations under policy v1, not CoinGecko fields. Tap any number for its receipt.
      </p>
      {d.views.length === 0 ? (
        <div className="mt-6 rounded-md border border-dashed border-line-strong p-6">
          <h3 className="face font-semibold">No removals caught yet</h3>
          <p className="mt-1 text-small text-muted">Every run is still recorded in the heartbeat above, with or without an alert.</p>
        </div>
      ) : (
        <ol className="mt-6 flex flex-col">
          {d.views.map((v) => (
            <FeedRow key={v.id} v={v} w={w} />
          ))}
        </ol>
      )}
    </section>
  );
}

function FeedRow({ v, w }: { v: AlertView; w: { fromMs: number; toMs: number } }) {
  const a = v.alert;
  return (
    <li className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 border-b border-line py-4 md:grid-cols-[8.5rem_minmax(0,1.3fr)_7rem_minmax(0,1fr)_7rem] md:items-center">
      <div className="col-span-2 flex items-center justify-between gap-2 md:col-span-1 md:block">
        <SeverityBadge severity={a.severity} />
        <span className="ledger text-caption text-muted md:mt-1 md:block">
          <Num r={v.eventAt}>{v.eventAt ? utcDateTime(String(v.eventAt.value)) : "n/a"}</Num>
        </span>
      </div>
      <div className="min-w-0">
        <p className="truncate font-medium">
          <UntrustedText value={v.poolName} />
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted">
          <span className="face">{DEX_LABEL[a.pool.dex]}</span>
          <span className="inline-flex items-center gap-1 text-verified">
            <CheckMark size={12} />
            <Num r={v.verification} className="text-verified">
              checked on Solana
            </Num>
          </span>
          {a.backfilled ? <Tag>found on first look</Tag> : null}
          {a.disputed ? (
            <Tag tone="warning">
              disputed · <Num r={v.disputeRatio} />
            </Tag>
          ) : null}
        </p>
      </div>
      <div className="row-span-2 self-center text-right md:row-span-1 md:text-left">
        <span className="block text-title font-bold leading-none">
          <Num r={v.share} voice="readout" label="Share of the pool's quote side removed" />
        </span>
        <span className="face text-caption text-muted">of the pool removed</span>
      </div>
      <div className="min-w-0 text-small">
        <span className="whitespace-nowrap">
          <Num r={v.quoteRemoved} /> <span className="text-muted">(<Num r={v.quoteRemovedUsd} />)</span>
        </span>
        <div className="mt-2 hidden md:block">
          <Tripline events={[v.event]} window={w} height={28} weight={1.5} marks={false} />
        </div>
      </div>
      <div className="col-span-2 flex items-center justify-between gap-3 md:col-span-1 md:justify-end">
        <div className="w-40 md:hidden">
          <Tripline events={[v.event]} window={w} height={24} weight={1.5} marks={false} />
        </div>
        <Link href={`/alert/${v.id}`} className="face link inline-flex items-center gap-1 whitespace-nowrap text-small font-semibold" aria-label={`Open the alert for transaction ${v.id}`}>
          Open <ArrowRight size={12} />
        </Link>
      </div>
    </li>
  );
}

function Tag({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "warning" }) {
  return (
    <span className={`face inline-flex items-center gap-1 rounded-pill border px-2 py-px text-[0.6875rem] font-semibold uppercase tracking-[0.06em] ${tone === "warning" ? "border-warning text-warning" : "border-line-strong text-muted"}`}>
      {children}
    </span>
  );
}

/* ======================================================================
 * Shared bits
 * ==================================================================== */

function Unreachable({ error }: { error: string }) {
  return (
    <section className="mt-6 rounded-md border border-fault bg-surface p-6" role="alert">
      <h2 className="face text-title font-semibold text-fault">The run log could not be read</h2>
      <p className="mt-1 text-small">The data branch did not answer. Nothing is shown rather than something stale; this page retries within a minute.</p>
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
