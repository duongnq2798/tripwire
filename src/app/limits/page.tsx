import type { Metadata } from "next";
import Link from "next/link";
import { cacheLife } from "next/cache";
import type { ReactNode } from "react";
import type { RunFile } from "../../../agent/types";
import { Address } from "@/components/address";
import { ArrowRight } from "@/components/icons";
import { INDEX_LAG_MINUTES, QUIET_RESCAN_HOURS, QUIET_RESCAN_MAX_HOURS } from "../../../agent/remove-gate";
import { PolicyNum } from "@/components/policy-num";
import { GlossaryTerm } from "@/components/glossary-term";
import { Num } from "@/components/receipt";
import { NotProof } from "@/components/story";
import { getChainHead, getRun, listRuns, type RunIndexEntry } from "@/lib/data";
import { buildHeartbeat, quantiles } from "@/lib/heartbeat";
import { pv } from "@/lib/policy-receipt";
import { computed, fromRecord, type Receipt } from "@/lib/receipts";
import { AGENT_WALLET, SCHEDULE_LABEL } from "@/lib/site";
import { utcDateTime } from "@/lib/time";
import { countOf, plural } from "@/lib/text";
import { AnchorSentence } from "@/components/anchor-sentence";

export const metadata: Metadata = {
  title: "Limits",
  description: "What Tripwire cannot see: two exchanges, the busiest pools only, every 15 minutes (not real-time), public server limits, a call budget. No record does NOT mean a coin is safe. Data by CoinGecko API.",
};

interface Loaded {
  nowMs: number;
  runs: RunIndexEntry[];
  last: RunIndexEntry | null;
  lastRun: RunFile | null;
  anchor: string | null;
  missed: Receipt | null;
  expected: Receipt | null;
}

async function load(): Promise<Loaded | null> {
  const nowMs = Date.now();
  try {
    const [runs, head] = await Promise.all([listRuns(), getChainHead()]);
    const hb = buildHeartbeat(runs.items, nowMs);
    const last = hb.lastRun;
    const lastRun = last ? await getRun(last.slot) : null;
    const missed = computed({
      id: "limits-missed",
      label: "Scheduled slots with no run",
      value: hb.counts.missed,
      unit: "count",
      formula: `scheduled slots since the automatic schedule started (${hb.scheduleStart ?? hb.firstSlot ?? "n/a"}) with no run file 30 minutes after their time, at ${utcDateTime(nowMs)}`,
      inputs: [],
    });
    const expected = computed({
      id: "limits-expected",
      label: "Scheduled slots since the automatic schedule started",
      value: hb.expected,
      unit: "count",
      formula: `scheduled slots (:07 :22 :37 :52 UTC) from ${hb.scheduleStart ?? hb.firstSlot ?? "n/a"} (the first run started by the schedule) to ${utcDateTime(nowMs)}, excluding slots still due`,
      inputs: [],
    });
    return { nowMs, runs: runs.items, last, lastRun, anchor: head?.anchorStatus ?? null, missed, expected };
  } catch {
    return null;
  }
}

// Navigations into this page wait for the server. Its cached render has a 5 min stale time, which Next keeps
// out of the shared App Shell (only 5 min or more qualifies), so instant-navigation validation would flag it
// in dev. Blocking is the intended behaviour: the page is a summary of fresh data.
export const instant = false;

const quietRescan = computed({ id: "quiet-rescan-hours", label: "Hours after which a kept-on-watch pot whose balances did not change is read from CoinGecko again when the run has calls to spare", value: QUIET_RESCAN_HOURS, unit: "count", formula: "QUIET_RESCAN_HOURS in agent/remove-gate.ts", inputs: [] });
const quietRescanMax = computed({ id: "quiet-rescan-max-hours", label: "Hours after which a kept-on-watch pot is read from CoinGecko in any case, even when its balances did not change", value: QUIET_RESCAN_MAX_HOURS, unit: "count", formula: "QUIET_RESCAN_MAX_HOURS in agent/remove-gate.ts", inputs: [] });
const indexLag = computed({ id: "index-lag-minutes", label: "Minutes a later CoinGecko read must follow a balance reading before that reading can be trusted (indexing delay)", value: INDEX_LAG_MINUTES, unit: "count", formula: "INDEX_LAG_MINUTES in agent/remove-gate.ts", inputs: [] });

export default async function LimitsPage() {
  "use cache";
  cacheLife({ stale: 300, revalidate: 900, expire: 86_400 });
  const d = await load();

  const rec = (pointer: string, label: string, value: number | string | null, unit: "count" | "text") =>
    d?.last && d.lastRun ? fromRecord({ ref: d.last.ref, pointer, label, value, unit, recordHash: d.lastRun.hash }) : null;

  // Measured latency over every recorded run (same computation as the home page).
  const samples: number[] = [];
  const inputs: Receipt[] = [];
  for (const r of d?.runs ?? []) {
    r.latencySeconds.forEach((s, i) => {
      samples.push(s);
      if (inputs.length < 40) inputs.push(fromRecord({ ref: r.ref, pointer: `/latency/${i}/seconds`, label: `Latency, run ${r.slot}`, value: s, unit: "seconds", recordHash: r.hash }));
    });
  }
  const q = quantiles(samples);
  const median = q ? computed({ id: "latency-median", label: "Median detection latency (block time to alert commit)", value: q.median, unit: "seconds", formula: "median of run.latency[].seconds over every recorded run", inputs }) : null;
  const p90 = q ? computed({ id: "latency-p90", label: "90th percentile detection latency", value: q.p90, unit: "seconds", formula: "nearest-rank 90th percentile of run.latency[].seconds over every recorded run", inputs }) : null;
  const n = q ? computed({ id: "latency-n", label: "Latency samples (alerts not backfilled)", value: q.n, unit: "count", formula: "count of run.latency[] entries over every recorded run", inputs }) : null;

  const cgUsed = d?.lastRun ? rec("/calls/coingecko/total", "CoinGecko calls in the last run", d.lastRun.calls.coingecko.total, "count") : null;
  const rpcUsed = d?.lastRun ? rec("/calls/rpc/total", "Solana RPC calls in the last run", d.lastRun.calls.rpc.total, "count") : null;
  const universe = d?.lastRun ? rec("/pools/universeSize", "Pools watched in the last run", d.lastRun.pools.universeSize, "count") : null;
  const pendingNow = d?.lastRun ? rec("/pending", "Entries in the last run's pending list (waiting for the Solana RPC)", d.lastRun.pending.length, "count") : null;

  return (
    <main className="mx-auto w-full max-w-frame px-4 pb-16 sm:px-6">
      <section aria-labelledby="limits-title" className="pt-8 pb-10 sm:pt-12 lg:pt-14">
        <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">Limits</p>
        <h1 id="limits-title" className="face mt-3 max-w-[20ch] text-h1 font-bold">
          What Tripwire cannot see
        </h1>
        <p className="mt-4 max-w-measure text-lead">
          Tripwire sees only part of the market, and only every 15 minutes. This page says exactly where its view stops, in plain words, with the measured numbers where there are any. If something here is wrong, the footer has a link to say so.
        </p>
        <p className="human mt-4 max-w-measure text-lead italic">
          No record does NOT mean a <GlossaryTerm id="coin">coin</GlossaryTerm> is safe.
        </p>
      </section>

      <ol className="flex flex-col border-t border-line">
        <Limit n="01" title="Two exchanges, paid in SOL or USDC">
          It watches trading <GlossaryTerm id="pool">pots</GlossaryTerm> on two <GlossaryTerm id="exchanges">exchanges</GlossaryTerm>, PumpSwap and Meteora DAMM v2, paired with <GlossaryTerm id="sol">SOL</GlossaryTerm> or USDC, nothing else. Raydium, Orca, Meteora DLMM, other launchpads and token-to-token pools are not watched.
        </Limit>

        <Limit n="02" title="Only the busiest pools of those two">
          The watch list comes from CoinGecko&rsquo;s megafilter: reported reserve at least <PolicyNum v={pv("/scope/universe/reserveUsdMin", "Universe: minimum reported reserve, in USD", "usd")} /> and 24-hour volume at least{" "}
          <PolicyNum v={pv("/scope/universe/volume24hUsdMin", "Universe: minimum 24-hour volume, in USD", "usd")} />. The last run watched <Num r={universe} /> pools. A coin outside that list gets no answer at all. No record does NOT mean the coin is safe: Tripwire simply does not watch it.
        </Limit>

        <Limit n="03" title="Small removals and old history">
          Removals reported at <PolicyNum v={pv("/scope/minEventVolumeUsd", "Minimum CoinGecko event volume fetched, in USD", "usd")} /> or less are not fetched. CoinGecko&rsquo;s liquidity-events history for these pools starts in mid-2026 (Tripwire&rsquo;s first probe found nothing older than June). On its first scan of a pool Tripwire looks back only{" "}
          <PolicyNum v={pv("/scope/backfillHours", "Look-back on a pool's first scan", "hours")} />, and labels what it finds there <GlossaryTerm id="found-on-first-look">found on first look</GlossaryTerm>.
        </Limit>

        <Limit n="04" title="Scheduled every 15 minutes, not real-time">
          <span className="block">
            GitHub Actions starts the agent {SCHEDULE_LABEL}. GitHub may start a run late or skip it, and CoinGecko needs time to index an event. The heartbeat on the home page draws every slot, missed ones included
            {d?.missed && d.expected ? (
              <>
                : since the automatic schedule started, <Num r={d.missed} /> of <Num r={d.expected} /> scheduled slots were missed
              </>
            ) : null}
            .
          </span>
          <span className="mt-3 block">
            {q ? (
              <>
                Measured from the removal&rsquo;s block time to the alert commit: median <Num r={median} />, 90th percentile <Num r={p90} />, over <Num r={n} /> {plural(countOf(n), "alert")}. Alerts found on first look (backfilled) are not counted.
              </>
            ) : (
              <>Measured latency: n/a, not counted yet (no live, non-backfilled alert has been measured).</>
            )}
          </span>
        </Limit>

        <Limit n="05" title="Confirmed on Solana means one transfer, not a coin">
          &ldquo;Confirmed on Solana&rdquo; means the removal&rsquo;s transfer on Solana&rsquo;s public ledger matches the CoinGecko event: no error, the same signer, the pool program invoked, both vaults moved by the reported amounts. It says nothing about the token&rsquo;s code, holders or future. Severity is a Tripwire computation under the published{" "}
          <Link href="/policy" className="link">
            policy
          </Link>
          , not a CoinGecko field.
        </Limit>

        <Limit n="06" title="Sources can disagree">
          CoinGecko&rsquo;s USD figure for an event can differ from what the chain shows; a pool&rsquo;s reported reserve can lag behind its vaults. When the two differ by more than <PolicyNum v={pv("/rules/D0/ratio", "D0: disagreement ratio, either direction", "ratio")} />, the alert is marked disputed, shows both, and decides on the chain amounts. That is reconciliation, not blame.
        </Limit>

        <Limit n="07" title="Public RPC limits">
          The agent reads transactions from a free public Solana server, paced under <PolicyNum v={pv("/budget/rpcPerSecond", "Solana RPC pacing", "per-second")} />. When that server is busy and says so (code 429), or has not got the transaction yet, the removal waits as pending and is retried for up to{" "}
          <PolicyNum v={pv("/verification/maxPendingRuns", "Retries before a pending check is left pending", "runs")} />
          {pendingNow ? (
            <>
              {" "}(<Num r={pendingNow} /> waiting after the last run)
            </>
          ) : null}
          . Whether the remover sold afterwards (R4) is often &ldquo;n/a&rdquo;: on busy pools CoinGecko&rsquo;s recent trades cover minutes, and the RPC fallback runs for a few removals per run only.
        </Limit>

        <Limit n="08" title="A call budget">
          At most <PolicyNum v={pv("/budget/maxCoinGeckoCallsPerRun", "Maximum CoinGecko calls per run", "count")} /> CoinGecko calls per run
          {cgUsed ? (
            <>
              {" "}(the last run used <Num r={cgUsed} />, plus <Num r={rpcUsed} /> Solana RPC calls)
            </>
          ) : null}
          . Pools not reached roll over to the next run, and the run file says which. To stay within it, a pot kept on watch only because money left it is first checked on Solana for free:
          when both of its balances are exactly what they were at a reading that a later CoinGecko read (at least <Num r={indexLag} /> minutes after it) confirmed, it is not read from CoinGecko
          this run. Any change in either balance brings it back at once, it is read again after <Num r={quietRescan} /> hours when the run has calls to spare (after the busiest pots), and after <Num r={quietRescanMax} /> hours in any case. The run file lists these pots under /pools/quiet. Above <PolicyNum v={pv("/budget/circuitBreakerErrorRate", "CoinGecko error share that ends a run as degraded", "fraction-pct")} /> CoinGecko errors the run stops cleanly and is marked degraded.
        </Limit>

        <Limit n="09" title={d?.anchor === "anchored" ? "Stamped on Solana covers runs, not readings" : "Runs are not yet stamped on Solana"}>
          {d?.anchor === "anchored" ? null : <span className="face mb-2 block font-medium"><AnchorSentence /></span>}
          Every run is hash-chained to the one before. Each run is meant to put its hash on Solana mainnet in a Memo from the agent wallet <Address value={AGENT_WALLET} label="Agent wallet" />.{" "}
          {d?.anchor === "anchored" ? null : (
            <>
              Until those memos land, the chain lives only in a git branch that the project owner controls: an edit to one past record breaks the chain and shows, but
              rewriting the whole chain at once would show only against a copy someone saved earlier.{" "}
            </>
          )}
          {d?.anchor === "anchored" ? (
            <>
              The last run is anchored; its memo is on the run page. A memo proves the run hash existed by that block; it says nothing about whether what the run read was right, and an
              alert is tied to it only through the run record (by id and its decision), not by the alert&rsquo;s own hash.
            </>
          ) : d?.anchor === "pending" ? (
            <>Each run retries its own memo and up to 3 older ones from a queue that keeps the 16 newest unanchored runs (about 4 hours); a run that leaves the queue unanchored gets no memo of its own and is covered only through the hash chain of a later anchored run. Nothing on this site calls a run anchored until its memo lands.</>
          ) : d?.anchor === "failed" ? (
            <>The run page shows the send error. It is retried on later runs while it is among the 16 newest unanchored runs, and nothing on this site calls that run anchored.</>
          ) : (
            <>No memo has been sent: runs read &ldquo;anchoring not configured&rdquo;, and nothing on this site calls them anchored.</>
          )}
        </Limit>

        <Limit n="10" title="This site reads files, not the market">
          The site never calls CoinGecko or Solana and holds no key. It reads the agent&rsquo;s committed files from GitHub and refreshes them at most every 15 minutes, the agent's own cadence. Some alert texts are phrased by a language model under a number lock: every number in them is filled in by code from an evidence row, and no decision depends on the model.
        </Limit>

        <Limit n="11" title="Addresses are not people">
          A remover is a public, pseudonymous address. Tripwire shows it with a link to Solscan and nothing else: no labels, no guesses about who it is or why it withdrew.
        </Limit>

        <Limit n="12" title="It shows what happened, not why">
          <span className="block">Tripwire reports what a transfer did to a pot, with the proof, and gives no financial advice.</span>
          <NotProof className="mt-2" />
        </Limit>
      </ol>

      <nav aria-label="Related" className="mt-12 grid gap-3 sm:grid-cols-3">
        <Card href="/policy" title="The rules" body="Every threshold above, in the published file, with the reason for it." />
        <Card href="/sources" title="Where each number comes from" body="Every element on the site, traced to a CoinGecko endpoint, an RPC method or a Tripwire computation." />
        <Card href="/runs" title="Every run" body="Start times, pools scanned, calls used, status and hash, missed slots included." />
      </nav>
    </main>
  );
}

function Limit({ n, title, children }: { n: string; title: string; children: ReactNode }) {
  return (
    <li className="grid gap-2 border-b border-line py-6 sm:grid-cols-[3.5rem_minmax(0,18rem)_minmax(0,1fr)] sm:gap-6 lg:py-7">
      <span className="ledger text-small text-muted" aria-hidden="true">
        {n}
      </span>
      <h2 className="face text-title font-semibold">{title}</h2>
      <div className="max-w-measure">{children}</div>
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
