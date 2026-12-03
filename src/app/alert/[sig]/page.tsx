import type { Metadata } from "next";
import Link from "next/link";
import { cacheLife } from "next/cache";
import { Suspense, type ReactNode } from "react";
import type { AftermathFile, AlertFile, Case, PendingVerification, SeenTx } from "../../../../agent/types";
import { Address, Hash, Sig } from "@/components/address";
import { ArrowRight, CheckMark } from "@/components/icons";
import { Rc as Num, ReceiptSheet, registerReceipts } from "@/components/alert/rc";
import { SeverityBadge } from "@/components/severity-badge";
import { Tripline } from "@/components/tripline";
import { UntrustedText } from "@/components/untrusted-text";
import { VerifyTripline } from "@/components/verify-tripline";
import { AftermathCard, PoolAtAlert, RemoverActivity } from "@/components/alert/after";
import { BriefToggle } from "@/components/alert/brief-toggle";
import { CaseView, type Packs } from "@/components/alert/case-view";
import { EvidenceTable } from "@/components/alert/evidence-table";
import { OnSolana } from "@/components/alert/on-solana";
import { alertRec } from "@/components/alert/records";
import { reportMistakeUrl } from "@/components/alert/report-link";
import { RulesFired } from "@/components/alert/rules-fired";
import { Eyebrow, Section, Tag } from "@/components/alert/section";
import { SlotLine, SlotText } from "@/components/alert/slot-text";
import { TwoSources } from "@/components/alert/two-sources";
import { alertView, DEX_LABEL, type AlertView } from "@/lib/alert-view";
import { getAftermath, getAlert, getCases, getEvidencePack, getPending, getRun, getRunAttempt, getSeen, isSig, listAlerts, publicDataBase } from "@/lib/data";
import { display, fromEvidence, fromRecord, type Receipt } from "@/lib/receipts";
import { cleanUntrusted } from "@/lib/text";
import { utcDateTime, utcTime } from "@/lib/time";
import { runHref } from "@/lib/run-slot";

type Props = { params: Promise<{ sig: string }> };

/* ======================================================================
 * Route config
 * ==================================================================== */

/** Prerender the newest alerts; any other signature renders on first visit and is then cached. */
export async function generateStaticParams(): Promise<Array<{ sig: string }>> {
  try {
    const { items } = await listAlerts();
    if (items.length) return items.slice(0, 24).map((a) => ({ sig: a.id }));
  } catch {
    /* data source unreachable at build: fall through to the shell-only param */
  }
  // Cache Components needs one param; this signature is valid base58 and renders the "no such alert" state.
  return [{ sig: "1111111111111111111111111111111111111111111111111111111111111111" }];
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { sig } = await params;
  const a = isSig(sig) ? await getAlert(sig).catch(() => null) : null;
  if (!a) return { title: "No alert for this transaction", robots: { index: false } };
  const v = alertView(a);
  const name = cleanUntrusted(v.poolName, 40) || "a watched pool";
  const share = v.share ? displayShare(v.share.value) : "Liquidity";
  const title = `${share} of ${name} withdrawn`;
  const description = `${a.severity}: ${share} of the pool's ${a.pool.quoteSymbol} side was withdrawn in one transaction, checked on Solana. Every number has a receipt. A removal of liquidity is not proof of wrongdoing. Data by CoinGecko API.`;
  return { title, description, openGraph: { title: `${title} · Tripwire`, description, type: "article" }, twitter: { card: "summary_large_image", title, description } };
}

function displayShare(v: unknown): string {
  return typeof v === "number" ? (v > 99.9 && v < 100 ? ">99.9%" : v === 100 ? "100%" : `${Math.trunc(v * 10) / 10}%`) : "n/a";
}

export default function AlertPage({ params }: Props) {
  return (
    <main className="mx-auto w-full max-w-frame px-4 pb-16 sm:px-6">
      <Suspense fallback={<AlertSkeleton />}>
        <AlertRoute params={params} />
      </Suspense>
    </main>
  );
}

async function AlertRoute({ params }: { params: Promise<{ sig: string }> }) {
  const { sig } = await params;
  return <AlertContent sig={sig} />;
}

/* ======================================================================
 * Data
 * ==================================================================== */

type Loaded =
  | {
      kind: "alert";
      nowMs: number;
      a: AlertFile;
      v: AlertView;
      kase: Case | null;
      packs: Packs;
      alertIds: string[];
      alertSeverity: Record<string, AlertFile["severity"]>;
      after1h: AftermathFile | null;
      after24h: AftermathFile | null;
      /** The anchor state of the run that wrote this alert (null when the run file cannot be read). */
      anchor: { status: string; memoSig: string | null } | null;
    }
  | { kind: "missing"; nowMs: number; sig: string; valid: boolean; seen: SeenTx | null; pending: PendingVerification | null }
  | { kind: "error"; nowMs: number; error: string };

async function load(sig: string): Promise<Loaded> {
  const nowMs = Date.now();
  if (!isSig(sig)) return { kind: "missing", nowMs, sig: sig.slice(0, 100), valid: false, seen: null, pending: null };
  try {
    const a = await getAlert(sig);
    if (!a) {
      const [seen, pending] = await Promise.all([getSeen(), getPending()]);
      return { kind: "missing", nowMs, sig, valid: true, seen: seen[sig] ?? null, pending: pending.find((p) => p.txSig === sig) ?? null };
    }
    const [cases, index, after1h, after24h, slotRun] = await Promise.all([getCases(), listAlerts(), getAftermath(sig, "1h"), getAftermath(sig, "24h"), getRun(a.slot).catch(() => null)]);
    // A re-run archives earlier attempts: the alert may belong to one of them (as the browser Verify resolves it).
    let run = slotRun;
    if (run && !run.alerts.includes(a.id)) {
      const att = (run.rerunOf ?? []).find((x) => x.alerts.includes(a.id));
      if (att) run = (await getRunAttempt(att.ref).catch(() => null)) ?? run;
    }
    const anchor = run ? { status: run.memoSig ? "anchored" : (run.anchor?.status ?? "pending"), memoSig: run.memoSig } : null;
    const kase = cases[a.caseId] ?? null;
    const packIds = new Set<string>();
    for (const r of kase?.removals ?? []) for (const ref of Object.values(r.evidenceRefs ?? {})) packIds.add(ref.split("#")[0]);
    packIds.delete(a.id);
    const packs: Packs = { [a.id]: a.evidence };
    await Promise.all(
      [...packIds].map(async (id) => {
        const p = await getEvidencePack(id).catch(() => null);
        if (p) packs[id] = p;
      }),
    );
    const alertSeverity: Record<string, AlertFile["severity"]> = {};
    for (const it of index.items) if (it.caseId === a.caseId) alertSeverity[it.id] = it.severity;
    alertSeverity[a.id] = a.severity;
    return { kind: "alert", nowMs, a, v: alertView(a), kase, packs, alertIds: Object.keys(alertSeverity), alertSeverity, after1h, after24h, anchor };
  } catch (e) {
    return { kind: "error", nowMs, error: e instanceof Error ? e.message.replace(/https?:\/\/\S+/g, "<url>") : "unknown error" };
  }
}

async function AlertContent({ sig }: { sig: string }) {
  "use cache";
  cacheLife({ stale: 60, revalidate: 60, expire: 3600 });
  const d = await load(sig);
  if (d.kind === "error") return <Unreachable error={d.error} />;
  if (d.kind === "missing") return <Missing d={d} />;
  return <AlertRecord d={d} dataBase={publicDataBase()} />;
}

/* ======================================================================
 * The record
 * ==================================================================== */

const MIN = 60_000;

/** Evidence rows this page cites: every row of the alert's pack, the case's cited rows, the aftermath rows. */
function sheetReceipts(d: Extract<Loaded, { kind: "alert" }>): Receipt[] {
  const out: Array<Receipt | null> = d.a.evidence.rows.map((r) => fromEvidence(d.a.evidence, r.id));
  for (const rem of d.kase?.removals ?? []) {
    for (const ref of Object.values(rem.evidenceRefs ?? {})) {
      const [packId, rowId] = ref.split("#");
      if (d.packs[packId]) out.push(fromEvidence(d.packs[packId], rowId));
    }
  }
  for (const af of [d.after1h, d.after24h]) if (af) for (const r of af.evidence.rows) out.push(fromEvidence(af.evidence, r.id));
  return out.filter((r): r is Receipt => r !== null);
}

function AlertRecord({ d, dataBase }: { d: Extract<Loaded, { kind: "alert" }>; dataBase: string }) {
  const { a, v, nowMs } = d;
  const shared = sheetReceipts(d);
  registerReceipts(shared);
  const q = a.pool.quoteSymbol;
  const tail = Math.min(24 * 60 * MIN, Math.max(30 * MIN, nowMs - v.eventMs));
  const w = { fromMs: v.eventMs - tail * 0.5, toMs: Math.min(nowMs, v.eventMs + tail) };
  const endsNow = w.toMs >= nowMs - MIN;
  const line = (stroke: "recorded" | "solid" | "mismatch") => (
    <Tripline events={[v.event]} window={w} height={104} stroke={stroke} weight={stroke === "solid" ? 2.5 : 2} className="sm:h-[132px]!" />
  );
  const body = a.text.body;
  const narrated = body.narrator === "deepseek";
  const template = a.text.bodyTemplate ?? null;

  return (
    <article aria-labelledby="alert-title">
      <nav aria-label="Breadcrumb" className="face flex flex-wrap items-center gap-x-2 gap-y-1 pt-6 text-small text-muted sm:pt-8">
        <Link href="/#feed" className="link">
          Removals caught
        </Link>
        <span aria-hidden="true">/</span>
        <Link href={`/pool/${a.pool.address}`} className="link">
          Pool <span className="ledger">{a.pool.address.slice(0, 4)}…{a.pool.address.slice(-4)}</span>
        </Link>
        <span aria-hidden="true">/</span>
        <span aria-current="page">
          Alert <span className="ledger">{a.id.slice(0, 4)}…{a.id.slice(-4)}</span>
        </span>
      </nav>

      {/* Hero: the fact, then the line with Verify (a live consequence of the words). */}
      <section className="grid gap-x-14 gap-y-6 pt-6 pb-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,30rem)] lg:grid-rows-[auto_1fr] lg:pt-10">
        <div className="flex flex-col gap-4 lg:col-start-1 lg:row-start-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <SeverityBadge severity={a.severity} />
            <span className="inline-flex items-center gap-1.5 text-small text-verified">
              <CheckMark size={13} />
              <Num r={v.verification} className="text-verified">
                Checked on Solana
              </Num>
            </span>
            {a.backfilled ? <Tag>found on first look</Tag> : null}
            {a.disputed ? <Tag tone="warning">disputed</Tag> : null}
          </div>
          <p className="text-small text-muted">
            <UntrustedText value={v.poolName} className="text-body text-ink" /> on {DEX_LABEL[a.pool.dex]}
          </p>
          <h1 id="alert-title" className="flex flex-col gap-2" aria-label={`${v.share ? display(v.share) : "Liquidity"} of the pool's ${q} withdrawn in one transaction`}>
            <span className="text-display font-bold leading-none">
              <Num r={v.share} voice="readout" label="Share of the pool's quote side removed" className="decoration-2 underline-offset-[6px]" />
            </span>
            <span className="face text-title font-semibold">of the pool&rsquo;s {q} withdrawn in one transaction</span>
          </h1>
          <p className="text-body">
            <Num r={v.quoteRemoved} className="font-medium" /> <span className="text-muted">(</span>
            <Num r={v.quoteRemovedUsd} />
            <span className="text-muted">)</span> left the pool at <Num r={v.eventAt} />, withdrawn by <Address value={a.remover} label="Remover" />.
          </p>
        </div>

        <div className="rounded-md border border-line-strong bg-surface p-5 sm:p-6 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start">
          <div className="flex items-baseline justify-between gap-3">
            <Eyebrow>The pool&rsquo;s {q} side</Eyebrow>
            <span className="ledger text-caption text-muted">recorded by the agent</span>
          </div>
          <div className="mt-4">
            <VerifyTripline
              dataBase={dataBase}
              alertId={a.id}
              recorded={line("recorded")}
              solid={line("solid")}
              mismatchLine={line("mismatch")}
              axis={
                <div className="ledger mt-1.5 flex justify-between text-[0.6875rem] text-muted" aria-hidden="true">
                  <span>{utcTime(w.fromMs)}</span>
                  <span>removal, {utcTime(v.eventMs)}</span>
                  <span>{endsNow ? `now, ${utcTime(nowMs)}` : utcTime(w.toMs)}</span>
                </div>
              }
            />
          </div>
          <p className="mt-4 border-t border-line pt-3 text-small text-muted">
            The dashed line is the agent&rsquo;s record. Verify fetches the alert, its stored response bodies and the run record, re-hashes the bodies here, re-reads every value
            from them, and compares the alert with the decision in the hash-chained run record. The line turns solid only if all of it matches. <AnchorSentence anchor={d.anchor} />
          </p>
        </div>

        <div className="flex flex-col gap-4 lg:col-start-1 lg:row-start-2">
          {a.backfilled ? (
            <p className="text-small text-muted">Found on first look (backfilled): Tripwire found this removal in its first scan of the pool, which also reads the pool&rsquo;s recent history. It was not caught live, so no catch time is measured.</p>
          ) : null}
          <p className="human max-w-measure italic text-muted">
            A removal of liquidity is not proof of wrongdoing. This page shows what one transaction did, how Tripwire checked it, and why its rules flagged it.
          </p>
          <ul className="face flex flex-wrap gap-x-4 gap-y-1.5 pt-1 text-small font-semibold" aria-label="On this page">
            {[
              ["brief", "Brief"],
              ["rules", "Rules fired"],
              ["sources", "Two sources"],
              ["solana", "On Solana"],
              ["after", "After"],
              ["case", "Case"],
              ["evidence", "Evidence"],
            ].map(([id, label]) => (
              <li key={id}>
                <a href={`#${id}`} className="link">
                  {label}
                </a>
              </li>
            ))}
          </ul>
        </div>

      </section>

      <div className="flex flex-col gap-14">
        <Section
          id="brief"
          index="01"
          title="What happened, in words"
          lede={`The agent wrote this from the evidence in the run that started at ${utcDateTime(a.createdAt)}. That run read the pool after it started, so the removal can be later than that time; “now” in the text means when each value was read (its receipt has the time). Each number is a slot filled from an evidence row, so it opens the same receipt as the tables below.`}
          aside={
            <span className="ledger">
              narrator: {body.narrator}
              {body.model ? ` (${body.model})` : ""}
            </span>
          }
        >
          <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
            <div className="max-w-measure text-body">
              {narrated && template ? (
                <BriefToggle narratedLabel="Narrated, DeepSeek" narrated={<SlotText rendered={body} pack={a.evidence} writtenAt={a.createdAt} nowMs={nowMs} />} template={<SlotText rendered={template} pack={a.evidence} writtenAt={a.createdAt} nowMs={nowMs} />} />
              ) : (
                <SlotText rendered={body} pack={a.evidence} writtenAt={a.createdAt} nowMs={nowMs} />
              )}
            </div>
            <aside className="flex flex-col gap-4 text-small">
              <div className="rounded-md border border-line bg-surface p-4">
                <Eyebrow>Posted headline</Eyebrow>
                <p className="mt-2">
                  <SlotLine rendered={a.text.headline} pack={a.evidence} />
                </p>
              </div>
              <p className="text-muted">
                {narrated && template
                  ? "The narrated version may only reword the template: a number lock rejects any narration whose numbers are not exactly the template's slots. Switch to compare."
                  : body.narratorRejected
                    ? `The narration was rejected (${body.narratorRejected}), so the template text was published.`
                    : "No narration was used for this alert: the template text is what was published."}
              </p>
              <p className="ledger text-caption text-muted">template {body.templateId}</p>
            </aside>
          </div>
        </Section>

        <Section
          id="rules"
          index="02"
          title="Why it alerted: rules fired"
          lede="Policy rules turn a checked removal into an alert. These are the exact inputs and thresholds the agent recorded when it decided. Severity is a Tripwire computation, not a CoinGecko field."
        >
          <RulesFired a={a} />
        </Section>

        <Section
          id="sources"
          index="03"
          title="CoinGecko and the chain, side by side"
          lede="CoinGecko reported a liquidity event. The agent then read the Solana transaction itself and compared the two, field by field."
          aside={a.disputed ? <Tag tone="warning">disputed</Tag> : null}
        >
          <TwoSources a={a} />
        </Section>

        <Section id="solana" index="04" title="On Solana" lede="The transaction, and the checks the agent ran against it before any rule could fire.">
          <OnSolana a={a} />
        </Section>

        <Section id="after" index="05" title="After the removal" lede="What the agent looked at afterwards. When it could not look, it says so; it never fills a gap with a guess.">
          <div className="grid gap-4 md:grid-cols-2">
            <RemoverActivity a={a} nowMs={nowMs} />
            <PoolAtAlert a={a} />
            <AftermathCard a={a} horizon="1h" file={d.after1h} nowMs={nowMs} />
            <AftermathCard a={a} horizon="24h" file={d.after24h} nowMs={nowMs} />
          </div>
        </Section>

        <Section
          id="case"
          index="06"
          title="The case"
          lede="One case per pool and remover. It holds every removal by this address in this pool, anything added back, and how its state changed."
          aside={
            <Link href={`/pool/${a.pool.address}`} className="face link inline-flex items-center gap-1 font-semibold text-ink">
              Whole pool <ArrowRight size={12} />
            </Link>
          }
        >
          {d.kase ? (
            <CaseView c={d.kase} packs={d.packs} alertIds={new Set(d.alertIds)} alertSeverity={d.alertSeverity} quoteSymbol={q} nowMs={nowMs} current={a.id} />
          ) : (
            <div className="rounded-md border border-dashed border-line-strong p-5">
              <h3 className="face font-semibold">Case not in the current state</h3>
              <p className="mt-1 text-small text-muted">
                The agent&rsquo;s state no longer lists case <span className="ledger">{a.caseId}</span>. This alert keeps its own copy of the decision above.
              </p>
            </div>
          )}
        </Section>

        <Section
          id="evidence"
          index="07"
          title="Evidence"
          lede="Every row the agent recorded for this alert. Open a value for its source, request, JSON pointer, fetch time and body hash."
          aside={
            <span>
              <Num r={alertRec(a, "/evidence/rows", "Evidence rows (length of the array)", a.evidence.rows.length, "count")} /> rows
            </span>
          }
        >
          <EvidenceTable pack={a.evidence} />
        </Section>

        <RecordFooter a={a} />
      </div>
      <ReceiptSheet receipts={shared} />
    </article>
  );
}

function RecordFooter({ a }: { a: AlertFile }) {
  return (
    <section aria-label="This record" className="grid gap-6 rounded-md border border-line bg-surface-2 p-5 sm:p-6 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
      <dl className="grid gap-x-8 gap-y-3 text-small sm:grid-cols-2 lg:grid-cols-4">
        <Fact term="Alert hash">
          <Hash value={a.hash} label="Alert hash" />
        </Fact>
        <Fact term="Run started">
          <Num r={alertRec(a, "/createdAt", "Start of the run that wrote this alert (alert createdAt; the run reads pools after it starts)", a.createdAt, "iso")} />
        </Fact>
        <Fact term="Run">
          <Link href={runHref(a.slot)} className="ledger link">
            {a.slot}
          </Link>
        </Fact>
        <Fact term="Policy">
          <Link href="/policy" className="ledger link">
            {a.policyVersion}
          </Link>
        </Fact>
        <Fact term="Transaction">
          <Sig value={a.id} label="Removal transaction" />
        </Fact>
        <Fact term="Pool">
          <Address value={a.pool.address} label="Pool" />
        </Fact>
        <Fact term="Token mint">
          <Address value={a.pool.baseMint} label="Token mint" />
        </Fact>
        <Fact term="Remover">
          <Address value={a.remover} label="Remover" />
        </Fact>
      </dl>
      <a
        href={reportMistakeUrl({ kind: "alert", id: a.id, slot: a.slot, hash: a.hash, policyVersion: a.policyVersion })}
        target="_blank"
        rel="noopener noreferrer"
        className="press face inline-flex min-h-11 items-center justify-center gap-2 rounded-pill border border-line-strong bg-surface px-5 text-small font-semibold hover:border-ink"
      >
        Report a mistake <ArrowRight size={12} />
      </a>
    </section>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt>
        <Eyebrow>{term}</Eyebrow>
      </dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

/** What Verify does about Solana, from the anchor state of the alert's run (never a fixed claim). */
function AnchorSentence({ anchor }: { anchor: Extract<Loaded, { kind: "alert" }>["anchor"] }) {
  if (!anchor) return <>The run&rsquo;s Solana anchor state could not be read; Verify reports it.</>;
  if (anchor.memoSig) return <>It also reads the run&rsquo;s memo from Solana and compares it with the run hash.</>;
  if (anchor.status === "not-configured") return <>The run is not anchored on Solana yet: the agent wallet is not funded, so no memo has been sent. Verify says so.</>;
  if (anchor.status === "failed") return <>The run&rsquo;s Solana memo failed and is retried on later runs; Verify says so rather than checking it.</>;
  return <>The run&rsquo;s Solana memo is pending; Verify says so rather than checking it.</>;
}

/* ======================================================================
 * Other states
 * ==================================================================== */

function Missing({ d }: { d: Extract<Loaded, { kind: "missing" }> }) {
  const title = !d.valid
    ? "That is not a Solana transaction signature"
    : d.seen?.outcome === "unverified"
      ? "Not confirmed on Solana: not alerted"
      : d.seen?.outcome === "excluded"
        ? "Excluded by policy: not alerted"
        : d.pending
          ? "Waiting for the Solana RPC"
          : "No alert for this transaction";
  const body = !d.valid
    ? "Alert pages are addressed by the removal transaction's signature (base58)."
    : d.seen?.outcome === "unverified"
      ? "CoinGecko reported a removal in this transaction, but the Solana transaction did not match it (signer, pool program or vault changes), so no rule could fire. It is logged in the run record, not alerted."
      : d.seen?.outcome === "excluded"
        ? "The removal was checked on Solana but matched a policy exclusion, so it was logged without an alert."
        : d.pending
          ? "The agent saw this removal on CoinGecko but could not read the transaction yet. It is retried on the next scheduled run; nothing is concluded until then."
          : "Tripwire writes an alert only for a removal it checked on Solana and that fired a policy rule. This signature has neither an alert nor a pending check.";
  return (
    <section className="pt-10 pb-6 sm:pt-16" aria-labelledby="missing-title">
      <div className="max-w-2xl rounded-md border border-dashed border-line-strong bg-surface p-6 sm:p-8">
        <Tripline
          events={[]}
          window={{ fromMs: d.nowMs - 3_600_000, toMs: d.nowMs }}
          height={40}
          marks={false}
          stroke={d.pending ? "pending" : d.seen?.outcome === "unverified" ? "unverified" : "recorded"}
        />
        <h1 id="missing-title" className="face mt-5 text-h2 font-bold">
          {title}
        </h1>
        <p className="mt-2 text-body text-muted">{body}</p>
        {d.valid ? (
          <p className="mt-4 text-small">
            Transaction <Sig value={d.sig} label="Transaction" />
            {d.seen ? (
              <>
                {" "}
                · decided{" "}
                <Num r={fromRecord({ ref: "state/seen.json", pointer: `/${d.sig}/at`, label: "Decided at (run time)", value: d.seen.at, unit: "iso", kind: "state" })} />{" "}
                · pool <Address value={d.seen.pool} label="Pool" />
              </>
            ) : null}
          </p>
        ) : null}
        <p className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-small font-semibold">
          <Link href="/#feed" className="face link inline-flex items-center gap-1">
            Removals caught <ArrowRight size={12} />
          </Link>
          <Link href="/runs" className="face link inline-flex items-center gap-1">
            Every run <ArrowRight size={12} />
          </Link>
        </p>
      </div>
    </section>
  );
}

function Unreachable({ error }: { error: string }) {
  return (
    <section className="mt-10 rounded-md border border-fault bg-surface p-6" role="alert">
      <h1 className="face text-title font-semibold text-fault">This alert could not be read</h1>
      <p className="mt-1 text-small">The data branch did not answer. Nothing is shown rather than something partial; this page retries within a minute.</p>
      <p className="ledger mt-3 text-caption text-muted [overflow-wrap:anywhere]">{error}</p>
    </section>
  );
}

function AlertSkeleton() {
  return (
    <div aria-hidden="true" className="grid gap-x-14 gap-y-8 pt-12 pb-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,30rem)] lg:pt-16">
      <div className="flex flex-col gap-4">
        <div className="h-5 w-40 rounded-sm bg-surface-2" />
        <div className="h-16 w-56 rounded-sm bg-surface-2" />
        <div className="h-6 w-80 max-w-full rounded-sm bg-surface-2" />
        <div className="h-5 w-full max-w-md rounded-sm bg-surface-2" />
      </div>
      <div className="h-64 rounded-md border border-line bg-surface" />
    </div>
  );
}
