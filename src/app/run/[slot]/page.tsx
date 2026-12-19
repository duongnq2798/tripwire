import type { Metadata } from "next";
import { keptRunSlots } from "@/lib/archive";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import type { AlertFile, Finding, RunFile } from "../../../../agent/types";
import { scheduledSlot } from "../../../../agent/schedule";
import { Address, Sig } from "@/components/address";
import { ArrowRight, CheckMark } from "@/components/icons";
import { GlossaryTerm } from "@/components/glossary-term";
import { Num } from "@/components/receipt";
import { NotProof } from "@/components/story";
import { plainReason } from "@/lib/run-reasons";
import { SeverityBadge } from "@/components/severity-badge";
import { UntrustedText } from "@/components/untrusted-text";
import { Empty, Fact, Section, Stat, Tag } from "@/components/runs/bits";
import { FullHash } from "@/components/runs/full-hash";
import { AnchorMark, RunStatusBadge } from "@/components/runs/run-status";
import { VerifyRun, type ChainEntry } from "@/components/runs/verify-run";
import { alertView, type AlertView } from "@/lib/alert-view";
import { getAlert, getRun, listRuns, publicDataBase, publicDataUrl, type RunIndexEntry } from "@/lib/data";
import { LATE_AFTER_MIN, MISSED_AFTER_MIN, quantiles } from "@/lib/heartbeat";
import { computed, fromRecord, type Receipt } from "@/lib/receipts";
import { parseSlotParam, pointer, runHref, runRefOf, slotParam } from "@/lib/run-slot";
import { AGENT_WALLET, githubBlobUrl, REPO_URL, ARCHIVED_AT_MS } from "@/lib/site";
import { slotMs, utcDateTime, utcDay, utcTime } from "@/lib/time";
import { AnchorSentence } from "@/components/anchor-sentence";

type Params = { params: Promise<{ slot: string }> };

const CHAIN_MAX = 96;

export async function generateStaticParams() {
  const runs = await listRuns().catch(() => null);
  const kept = runs ? await keptRunSlots() : new Set<string>();
  const slots = (runs?.items ?? []).filter((r) => kept.has(r.slot)).map((r) => ({ slot: slotParam(r.slot) }));
  // Cache Components needs at least one param; with no run yet, prerender the current slot ("due"/"missed" page).
  return slots.length ? slots : [{ slot: slotParam(scheduledSlot(new Date(ARCHIVED_AT_MS)).slot) }];
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slot } = await params;
  const s = parseSlotParam(slot);
  if (!s) return { title: "Run not found" };
  return {
    title: `Run ${utcTime(slotMs(s))}, ${utcDay(slotMs(s))}`,
    description: `Tripwire's record of the ${utcDateTime(slotMs(s))} scheduled slot: inputs, calls, findings, errors, and its place in the hash chain, verifiable in your browser.`,
  };
}

export default function RunPage({ params }: Params) {
  return (
    <main className="mx-auto w-full max-w-frame px-4 pb-16 sm:px-6">
      <Suspense fallback={<RunSkeleton />}>
        <RunFromParams params={params} />
      </Suspense>
    </main>
  );
}

async function RunFromParams({ params }: Params) {
  const { slot } = await params;
  const s = parseSlotParam(slot);
  if (!s) notFound();
  return <RunView slot={s} />;
}

/* ======================================================================
 * Data
 * ==================================================================== */

type Loaded =
  | { kind: "run"; run: RunFile; ref: string; index: RunIndexEntry[]; views: Map<string, AlertView>; nowMs: number }
  | { kind: "none"; nowMs: number; index: RunIndexEntry[] }
  | { kind: "error"; error: string };

async function load(slot: string): Promise<Loaded> {
  const nowMs = ARCHIVED_AT_MS;
  try {
    const [run, runs] = await Promise.all([getRun(slot), listRuns()]);
    if (!run) return { kind: "none", nowMs, index: runs.items };
    const ids = [...new Set(run.findings.filter((f) => f.alert).map((f) => f.id))];
    const files = (await Promise.all(ids.map((id) => getAlert(id)))).filter((a): a is AlertFile => a !== null);
    return { kind: "run", run, ref: runRefOf(slot), index: runs.items, views: new Map(files.map((a) => [a.id, alertView(a)])), nowMs };
  } catch (e) {
    return { kind: "error", error: e instanceof Error ? e.message.replace(/https?:\/\/\S+/g, "<url>") : "unknown error" };
  }
}

async function RunView({ slot }: { slot: string }) {
  const d = await load(slot);
  if (d.kind === "error") return <Unreachable slot={slot} error={d.error} />;
  if (d.kind === "none") return <NoRun slot={slot} index={d.index} nowMs={d.nowMs} />;
  return <RunBody d={d} dataBase={publicDataBase()} />;
}

/* ======================================================================
 * The run
 * ==================================================================== */

function RunBody({ d, dataBase }: { d: Extract<Loaded, { kind: "run" }>; dataBase: string }) {
  const { run, ref } = d;
  const rec = (ptr: string, label: string, value: number | string | boolean | null, unit: Receipt["unit"]) => fromRecord({ ref, pointer: ptr, label, value, unit, recordHash: run.hash });

  // Chain drawing: follow prev_hash through the index (the walk itself checks every link in the browser).
  const byHash = new Map(d.index.map((r) => [r.hash, r]));
  const chain: ChainEntry[] = [];
  for (let h = run.prevHash; h && chain.length < CHAIN_MAX; ) {
    const r = byHash.get(h);
    if (!r) break;
    chain.push({ slot: r.slot, hash: r.hash, first: r.prevHash === null });
    h = r.prevHash;
  }
  const prev = run.prevHash ? byHash.get(run.prevHash) ?? null : null;
  const next = d.index.find((r) => r.prevHash === run.hash) ?? null;

  const delaySec = Math.round((Date.parse(run.startedAt) - Date.parse(run.scheduledAt)) / 1000);
  const delay = computed({
    id: `delay-${run.slot}`,
    label: "Start delay after the scheduled slot",
    value: Math.max(0, delaySec),
    unit: "seconds",
    formula: "startedAt − scheduledAt",
    inputs: [rec("/startedAt", "Actual start", run.startedAt, "iso"), rec("/scheduledAt", "Scheduled slot time", run.scheduledAt, "iso")],
  });
  const duration = computed({
    id: `duration-${run.slot}`,
    label: "Run duration",
    value: run.durationMs / 1000,
    unit: "seconds",
    formula: "durationMs ÷ 1000",
    inputs: [rec("/durationMs", "Duration in milliseconds", run.durationMs, "count")],
  });
  const late = delaySec > LATE_AFTER_MIN * 60;

  return (
    <>
      <nav aria-label="Runs" className="face flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-6 text-small font-semibold sm:pt-8">
        <Link href="/runs" className="link inline-flex items-center gap-1 text-muted hover:text-ink">
          <ArrowRight size={12} className="rotate-180" /> All runs
        </Link>
        <span className="flex gap-4">
          {prev ? (
            <Link href={runHref(prev.slot)} className="link text-muted hover:text-ink">
              Previous, <span className="ledger">{utcTime(slotMs(prev.slot))}</span>
            </Link>
          ) : null}
          {next ? (
            <Link href={runHref(next.slot)} className="link text-muted hover:text-ink">
              Next, <span className="ledger">{utcTime(slotMs(next.slot))}</span>
            </Link>
          ) : null}
        </span>
      </nav>

      <section aria-labelledby="run-title" className="grid gap-x-14 gap-y-6 pt-5 pb-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,30rem)] lg:grid-rows-[auto_1fr] lg:pt-8">
        <div className="flex flex-col gap-3 lg:col-start-1 lg:row-start-1">
          <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">
            Run record · {utcDay(slotMs(run.slot))} · {run.attempt && run.attempt > 1 ? `re-run, attempt ${run.attempt}` : <>scheduled <GlossaryTerm id="slot">slot</GlossaryTerm></>}
          </p>
          <h1 id="run-title" className="face text-h1 font-bold tracking-[-0.02em]">
            The {utcTime(slotMs(run.slot))} run
          </h1>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <RunStatusBadge status={run.status} className="text-body" />
            {run.statusReasons.length ? (
              <span className="face text-small text-muted">
                {run.status === "DEGRADED" ? (
                  <>
                    <GlossaryTerm id="degraded">finished, some work left for the next check</GlossaryTerm>:{" "}
                  </>
                ) : null}
                {run.statusReasons.map((raw, i) => (
                  <span key={i}>
                    {i ? "; " : null}
                    <Num r={rec(`/statusReasons/${i}`, "Status reason, as recorded", raw, "text")} className="face text-muted">
                      {plainReason(raw)}
                    </Num>
                  </span>
                ))}
              </span>
            ) : null}
          </p>
          <p className="text-small text-muted">
            Started <Num r={delay} /> after its slot{late ? " (late)" : ""}, ran <Num r={duration} />.
          </p>
        </div>

        <div className="flex flex-col gap-4 lg:col-start-1 lg:row-start-2">
          <p className="max-w-measure text-lead">
            In plain words: this run checked <Num r={rec("/pools/scanned", "Pools scanned", run.pools.scanned, "count")} /> of the <Num r={rec("/pools/universeSize", "Pools in the universe", run.pools.universeSize, "count")} /> watched{" "}
            <GlossaryTerm id="pool">pots</GlossaryTerm>
            {run.pools.quiet?.length ? (
              <>
                {" "}(and found{" "}
                <Num r={computed({ id: `quiet-${run.slot}`, label: "Kept-on-watch pots whose Solana balances matched a confirmed earlier reading (not read from CoinGecko)", value: run.pools.quiet.length, unit: "count", formula: "length of /pools/quiet", inputs: [] })} /> more whose balances on Solana had not changed, so they were not read from CoinGecko)
              </>
            ) : null}{" "}
            in <Num r={duration} />, decided on{" "}
            <Num r={computed({ id: `findings-${run.slot}`, label: "Findings in this run", value: run.findings.length, unit: "count", formula: "length of /findings", inputs: [] })} /> {plural(run.findings.length, "removal", "removals")} of money, and posted{" "}
            <Num r={computed({ id: `alerts-${run.slot}`, label: "Alerts posted by this run", value: run.alerts.length, unit: "count", formula: "length of /alerts", inputs: [] })} /> {plural(run.alerts.length, "alert", "alerts")}
            {run.pending.length ? (
              <>
                ;{" "}
                <Num r={computed({ id: `pending-${run.slot}`, label: "Removals left waiting for Solana (retried next run)", value: run.pending.length, unit: "count", formula: "length of /pending", inputs: [] })} />{" "}
                {plural(run.pending.length, "removal waits", "removals wait")} for a retry
              </>
            ) : null}
            .
          </p>
          <p className="text-small text-muted">
            It used <Num r={rec("/calls/coingecko/total", "CoinGecko API calls", run.calls.coingecko.total, "count")} /> CoinGecko calls and{" "}
            <Num r={rec("/calls/rpc/total", "Solana RPC calls", run.calls.rpc.total, "count")} /> Solana lookups.
          </p>
          <p className="human max-w-measure text-muted">
            Each run&rsquo;s record carries the fingerprint of the run before, so nobody can edit an old one unnoticed. Verify re-downloads the records into your browser and checks those fingerprints, so you do not have to trust this site.
          </p>
          <p className="face flex flex-wrap gap-x-5 gap-y-1 text-small font-semibold">
            <a className="link inline-flex items-center gap-1" href={publicDataUrl(ref)} target="_blank" rel="noopener noreferrer">
              Open the run record (JSON) <ArrowRight size={12} />
            </a>
            <a className="link text-muted" href={githubBlobUrl(ref)} target="_blank" rel="noopener noreferrer">
              on GitHub
            </a>
          </p>
          <dl className="mt-2 grid gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-2">
            <Stat term="Scheduled · started">
              <span className="ledger block text-title font-medium">
                <Num r={rec("/scheduledAt", "Scheduled slot time", run.scheduledAt, "iso")}>{utcTime(run.scheduledAt)}</Num>
              </span>
              <span className="mt-1 block text-small">
                started <Num r={rec("/startedAt", "Actual start", run.startedAt, "iso")}>{utcTime(run.startedAt)}</Num>
              </span>
              <span className="mt-1 block text-small text-muted">
                {late ? `Late: started more than ${LATE_AFTER_MIN} min after its slot. ` : ""}
                {TRIGGER[run.trigger]}
              </span>
            </Stat>
            <Stat term="Duration">
              <span className="block text-title font-medium">
                <Num r={duration} />
              </span>
              <span className="mt-1 block text-small text-muted">
                Finished <Num r={rec("/finishedAt", "Finished", run.finishedAt, "iso")}>{utcTime(run.finishedAt)}</Num>
              </span>
            </Stat>
            <Stat term="Pools">
              <span className="block text-title font-medium">
                <Num r={rec("/pools/scanned", "Pools scanned", run.pools.scanned, "count")} /> <span className="text-muted">of</span>{" "}
                <Num r={rec("/pools/universeSize", "Pools in the universe", run.pools.universeSize, "count")} />
              </span>
              <span className="mt-1 block text-small text-muted">
                <Num r={computed({ id: `skipped-${run.slot}`, label: "Pools skipped", value: run.pools.skipped.length, unit: "count", formula: "length of /pools/skipped", inputs: [] })} /> skipped ·{" "}
                <Num r={computed({ id: `rollover-${run.slot}`, label: "Pools rolled over to the next run (call cap)", value: run.pools.rollover.length, unit: "count", formula: "length of /pools/rollover", inputs: [] })} /> rolled over
              </span>
            </Stat>
            <Stat term="Solana anchor">
              <AnchorMark status={run.anchor?.status ?? "pending"} className="text-small font-semibold" />
              <span className="mt-1 block text-small text-muted">
                {run.memoSig ? (
                  <>
                    Memo <Sig value={run.memoSig} label="Memo transaction" /> from the agent wallet.
                  </>
                ) : (
                  <>
                    <AnchorSentence /> The run is hash-chained meanwhile; wallet <Address value={AGENT_WALLET} label="Agent wallet" />.
                  </>
                )}
              </span>
            </Stat>
          </dl>
        </div>

        <article aria-labelledby="verify-title" className="rounded-md border border-line-strong bg-surface p-5 sm:p-6 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="verify-title" className="face text-title font-bold">
              Verify this run
            </h2>
            <AnchorMark status={run.anchor?.status ?? "pending"} className="text-caption" />
          </div>
          <div className="mt-4">
            <VerifyRun dataBase={dataBase} slot={run.slot} chain={chain} anchorStatus={run.anchor?.status ?? "pending"} memoSig={run.memoSig} isFirst={run.prevHash === null} />
          </div>
        </article>
      </section>


      <Findings d={d} rec={rec} />

      <div className="mt-16 border-t-2 border-ink pt-6">
        <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">The proof</p>
        <h2 className="face mt-1 text-h2 font-bold">For auditors and developers</h2>
        <p className="mt-2 max-w-measure text-small text-muted">What the run read, every call it made, what went wrong, and the fingerprints that chain it to the run before.</p>
      </div>
      <Inputs run={run} />
      <Pools run={run} rec={rec} />
      <Calls run={run} rec={rec} />
      <Problems run={run} rec={rec} />
      <Latency run={run} rec={rec} />
      <Chain run={run} prev={prev} next={next} rec={rec} />
      <Attempts run={run} rec={rec} />
    </>
  );
}

type Rec = (ptr: string, label: string, value: number | string | boolean | null, unit: Receipt["unit"]) => Receipt;

const TRIGGER: Record<RunFile["trigger"], string> = {
  schedule: "Started by the 15-minute schedule (dispatched by the ticker workflow on GitHub Actions).",
  dispatch: "Started by hand on GitHub Actions (workflow dispatch).",
  local: "Started by hand on the builder's machine, not by the schedule.",
  fixtures: "Offline run over recorded responses (fixtures), not live data.",
};

/* ---------------- Findings ---------------- */

function Findings({ d, rec }: { d: Extract<Loaded, { kind: "run" }>; rec: Rec }) {
  const { run } = d;
  const st = run.stats;
  return (
    <Section
      id="findings"
      title="What it found"
      aside={
        st ? (
          <>
            <Num r={rec("/stats/removalTxs", "Removal transactions seen", st.removalTxs, "count")} /> removal txs ·{" "}
            <Num r={rec("/stats/verified", "Confirmed on Solana", st.verified, "count")} /> confirmed on Solana ·{" "}
            <Num r={rec("/stats/alreadyKnown", "Already decided in an earlier run", st.alreadyKnown, "count")} /> already known
          </>
        ) : null
      }
      lede="Every removal decided in this run, alerted or not. The level is a Tripwire computation under the published policy."
    >
      {run.findings.length === 0 ? (
        <Empty title="No findings in this run">No new removal transaction reached a decision. The run is still recorded and chained, so its silence can be checked too.</Empty>
      ) : (
        <ol className="flex flex-col border-t border-line">
          {run.findings.map((f, i) => (
            <FindingRow key={f.id + i} f={f} i={i} v={d.views.get(f.id) ?? null} rec={rec} />
          ))}
        </ol>
      )}
      {run.findings.length ? <NotProof className="mt-4 max-w-measure" /> : null}
    </Section>
  );
}

function FindingRow({ f, i, v, rec }: { f: Finding; i: number; v: AlertView | null; rec: Rec }) {
  const outcome = f.alert ? null : f.type === "unverified" ? "Not confirmed on Solana: not alerted" : f.suppressedReason ? `Not alerted: ${f.suppressedReason}` : "Logged only";
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 border-b border-line py-3.5 md:grid-cols-[9rem_minmax(0,1.4fr)_minmax(0,1fr)_7rem] md:items-center">
      <div className="col-span-2 flex items-center gap-3 md:col-span-1 md:block">
        {f.severity ? <SeverityBadge severity={f.severity} /> : <span className="face text-small font-semibold text-muted">No trigger</span>}
        <span className="face block text-caption text-muted md:mt-1">{f.type === "refill" ? "refill" : f.type === "unverified" ? "unverified removal" : "removal"}</span>
      </div>
      <div className="min-w-0">
        <p className="truncate font-medium">{v ? <UntrustedText value={v.poolName} /> : <Address value={f.pool} label="Pool" />}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted">
          <span>
            <span className="face">transfer ID</span> <Sig value={f.txSig} label="Transaction" />
          </span>
          {f.type !== "unverified" && v ? (
            <span className="inline-flex items-center gap-1 text-verified">
              <CheckMark size={12} />
              <Num r={v.verification} className="face text-verified">
                confirmed on Solana
              </Num>
            </span>
          ) : null}
          {f.backfilled ? <Tag>found on first look</Tag> : null}
          {f.disputed ? <Tag tone="warning">disputed</Tag> : null}
        </p>
      </div>
      <div className="row-start-2 min-w-0 text-small md:row-start-auto">
        {outcome ? (
          <span className="ledger text-caption text-muted [overflow-wrap:anywhere]">
            <Num r={rec(pointer("findings", i, f.alert ? "alert" : "suppressedReason"), "Decision for this finding", f.alert ? true : f.suppressedReason ?? (f.type === "unverified" ? "UNVERIFIED" : null), f.alert ? "bool" : "text")}>
              {outcome}
            </Num>
          </span>
        ) : v ? (
          <span>
            <Num r={v.share} label="Share of the pool's quote side removed" className="font-semibold" /> <span className="text-muted">of the pool removed</span>
          </span>
        ) : (
          <span className="text-muted">Alerted</span>
        )}
      </div>
      <div className="row-start-2 text-right md:row-start-auto">
        {f.alert ? (
          <Link href={`/alert/${f.id}`} className="face link inline-flex items-center gap-1 whitespace-nowrap text-small font-semibold" aria-label={`Open the alert for transaction ${f.txSig}`}>
            Alert <ArrowRight size={12} />
          </Link>
        ) : null}
      </div>
    </li>
  );
}

/* ---------------- Inputs ---------------- */

function Inputs({ run }: { run: RunFile }) {
  return (
    <Section id="inputs" title="What it read" lede="The exact inputs of the decision step are stored beside the run, so anyone can replay it and get the same findings.">
      <dl className="border-t border-line">
        <Fact term="Policy">
          <Link href="/policy" className="link ledger">
            {run.policyVersion}
          </Link>
        </Fact>
        <Fact term="Agent code">
          {run.agentCommit ? (
            <a className="link ledger" href={`${REPO_URL}/commit/${encodeURIComponent(run.agentCommit)}`} target="_blank" rel="noopener noreferrer" title={run.agentCommit}>
              {run.agentCommit.slice(0, 12)}…
            </a>
          ) : (
            <span className="text-muted">not recorded (run outside a git checkout)</span>
          )}
        </Fact>
        <Fact term="Trigger">
          <span className="ledger">{run.trigger}</span> <span className="text-muted">· {TRIGGER[run.trigger]}</span>
        </Fact>
        <InputFile term="Observations" refPath={run.inputs.observationsRef} sha={run.inputs.observationsSha256} what="every CoinGecko and Solana value decide() read" />
        <InputFile term="Previous state" refPath={run.inputs.prevStateRef} sha={run.inputs.prevStateSha256} what="open cases and decided transactions before this run" />
        {run.decideStateNextSha256 ? (
          <Fact term="State after">
            <FullHash value={run.decideStateNextSha256} label="sha256 of decide()'s next state" />
            <span className="mt-1 block text-caption text-muted">sha256 of decide()&rsquo;s next state; replay checks it too.</span>
          </Fact>
        ) : null}
        <Fact term="Replay it">
          <code className="ledger rounded-sm bg-surface-2 px-2 py-1 text-small">pnpm replay {run.slot}</code>
          <span className="mt-1 block text-caption text-muted">Re-runs decide() on the stored inputs and diffs against the findings above.</span>
        </Fact>
      </dl>
    </Section>
  );
}

function InputFile({ term, refPath, sha, what }: { term: string; refPath: string; sha: string; what: string }) {
  return (
    <Fact term={term}>
      {refPath ? (
        <>
          <a className="link ledger [overflow-wrap:anywhere]" href={publicDataUrl(refPath)} target="_blank" rel="noopener noreferrer">
            {refPath}
          </a>
          <span className="mt-1 block text-caption text-muted">{what}; sha256 of its canonical JSON:</span>
          <FullHash value={sha} label={`sha256 of ${term}`} className="mt-1" tone="muted" />
        </>
      ) : (
        <span className="text-muted">not stored for this run</span>
      )}
    </Fact>
  );
}

/* ---------------- Pools ---------------- */

function Pools({ run, rec }: { run: RunFile; rec: Rec }) {
  const groups = new Map<string, { idx: number[]; pools: string[] }>();
  run.pools.skipped.forEach((s, i) => {
    const g = groups.get(s.reason) ?? { idx: [], pools: [] };
    g.idx.push(i);
    g.pools.push(s.pool);
    groups.set(s.reason, g);
  });
  return (
    <Section
      id="pools"
      title="Pools"
      aside={
        <>
          <Num r={rec("/pools/scanned", "Pools scanned", run.pools.scanned, "count")} /> scanned of <Num r={rec("/pools/universeSize", "Pools in the universe", run.pools.universeSize, "count")} />
        </>
      }
    >
      {groups.size === 0 && run.pools.rollover.length === 0 ? (
        <p className="text-small text-muted">No pool was skipped or rolled over: every watched pool was scanned.</p>
      ) : (
        <div className="flex flex-col gap-4">
          {[...groups.entries()].map(([reason, g]) => (
            <details key={reason} className="rounded-md border border-line bg-surface p-4">
              <summary className="face cursor-pointer text-small font-semibold">
                <Num r={computed({ id: `skip-${run.slot}-${reason}`, label: `Pools skipped: ${reason}`, value: g.pools.length, unit: "count", formula: `count of /pools/skipped entries with reason "${reason}"`, inputs: [] })} /> skipped:{" "}
                <span className="ledger font-normal">{reason}</span>
              </summary>
              <ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-small sm:grid-cols-4">
                {g.pools.map((p) => (
                  <li key={p}>
                    <Address value={p} label="Skipped pool" />
                  </li>
                ))}
              </ul>
            </details>
          ))}
          {run.pools.rollover.length ? (
            <details className="rounded-md border border-line bg-surface p-4">
              <summary className="face cursor-pointer text-small font-semibold">
                <Num r={computed({ id: `roll-${run.slot}`, label: "Pools rolled over to the next run", value: run.pools.rollover.length, unit: "count", formula: "length of /pools/rollover", inputs: [] })} /> rolled
                over to the next run (call cap reached; picked up first next time)
              </summary>
              <ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-small sm:grid-cols-4">
                {run.pools.rollover.map((p) => (
                  <li key={p}>
                    <Address value={p} label="Rolled-over pool" />
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      )}
    </Section>
  );
}

/* ---------------- Calls ---------------- */

function Calls({ run, rec }: { run: RunFile; rec: Rec }) {
  const cg = Object.entries(run.calls.coingecko.byEndpoint).sort((a, b) => b[1].count - a[1].count);
  const rpc = Object.entries(run.calls.rpc.byMethod).sort((a, b) => b[1].count - a[1].count);
  return (
    <Section
      id="calls"
      title="Calls used"
      aside={
        <>
          CoinGecko <Num r={rec("/calls/coingecko/total", "CoinGecko API calls", run.calls.coingecko.total, "count")} /> · Solana RPC{" "}
          <Num r={rec("/calls/rpc/total", "Solana RPC calls", run.calls.rpc.total, "count")} />
        </>
      }
      lede="Each run has a hard cap on CoinGecko calls; pools it cannot reach roll over to the next run, first in line."
    >
      <div className="grid gap-6 lg:grid-cols-2">
        <CallTable
          title="CoinGecko API"
          note={
            <Num r={rec("/calls/coingecko/capped", "Call cap reached this run", run.calls.coingecko.capped, "bool")}>
              {run.calls.coingecko.capped ? "Cap reached this run" : "Cap not reached"}
            </Num>
          }
          rows={cg.map(([k, v]) => ({ key: k, v, base: ["calls", "coingecko", "byEndpoint", k] }))}
          rec={rec}
        />
        <CallTable title="Solana RPC" rows={rpc.map(([k, v]) => ({ key: k, v, base: ["calls", "rpc", "byMethod", k] }))} rec={rec} />
      </div>
    </Section>
  );
}

function CallTable({ title, note, rows, rec }: { title: string; note?: ReactNode; rows: Array<{ key: string; v: { count: number; errors: number; status429: number }; base: string[] }>; rec: Rec }) {
  return (
    <div className="min-w-0 rounded-md border border-line bg-surface">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-3">
        <h3 className="face font-semibold">{title}</h3>
        {note ? <span className="text-caption text-muted">{note}</span> : null}
      </div>
      {rows.length === 0 ? (
        <p className="px-4 py-3 text-small text-muted">No calls recorded.</p>
      ) : (
        <table className="w-full table-fixed text-small">
          <thead>
            <tr className="face text-left text-caption text-muted">
              <th scope="col" className="px-4 py-2 font-semibold">
                Endpoint
              </th>
              <th scope="col" className="w-[4.5rem] py-2 pr-3 text-right font-semibold">
                Calls
              </th>
              <th scope="col" className="w-[4.5rem] py-2 pr-3 text-right font-semibold">
                Errors
              </th>
              <th scope="col" className="w-[3.5rem] py-2 pr-4 text-right font-semibold">
                429s
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="border-t border-line align-top">
                <th scope="row" className="ledger px-4 py-2 text-left text-caption font-normal [overflow-wrap:anywhere]">
                  {r.key}
                </th>
                <td className="py-2 pr-3 text-right">
                  <Num r={rec(pointer(...r.base, "count"), `Calls to ${r.key}`, r.v.count, "count")} />
                </td>
                <td className="py-2 pr-3 text-right">
                  <Num r={rec(pointer(...r.base, "errors"), `Errors from ${r.key}`, r.v.errors, "count")} className={r.v.errors ? "text-fault" : ""} />
                </td>
                <td className="py-2 pr-4 text-right">
                  <Num r={rec(pointer(...r.base, "status429"), `HTTP 429 from ${r.key}`, r.v.status429, "count")} className={r.v.status429 ? "text-warning" : ""} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/* ---------------- Errors, unverified, pending, notes ---------------- */

/**
 * Failed lookups counted in the call table (retried, or left for the next run). The Errors list holds only the
 * failures that changed what the run did, so it can be empty while some calls failed: say both, never "no errors".
 */
function callFailures(run: RunFile, rec: Rec): { failed: Receipt; busy: Receipt } | null {
  const rows = [
    ...Object.entries(run.calls.coingecko.byEndpoint).map(([k, v]) => ({ base: ["calls", "coingecko", "byEndpoint", k], v })),
    ...Object.entries(run.calls.rpc.byMethod).map(([k, v]) => ({ base: ["calls", "rpc", "byMethod", k], v })),
  ].filter((r) => r.v.errors > 0 || r.v.status429 > 0);
  if (!rows.length) return null;
  const errIn = rows.filter((r) => r.v.errors > 0).map((r) => rec(pointer(...r.base, "errors"), `Errors from ${r.base[3]}`, r.v.errors, "count"));
  const busyIn = rows.filter((r) => r.v.status429 > 0).map((r) => rec(pointer(...r.base, "status429"), `HTTP 429 from ${r.base[3]}`, r.v.status429, "count"));
  const failed = computed({ id: `run-call-errors-${run.slot}`, label: "Lookups that failed in this run (all endpoints)", value: rows.reduce((t, r) => t + r.v.errors, 0), unit: "count", formula: "sum of calls.*.errors", inputs: errIn });
  const busy = computed({ id: `run-call-429-${run.slot}`, label: "Of those, refused because the server was busy (HTTP 429)", value: rows.reduce((t, r) => t + r.v.status429, 0), unit: "count", formula: "sum of calls.*.status429", inputs: busyIn });
  return { failed, busy };
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

function Problems({ run, rec }: { run: RunFile; rec: Rec }) {
  const notes = run.notes ?? [];
  const calls = callFailures(run, rec);
  const failedN = typeof calls?.failed.value === "number" ? calls.failed.value : 0;
  const busyN = typeof calls?.busy.value === "number" ? calls.busy.value : 0;
  const callLine = calls && failedN > 0 ? (
    <p className="text-small text-muted">
      <Num r={calls.failed} /> {plural(failedN, "lookup", "lookups")} failed
      {busyN > 0 ? (
        <>
          {" "}
          (<Num r={calls.busy} /> because the free public server was busy, code 429)
        </>
      ) : null}
      ; failed lookups are retried, in this run or the next. See the call table above.
    </p>
  ) : null;
  return (
    <Section id="errors" title="Errors and notes" lede="What went wrong or was left for later, as the agent wrote it.">
      <div className="grid gap-6 lg:grid-cols-2">
        <div>
          <h3 className="face mb-2 font-semibold">Errors</h3>
          {run.errors.length === 0 ? (
            callLine ?? <p className="text-small text-muted">No errors recorded, and no lookup failed.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {run.errors.map((e, i) => (
                <li key={i} className="rounded-sm border-l-2 border-fault bg-surface px-3 py-2 text-small">
                  <span className="face font-semibold">{e.stage}</span>
                  {e.pool ? (
                    <>
                      {" "}
                      · <Address value={e.pool} label="Pool" />
                    </>
                  ) : null}
                  <span className="ledger mt-0.5 block text-caption text-muted [overflow-wrap:anywhere]">{e.message}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex flex-col gap-5">
          <div>
            <h3 className="face mb-2 font-semibold">Waiting for Solana</h3>
            {run.pending.length === 0 ? (
              <p className="text-small text-muted">No verification left pending.</p>
            ) : (
              <ul className="flex flex-col gap-1.5 text-small">
                {run.pending.map((p) => (
                  <li key={p.txSig}>
                    tx <Sig value={p.txSig} label="Pending transaction" /> in pool <Address value={p.pool} label="Pool" /> <span className="ledger block text-caption text-muted">{p.reason}; retried next run</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h3 className="face mb-2 font-semibold">Not confirmed on Solana</h3>
            {run.unverified.length === 0 ? (
              <p className="text-small text-muted">Every removal CoinGecko reported matched its Solana transaction.</p>
            ) : (
              <ul className="flex flex-col gap-1.5 text-small">
                {run.unverified.map((u) => (
                  <li key={u.txSig}>
                    tx <Sig value={u.txSig} label="Unverified transaction" /> in pool <Address value={u.pool} label="Pool" />{" "}
                    <span className="ledger block text-caption text-muted">{u.reasons.join("; ")}; not alerted</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {notes.length ? (
            <div>
              <h3 className="face mb-2 font-semibold">Notes</h3>
              <ul className="flex flex-col gap-1 text-small text-muted">
                {notes.map((n, i) => (
                  <li key={i} className="ledger text-caption [overflow-wrap:anywhere]">
                    {n}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </div>
    </Section>
  );
}

/* ---------------- Latency ---------------- */

function Latency({ run, rec }: { run: RunFile; rec: Rec }) {
  const rows = run.latency.map((l, i) => ({ l, r: rec(`/latency/${i}/seconds`, "Detection latency (block time to alert commit)", l.seconds, "seconds") }));
  const q = quantiles(run.latency.map((l) => l.seconds));
  const median = q
    ? computed({ id: `lat-med-${run.slot}`, label: "Median detection latency in this run", value: q.median, unit: "seconds", formula: "median of /latency[].seconds", inputs: rows.map((x) => x.r) })
    : null;
  return (
    <Section
      id="latency"
      title="Measured latency"
      aside={median ? <>median <Num r={median} /></> : null}
      lede="From the removal's block time on CoinGecko to the moment this run committed the alert. Alerts found on first look (backfilled) are not measured: they were not caught live."
    >
      {rows.length === 0 ? (
        <p className="text-small text-muted">n/a, not counted: no live (non-backfilled) alert was committed in this run.</p>
      ) : (
        <ul className="grid gap-x-6 gap-y-1.5 text-small sm:grid-cols-2 lg:grid-cols-3">
          {rows.map(({ l, r }) => (
            <li key={l.txSig} className="flex items-baseline justify-between gap-3 border-b border-line py-1.5">
              <span className="text-muted">
                tx <Sig value={l.txSig} label="Alerted transaction" />
              </span>
              <Num r={r} />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/* ---------------- Chain ---------------- */

function Chain({ run, prev, next, rec }: { run: RunFile; prev: RunIndexEntry | null; next: RunIndexEntry | null; rec: Rec }) {
  return (
    <Section id="chain" title="Hash chain" lede="This run's hash covers everything above except the memo fields, and carries the previous run's hash inside it. Change one byte anywhere and every later hash stops matching.">
      <dl className="border-t border-line">
        <Fact term="prev_hash">
          {run.prevHash ? (
            <>
              <FullHash value={run.prevHash} label="Previous run hash" tone="muted" />
              <span className="mt-1 block text-caption text-muted">
                {prev ? (
                  <>
                    The hash of the{" "}
                    <Link className="link" href={runHref(prev.slot)}>
                      {utcTime(slotMs(prev.slot))} run
                    </Link>
                    .
                  </>
                ) : (
                  "An earlier run that is not in the current index (an archived attempt of a re-run slot)."
                )}
              </span>
            </>
          ) : (
            <span className="text-muted">null: this is the first run of the chain.</span>
          )}
        </Fact>
        <Fact term="hash">
          <FullHash value={run.hash} label="This run's hash" />
          <span className="mt-1 block text-caption text-muted">
            sha256 of the run&rsquo;s canonical JSON without <span className="ledger">hash</span>, <span className="ledger">memoSig</span> and <span className="ledger">anchor</span>.
            {next ? (
              <>
                {" "}
                The{" "}
                <Link className="link" href={runHref(next.slot)}>
                  {utcTime(slotMs(next.slot))} run
                </Link>{" "}
                carries it as its prev_hash.
              </>
            ) : null}
          </span>
        </Fact>
        <Fact term="Memo">
          {run.anchor?.memo ? <span className="ledger block text-caption [overflow-wrap:anywhere]">{run.anchor.memo}</span> : null}
          <span className="mt-1 block">
            <AnchorMark status={run.anchor?.status ?? "pending"} className="text-small" />
          </span>
          <span className="mt-1 block text-caption text-muted">
            {run.memoSig ? (
              <>
                Signed by the agent wallet <Address value={AGENT_WALLET} label="Agent wallet" /> in <Sig value={run.memoSig} label="Memo transaction" />.
              </>
            ) : run.anchor?.status === "not-configured" ? (
              <>
                Not sent yet (see above). This is the memo the agent will send from <Address value={AGENT_WALLET} label="Agent wallet" />; until then, nothing about this run is on Solana.
              </>
            ) : (
              <>
                Not stamped yet (see above). Tried <Num r={rec("/anchor/attempts", "Memo attempts", run.anchor?.attempts ?? 0, "count")} /> {plural(run.anchor?.attempts ?? 0, "time", "times")} so far; retried on later runs while it is among the 16 newest unanchored runs.
                {run.anchor?.lastError ? <span className="ledger block [overflow-wrap:anywhere]">Technical: {run.anchor.lastError}</span> : null}
              </>
            )}
          </span>
        </Fact>
      </dl>
    </Section>
  );
}

/* ---------------- Archived attempts ---------------- */

function Attempts({ run, rec }: { run: RunFile; rec: Rec }) {
  const atts = run.rerunOf ?? [];
  return (
    <Section id="attempts" title="Earlier attempts of this slot" lede="A slot run again keeps its earlier attempts unchanged, so their hashes stay valid and no alert is posted twice.">
      {atts.length === 0 ? (
        <p className="text-small text-muted">None: this slot ran once.</p>
      ) : (
        <ol className="flex flex-col border-t border-line">
          {atts.map((a, i) => (
            <li key={a.ref} className="grid gap-x-6 gap-y-1 border-b border-line py-3 text-small sm:grid-cols-[12rem_minmax(0,1fr)]">
              <span className="face font-semibold">
                Attempt <Num r={rec(`/rerunOf/${i}/attempt`, "Attempt number", a.attempt, "count")} />
                <span className="block text-caption font-normal text-muted">
                  started <Num r={rec(`/rerunOf/${i}/startedAt`, "Attempt start", a.startedAt, "iso")}>{utcTime(a.startedAt)}</Num>
                </span>
              </span>
              <span className="min-w-0">
                <a className="link ledger [overflow-wrap:anywhere]" href={publicDataUrl(a.ref)} target="_blank" rel="noopener noreferrer">
                  {a.ref}
                </a>
                <FullHash value={a.hash} label={`Hash of attempt ${a.attempt}`} tone="muted" className="mt-1" />
                <span className="mt-1 block text-caption text-muted">
                  <Num r={computed({ id: `att-alerts-${run.slot}-${i}`, label: `Alerts written by attempt ${a.attempt}`, value: a.alerts.length, unit: "count", formula: `length of /rerunOf/${i}/alerts`, inputs: [] })} />{" "}
                  alerts written, kept as they are · {a.memoSig ? <Sig value={a.memoSig} label="Memo of the attempt" /> : "not anchored"}
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

/* ======================================================================
 * Other states
 * ==================================================================== */

function NoRun({ slot, index, nowMs }: { slot: string; index: RunIndexEntry[]; nowMs: number }) {
  const t = slotMs(slot);
  const first = index[0]?.slot ?? null;
  const scheduleStart = index.find((r) => r.trigger === "schedule")?.slot ?? null;
  const state =
    !first || slot < first ? "before" : scheduleStart && slot < scheduleStart ? "by-hand" : t > nowMs ? "future" : nowMs - t < MISSED_AFTER_MIN * 60_000 ? "due" : "missed";
  const words = {
    before: { title: "Before launch", body: "Tripwire was not running yet at this slot, so there is no record to show." },
    "by-hand": { title: "Before the schedule", body: "At this slot the automatic schedule was not switched on yet (the agent was started by hand), so no run was due. It is not counted as missed." },
    future: { title: "Not yet", body: "This slot is in the future. Runs are scheduled every 15 minutes, not real-time." },
    due: { title: "Due", body: `The run for this slot has not committed its record yet. A slot with no record ${MISSED_AFTER_MIN} minutes after its time is counted as missed.` },
    missed: { title: "Missed", body: "No run record exists for this slot. The heartbeat on /runs counts it as missed, and the watchdog opens an issue when runs stop." },
  }[state];
  return (
    <section aria-labelledby="norun-title" className="pt-8">
      <Link href="/runs" className="face link inline-flex items-center gap-1 text-small font-semibold text-muted hover:text-ink">
        <ArrowRight size={12} className="rotate-180" /> All runs
      </Link>
      <p className="face mt-6 text-caption font-semibold uppercase tracking-[0.08em] text-muted">Slot {utcDateTime(t)}</p>
      <h1 id="norun-title" className="face mt-2 text-h1 font-bold">
        {words.title}
      </h1>
      <div className="mt-5 max-w-measure">
        <Empty title="No run record for this slot">{words.body}</Empty>
      </div>
    </section>
  );
}

function Unreachable({ slot, error }: { slot: string; error: string }) {
  return (
    <section className="mt-8 rounded-md border border-fault bg-surface p-6" role="alert">
      <h1 className="face text-title font-semibold text-fault">The run record for {utcDateTime(slotMs(slot))} could not be read</h1>
      <p className="mt-1 text-small">The data branch did not answer. Nothing is shown rather than something stale; this page retries within five minutes.</p>
      <p className="ledger mt-3 text-caption text-muted [overflow-wrap:anywhere]">{error}</p>
    </section>
  );
}

function RunSkeleton() {
  return (
    <div aria-hidden="true" className="pt-8">
      <div className="h-4 w-24 rounded-sm bg-surface-2" />
      <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]">
        <div className="flex flex-col gap-4">
          <div className="h-3 w-40 rounded-sm bg-surface-2" />
          <div className="h-12 w-72 max-w-full rounded-sm bg-surface-2" />
          <div className="h-24 w-full rounded-sm bg-surface-2" />
        </div>
        <div className="h-80 rounded-md border border-line bg-surface" />
      </div>
    </div>
  );
}
