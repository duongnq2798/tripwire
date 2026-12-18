import type { Metadata } from "next";
import Link from "next/link";
import { cacheLife } from "next/cache";
import { Suspense, useId, type ReactNode } from "react";
import type { AftermathFile, AlertFile, Case, PendingVerification, SeenTx } from "../../../../agent/types";
import { Address, Hash, Sig } from "@/components/address";
import { ArrowRight, CheckMark } from "@/components/icons";
import { Rc as Num, ReceiptSheet, registerReceipts } from "@/components/alert/rc";
import { SeverityBadge } from "@/components/severity-badge";
import { Tripline } from "@/components/tripline";
import { UntrustedText } from "@/components/untrusted-text";
import { VerifyTripline } from "@/components/verify-tripline";
import { GlossaryTerm } from "@/components/glossary-term";
import { PolicyNum } from "@/components/policy-num";
import { BigNumber, FactChips, MoneyLeftBar, StoryStrip, WhatThisMeans, coinName } from "@/components/story";
import { AftermathCard, PoolAtAlert, RemoverActivity } from "@/components/alert/after";
import { BriefToggle } from "@/components/alert/brief-toggle";
import { CaseView, type Packs } from "@/components/alert/case-view";
import { EvidenceTable } from "@/components/alert/evidence-table";
import { OnSolana } from "@/components/alert/on-solana";
import { PlainStory } from "@/components/alert/plain-story";
import { alertRec } from "@/components/alert/records";
import { reportMistakeUrl } from "@/components/alert/report-link";
import { RulesFired } from "@/components/alert/rules-fired";
import { Eyebrow, Section, Tag } from "@/components/alert/section";
import { SlotLine, SlotText } from "@/components/alert/slot-text";
import { TwoSources } from "@/components/alert/two-sources";
import { CliffLine, cliffPct, cliffScale, type CliffEvent } from "@/components/pool/cliff-chart";
import { priceCloses } from "@/components/pool/price-closes";
import { CliffFoot, CliffNote } from "@/components/pool/cliff-labels";
import { alertView, DEX_LABEL, type AlertView } from "@/lib/alert-view";
import { getAftermath, getAlert, getCases, getEvidencePack, getPending, getRun, getRunAttempt, getSeen, isSig, listAlerts, publicDataBase } from "@/lib/data";
import { alertFacts, shortAmount, shortUsd, type AlertFacts } from "@/lib/facts";
import { policy, pv } from "@/lib/policy-receipt";
import { fromEvidence, fromRecord, type Receipt } from "@/lib/receipts";
import { cleanUntrusted } from "@/lib/text";
import { slotMs, utcDateTime, utcDay, utcTime } from "@/lib/time";
import { runHref } from "@/lib/run-slot";
import { AnchorSentence as AnchorWords } from "@/components/anchor-sentence";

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
  const f = alertFacts(a);
  const name = cleanUntrusted(coinName(a), 40) || "a watched coin";
  const usd = typeof f.dollarsOut?.value === "number" ? shortUsd(f.dollarsOut.value) : null;
  const words = typeof f.shareWords?.value === "string" ? f.shareWords.value : null;
  const title = usd ? `${usd} taken out of ${name}’s trading pot` : `Money taken out of ${name}’s trading pot`;
  const description = `${words ? `${words[0].toUpperCase()}${words.slice(1)} of the pot’s ${a.pool.quoteSymbol}` : "Money"} was taken out in one transaction, confirmed on Solana. Every number links to its source. Taking money out is not proof of wrongdoing. Data by CoinGecko API.`;
  return { title, description, openGraph: { title: `${title} · Tripwire`, description, type: "article" }, twitter: { card: "summary_large_image", title, description } };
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
      f: AlertFacts;
      kase: Case | null;
      packs: Packs;
      alertIds: string[];
      alertSeverity: Record<string, AlertFile["severity"]>;
      after1h: AftermathFile | null;
      after24h: AftermathFile | null;
      /** The anchor state of the run that wrote this alert (null when the run file cannot be read). */
      anchor: { status: string; memoSig: string | null } | null;
      /** Closes of the 5-min candles in the stored OHLCV response (the body behind price.before), or null. */
      price: Array<[number, number]> | null;
      /** Every removal and add recorded in this pool's cases (any wallet), with this alert's removal: the cliff's steps. */
      poolEvents: CliffEvent[];
    }
  | { kind: "missing"; nowMs: number; sig: string; valid: boolean; seen: SeenTx | null; pending: PendingVerification | null }
  | { kind: "error"; nowMs: number; error: string };

/**
 * The cliff's steps: every removal and add recorded in the cases of this alert's pool (removals by their exact share
 * of the vault; adds relative to the vault before the pool's first recorded removal), plus this alert's removal.
 * Values come from the state file and the alert itself; the receipts for each are on the pool page.
 */
function poolEvents(a: AlertFile, v: AlertView, cases: Case[], alerted: Map<string, { severity: AlertFile["severity"]; backfilled: boolean }>): CliffEvent[] {
  const out = new Map<string, CliffEvent>();
  const mine = cases.filter((c) => c.pool === a.pool.address);
  const first = mine.flatMap((c) => c.removals).sort((x, y) => x.at.localeCompare(y.at))[0];
  const base = first?.quoteVaultPre ?? null;
  for (const c of mine) {
    for (const r of c.removals) {
      const al = alerted.get(r.txSig);
      out.set(r.txSig, { id: r.txSig, atMs: Date.parse(r.at), kind: "remove", sharePct: r.sharePct, severity: al?.severity ?? null, alerted: !!al, backfilled: al?.backfilled ?? false });
    }
    for (const f of c.refills) {
      if (out.has(f.txSig)) continue;
      out.set(f.txSig, { id: f.txSig, atMs: Date.parse(f.at), kind: "refill", sharePct: base && base > 0 ? Math.min(100, (100 * f.quoteAdded) / base) : null });
    }
  }
  out.set(a.id, {
    id: a.id,
    atMs: v.eventMs,
    kind: "remove",
    sharePct: v.event.sharePct,
    severity: a.severity,
    alerted: true,
    backfilled: a.backfilled,
    disputed: a.disputed,
    ghostSharePct: v.event.ghostSharePct ?? null,
  });
  return [...out.values()].filter((e) => Number.isFinite(e.atMs)).sort((x, y) => x.atMs - y.atMs);
}

async function load(sig: string): Promise<Loaded> {
  const nowMs = Date.now();
  if (!isSig(sig)) return { kind: "missing", nowMs, sig: sig.slice(0, 100), valid: false, seen: null, pending: null };
  try {
    const a = await getAlert(sig);
    if (!a) {
      const [seen, pending] = await Promise.all([getSeen(), getPending()]);
      return { kind: "missing", nowMs, sig, valid: true, seen: seen[sig] ?? null, pending: pending.find((p) => p.txSig === sig) ?? null };
    }
    const [cases, index, after1h, after24h, slotRun, price] = await Promise.all([
      getCases(),
      listAlerts(),
      getAftermath(sig, "1h"),
      getAftermath(sig, "24h"),
      getRun(a.slot).catch(() => null),
      priceCloses(a),
    ]);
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
    const f = alertFacts(a, { aftermath: [after1h, after24h] });
    const v = alertView(a);
    const alerted = new Map(index.items.filter((x) => x.pool === a.pool.address).map((x) => [x.id, x]));
    return { kind: "alert", nowMs, a, v, f, kase, packs, alertIds: Object.keys(alertSeverity), alertSeverity, after1h, after24h, anchor, price, poolEvents: poolEvents(a, v, Object.values(cases), alerted) };
  } catch (e) {
    return { kind: "error", nowMs, error: e instanceof Error ? e.message.replace(/https?:\/\/\S+/g, "<url>") : "unknown error" };
  }
}

async function AlertContent({ sig }: { sig: string }) {
  "use cache";
  cacheLife({ stale: 300, revalidate: 900, expire: 86_400 });
  const d = await load(sig);
  if (d.kind === "error") return <Unreachable error={d.error} />;
  if (d.kind === "missing") return <Missing d={d} />;
  return <AlertRecord d={d} dataBase={publicDataBase()} />;
}

/* ======================================================================
 * The record
 * ==================================================================== */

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

const PROOF_SECTIONS: Array<[string, string]> = [
  ["technical", "Technical version"],
  ["rules", "Rules"],
  ["sources", "CoinGecko and Solana"],
  ["solana", "On Solana"],
  ["after", "After"],
  ["case", "Follow-up"],
  ["evidence", "Every record"],
];

function AlertRecord({ d, dataBase }: { d: Extract<Loaded, { kind: "alert" }>; dataBase: string }) {
  const { a, v, f, nowMs } = d;
  const shared = sheetReceipts(d);
  registerReceipts(shared);
  const q = a.pool.quoteSymbol;
  const body = a.text.body;
  const narrated = body.narrator === "deepseek";
  const template = a.text.bodyTemplate ?? null;
  const name = coinName(a);
  const proofCount = alertRec(a, "/evidence/rows", "Evidence rows (length of the array)", a.evidence.rows.length, "count");

  return (
    <article aria-labelledby="alert-title">
      <nav aria-label="Breadcrumb" className="face flex flex-wrap items-center gap-x-2 gap-y-1 pt-6 text-small text-muted sm:pt-8">
        <Link href="/#feed" className="link">
          Money taken out
        </Link>
        <span aria-hidden="true">/</span>
        <Link href={`/pool/${a.pool.address}`} className="link">
          Pot <span className="ledger">{a.pool.address.slice(0, 4)}…{a.pool.address.slice(-4)}</span>
        </Link>
        <span aria-hidden="true">/</span>
        <span aria-current="page">
          Alert <span className="ledger">{a.id.slice(0, 4)}…{a.id.slice(-4)}</span>
        </span>
      </nav>

      {/* Hero: the consequence in dollars, the facts that tell this alert apart, and the cliff with Verify beside it. */}
      <section className="grid gap-x-14 gap-y-8 pt-6 pb-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,32rem)] lg:pt-10">
        <div className="flex min-w-0 flex-col gap-5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <SeverityBadge severity={a.severity} />
            <span className="inline-flex items-center gap-1.5 text-small text-verified">
              <CheckMark size={13} />
              <span className="face">
                This withdrawal is{" "}
                <Num r={v.verification} className="face text-verified" label="Checked against the Solana transaction">
                  confirmed
                </Num>{" "}
                on Solana&rsquo;s public ledger
              </span>
            </span>
            {a.backfilled ? (
              <Tag>
                <GlossaryTerm id="found-on-first-look">found on first look</GlossaryTerm>
              </Tag>
            ) : null}
            {a.disputed ? <Tag tone="warning">disputed</Tag> : null}
          </div>
          <p className="face text-body text-muted">
            <UntrustedText value={name} max={32} className="text-ink" />, a <GlossaryTerm id="coin">coin</GlossaryTerm> traded on{" "}
            <GlossaryTerm id="exchanges">{DEX_LABEL[a.pool.dex]}</GlossaryTerm>
          </p>
          <div id="alert-title">
            <BigNumber facts={f} as="h1" />
          </div>
          <FactChips facts={f} />
          <p className="face max-w-measure text-small text-muted">
            Tripwire checks every 15 minutes, not in real time.{" "}
            {a.backfilled
              ? "It found this removal on its first look at the pot, which also reads the pot’s recent history, so no catch time is measured."
              : "It found this removal on a scheduled check of the pot."}{" "}
            {narrated ? (
              <>
                Fixed public rules decided this alert. An <GlossaryTerm id="ai-wording">AI model</GlossaryTerm> only worded its text, and every number in it is locked to a
                receipt (compare both versions in <a href="#technical" className="link">the proof</a>).
              </>
            ) : (
              <>Fixed public rules decided this alert, and its text comes from a fixed template.</>
            )}
          </p>
        </div>

        <CliffCard d={d} dataBase={dataBase} />
      </section>

      <StoryStrip alert={a} facts={f} title="What happened, step by step" className="border-t border-line pt-6" />

      <section aria-labelledby="happened-title" className="mt-12 grid gap-x-14 gap-y-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <div>
          <h2 id="happened-title" className="face text-h2 font-bold">
            What happened
          </h2>
          <div className="mt-4">
            <PlainStory alert={a} facts={f} nowMs={nowMs} />
          </div>
        </div>
        <MoneyLeftBar facts={f} className="lg:mt-14 lg:self-start" />
      </section>

      <WhatThisMeans facts={f} className="mt-10" />

      <details id="proof" className="group mt-14 rounded-md border border-line-strong bg-surface">
        <summary className="flex cursor-pointer list-none items-start justify-between gap-4 rounded-md p-5 hover:bg-surface-2 sm:p-6 [&::-webkit-details-marker]:hidden">
          <span>
            <span className="face block text-title font-semibold">The proof — for auditors and developers</span>
            <span className="human mt-1 block max-w-measure text-small text-muted">
              The rules that fired, CoinGecko and the Solana transaction side by side, the checks, the follow-up file, and every stored record behind this page.
            </span>
          </span>
          <span aria-hidden="true" className="mt-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-pill border border-line-strong motion-safe:transition-transform motion-safe:duration-200 group-open:rotate-180">
            <svg width="12" height="8" viewBox="0 0 12 8">
              <path d="M1 1.5 L6 6.5 L11 1.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
        </summary>

        <div className="border-t border-line px-4 pb-8 sm:px-6">
          <ul className="face flex flex-wrap gap-x-4 gap-y-1.5 pt-5 text-small font-semibold" aria-label="In the proof">
            {PROOF_SECTIONS.map(([id, label]) => (
              <li key={id}>
                <a href={`#${id}`} className="link">
                  {label}
                </a>
              </li>
            ))}
          </ul>

          <div className="mt-8 flex flex-col gap-14">
            <Section
              id="technical"
              index="01"
              title="Technical version"
              lede={
                <>
                  The alert as Tripwire posted it (every number opens its <GlossaryTerm id="receipt">receipt</GlossaryTerm>), from the evidence in the run that started at{" "}
                  <Num r={alertRec(a, "/createdAt", "Start of the run that wrote the alert", a.createdAt, "iso")}>{utcDateTime(a.createdAt)}</Num>. That run read the pool after it
                  started, so the removal can be later than that time; &ldquo;now&rdquo; in the text means when each value was read (its receipt has the time).
                </>
              }
              aside={<NarratorNote narrated={narrated} model={body.model ?? null} templateId={body.templateId} />}
            >
              <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
                <div className="max-w-measure text-body">
                  {narrated && template ? (
                    <BriefToggle
                      narratedLabel="Worded by AI"
                      narrated={<SlotText rendered={body} pack={a.evidence} writtenAt={a.createdAt} nowMs={nowMs} />}
                      template={<SlotText rendered={template} pack={a.evidence} writtenAt={a.createdAt} nowMs={nowMs} />}
                    />
                  ) : (
                    <SlotText rendered={body} pack={a.evidence} writtenAt={a.createdAt} nowMs={nowMs} />
                  )}
                </div>
                <aside className="flex flex-col gap-4 text-small">
                  <div className="rounded-md border border-line bg-bg p-4">
                    <Eyebrow>Posted headline</Eyebrow>
                    <p className="mt-2">
                      <SlotLine rendered={a.text.headline} pack={a.evidence} />
                    </p>
                  </div>
                  <p className="text-muted">
                    {narrated && template
                      ? "The AI may only reword the template: a number lock rejects any wording whose numbers are not exactly the template's. Switch to compare."
                      : body.narratorRejected
                        ? `The AI wording was rejected (${body.narratorRejected}), so the template text was published.`
                        : "No AI wording was used for this alert: the template text is what was published."}
                  </p>
                </aside>
              </div>
            </Section>

            <Section
              id="rules"
              index="02"
              title="Why it alerted: the rules"
              lede="Fixed public rules turn a checked removal into an alert. These are the exact inputs and thresholds the agent recorded when it decided. The level (NOTICE, WARNING, CRITICAL) is a Tripwire computation, not a CoinGecko field."
            >
              <RulesFired a={a} />
            </Section>

            <Section
              id="sources"
              index="03"
              title="CoinGecko and Solana, side by side"
              lede="CoinGecko reported money leaving the pot. The agent then read the Solana transaction itself and compared the two, field by field."
              aside={a.disputed ? <Tag tone="warning">disputed</Tag> : null}
            >
              <TwoSources a={a} />
            </Section>

            <Section id="solana" index="04" title="On Solana’s public ledger" lede="The transaction, and the checks the agent ran against it before any rule could fire.">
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
              title="Follow-up"
              lede={<FollowUpLede a={a} />}
              aside={
                <Link href={`/pool/${a.pool.address}`} className="face link inline-flex items-center gap-1 font-semibold text-ink">
                  Whole pot <ArrowRight size={12} />
                </Link>
              }
            >
              {d.kase ? (
                <CaseView c={d.kase} packs={d.packs} alertIds={new Set(d.alertIds)} alertSeverity={d.alertSeverity} quoteSymbol={q} nowMs={nowMs} current={a.id} />
              ) : (
                <div className="rounded-md border border-dashed border-line-strong p-5">
                  <h3 className="face font-semibold">Follow-up file not in the current state</h3>
                  <p className="mt-1 text-small text-muted">
                    The agent&rsquo;s state no longer lists case <span className="ledger">{a.caseId}</span>. This alert keeps its own copy of the decision above.
                  </p>
                </div>
              )}
            </Section>

            <Section
              id="evidence"
              index="07"
              title="Every record behind this page"
              lede="Every row the agent recorded for this alert. Open a value for its source, request, JSON pointer, fetch time and body hash."
              aside={
                <span>
                  <Num r={proofCount} /> rows
                </span>
              }
            >
              <EvidenceTable pack={a.evidence} />
            </Section>
          </div>
        </div>
      </details>

      <div className="mt-10">
        <RecordFooter a={a} />
      </div>
      <ReceiptSheet receipts={shared} />
    </article>
  );
}

/** "Follow-up: we keep watching …", with the policy's own periods (and their receipts). */
function FollowUpLede({ a }: { a: AlertFile }) {
  if (a.policyVersion !== policy.version) {
    return <>One <GlossaryTerm id="case">follow-up file</GlossaryTerm> per pot and wallet. It holds every removal by this wallet in this pot, anything put back, and how its state changed.</>;
  }
  const close = pv("/cases/closeAfterHours", "Follow-up closes after this long with no removal or add", "hours");
  const cool = pv("/cases/realertCooldownHours", "A removal of the same or a lower level alerts again only after", "hours");
  const days = (x: typeof close) => (typeof x.value === "number" && x.value % 24 === 0 ? { ...x, shown: `${x.value / 24} day${x.value === 24 ? "" : "s"}` } : x);
  const hours = (x: typeof cool) => (typeof x.value === "number" ? { ...x, shown: `${x.value} hour${x.value === 1 ? "" : "s"}` } : x);
  return (
    <>
      We keep watching this wallet and pot until <PolicyNum v={days(close)} /> pass with no money moving. A bigger removal alerts again at once; one of the same level alerts again only
      after <PolicyNum v={hours(cool)} />.
    </>
  );
}

/** "Worded by an AI …", with the model and template one tap away. */
function NarratorNote({ narrated, model, templateId }: { narrated: boolean; model: string | null; templateId: string }) {
  const pid = `nar-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <span className="face inline-flex flex-wrap items-baseline gap-x-2">
      <span>{narrated ? "Worded by an AI. Every number is filled in by code from the records, and the AI cannot change it." : "Written from a fixed template. Every number is filled in by code from the records."}</span>
      <button type="button" popoverTarget={pid} className="term cursor-help rounded-sm">
        details
      </button>
      <span popover="auto" id={pid} className="receipt" role="dialog" aria-label="How this text was written">
        <span className="block p-4 sm:p-5">
          <span className="face block text-title font-semibold">How this text was written</span>
          <span className="face mt-2 block text-body">
            {narrated ? "The agent filled a template with the evidence, then an AI model reworded it. A number lock rejects any wording whose numbers differ from the template's." : "The agent filled a template with the evidence; no AI wording was used."}
          </span>
          <span className="mt-3 block border-t border-line pt-3 text-small">
            {narrated ? (
              <span className="block">
                <span className="face text-muted">Model </span>
                <span className="ledger">deepseek{model ? ` (${model})` : ""}</span>
              </span>
            ) : null}
            <span className="block">
              <span className="face text-muted">Template </span>
              <span className="ledger">{templateId}</span>
            </span>
          </span>
        </span>
      </span>
    </span>
  );
}

/* ======================================================================
 * The cliff: the pot's SOL side from its creation, with Verify
 * ==================================================================== */

function CliffCard({ d, dataBase }: { d: Extract<Loaded, { kind: "alert" }>; dataBase: string }) {
  const { a, v, f, nowMs } = d;
  const q = a.pool.quoteSymbol;
  const createdMs = typeof f.poolCreatedAt?.value === "string" ? Date.parse(f.poolCreatedAt.value) : null;
  const events = d.poolEvents;
  const s = cliffScale(events, createdMs, nowMs);
  const price = d.price && d.price.length >= 2 ? d.price : null;
  const others = events.length > 1;
  const line = (stroke: "recorded" | "solid" | "mismatch") => (
    <CliffLine events={events} scale={s} price={price} height={112} stroke={stroke} weight={stroke === "solid" ? 2.5 : 2} flags={others} hideMarkFor={a.id} className="sm:h-[136px]!" />
  );
  const creator = typeof f.poolCreator?.value === "string" ? f.poolCreator.value : null;
  const remover = typeof f.remover?.value === "string" ? f.remover.value : a.remover;
  const removed = typeof f.removedAt?.value === "string" ? f.removedAt.value : null;
  const created = typeof f.poolCreatedAt?.value === "string" ? f.poolCreatedAt.value : null;
  const priceRow = fromEvidence(a.evidence, "price.before") ?? fromEvidence(a.evidence, "price.after");

  return (
    <div className="min-w-0 rounded-md border border-line-strong bg-surface p-5 sm:p-6 lg:self-start">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <Eyebrow>
          The pot&rsquo;s <GlossaryTerm id="sol-side">{q} side</GlossaryTerm>, from its creation
        </Eyebrow>
        <span className="ledger text-caption text-muted">recorded by the agent</span>
      </div>

      <div className="mt-5">
        <CliffNote atPct={cliffPct(v.eventMs, s)}>
          {f.creatorIsRemover?.value === true ? (
            <>
              <Num r={f.creatorIsRemover} label="Remover is the pool creator" className="face font-semibold">
                Same wallet
              </Num>{" "}
              takes <Num r={f.share} label={`Share of the pot's ${q} side taken`} className="font-semibold" />
            </>
          ) : (
            <>
              <Address value={remover} label="Remover" /> takes <Num r={f.share} label={`Share of the pot's ${q} side taken`} className="font-semibold" />
            </>
          )}
          {removed ? (
            <>
              {" "}
              <span className="whitespace-nowrap">
                ·{" "}
                <Num r={f.removedAt} label="Removal time">
                  {utcTime(removed)}
                </Num>
              </span>
            </>
          ) : null}
        </CliffNote>
        <VerifyTripline
          className={others ? "pt-4" : ""}
          dataBase={dataBase}
          alertId={a.id}
          recorded={line("recorded")}
          solid={line("solid")}
          mismatchLine={line("mismatch")}
          buttonLabel="Double-check it yourself"
          idleNote="Your browser re-downloads the original records and proves nobody edited them."
          busyLabel="Checking…"
          againLabel="Check again"
          axis={
            <CliffFoot
              start={
                s.fromCreation && created ? (
                  <>
                    Created
                    {creator ? (
                      <>
                        {" "}
                        by <Address value={creator} label="Pool creator" />
                      </>
                    ) : null}{" "}
                    <span className="whitespace-nowrap">
                      ·{" "}
                      <Num r={f.poolCreatedAt} label="Pool created at">
                        {utcTime(created)}
                      </Num>
                    </span>
                  </>
                ) : (
                  <span className="ledger text-caption text-muted">{utcTime(s.startMs)}</span>
                )
              }
              end={
                f.anythingPutBack?.value === false ? (
                  <>
                    <Num r={f.anythingPutBack} label="Anything put back" className="face">
                      Nothing
                    </Num>{" "}
                    put back since
                  </>
                ) : f.anythingPutBack?.value === true && typeof f.putBack?.value === "number" ? (
                  <>
                    <Num r={f.putBack} label={`${q} put back since`}>
                      {shortAmount(f.putBack.value, q)}
                    </Num>{" "}
                    put back since (not drawn)
                  </>
                ) : typeof f.moneyLeft?.value === "number" ? (
                  <>
                    <Num r={f.moneyLeft} label={`${q} in the pot at the latest reading`}>
                      {shortAmount(f.moneyLeft.value, q)}
                    </Num>{" "}
                    left at the latest reading
                  </>
                ) : null
              }
              note={
                <>
                  {s.folded ? <>the break in the line skips a long stretch with nothing recorded · </> : null}
                  right edge: now, {utcTime(nowMs)}
                </>
              }
            />
          }
        />
      </div>

      <div className="mt-4 flex flex-col gap-2 border-t border-line pt-3 text-small text-muted">
        <p>
          The line is a share, not a history: 100% is the pot&rsquo;s {q} just before its first recorded removal, and it steps down by the share that left in each
          removal. Trades in between are not drawn, and how much the pot held when it was created is not recorded
          {others ? " (the small flags and ticks are the pot’s other recorded removals and adds; the whole pot page lists them)" : ""}. Dashed is Tripwire&rsquo;s
          record; it turns solid only if every stored record still matches.
        </p>
        {price && priceRow ? (
          <p className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-baseline gap-x-2">
            <svg width="22" height="8" viewBox="0 0 22 8" aria-hidden="true" className="shrink-0 self-center">
              <path d="M1 2 L8 3 L12 2 L14 7 L21 7" fill="none" stroke="var(--c-hair)" strokeWidth="1.5" strokeLinejoin="round" />
            </svg>
            <span>
              Faint line: the coin&rsquo;s{" "}
              <Num r={priceRow} label="Coin price from CoinGecko's 5-minute candles (stored response)" className="face">
                price
              </Num>
              , from CoinGecko&rsquo;s 5-minute candles, scaled to its highest point.
            </span>
          </p>
        ) : null}
        <p>
          <AnchorSentence anchor={d.anchor} />
        </p>
      </div>
    </div>
  );
}

/**
 * The IDs behind this alert, in plain words (each expert term one tap away in the glossary), and "Report a mistake".
 * One time only: the check that found it, by its slot (the run's start is in the proof, "Technical version").
 */
function RecordFooter({ a }: { a: AlertFile }) {
  return (
    <section aria-label="This record" className="grid gap-6 rounded-md border border-line bg-surface-2 p-5 sm:p-6 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
      <dl className="grid gap-x-8 gap-y-3 text-small sm:grid-cols-2 lg:grid-cols-4">
        <Fact term={<>Coin ID (<GlossaryTerm id="mint">mint</GlossaryTerm>)</>}>
          <Address value={a.pool.baseMint} label="Coin ID (token mint)" />
        </Fact>
        <Fact term={<><GlossaryTerm id="pool">Pot</GlossaryTerm> ID</>}>
          <Address value={a.pool.address} label="Pot (pool) address" />
        </Fact>
        <Fact term={<><GlossaryTerm id="wallet">Wallet</GlossaryTerm> that took it out</>}>
          <Address value={a.remover} label="Wallet that took the money out (remover)" />
        </Fact>
        <Fact term={<>Withdrawal ID (<GlossaryTerm id="transaction">transaction</GlossaryTerm>)</>}>
          <Sig value={a.id} label="Removal transaction" />
        </Fact>
        <Fact term="The check that found it">
          <Link href={runHref(a.slot)} className="link">
            the <span className="ledger">{utcTime(slotMs(a.slot))}</span> check, {utcDay(slotMs(a.slot))}
          </Link>
        </Fact>
        <Fact term="Rules version">
          <Link href="/policy" className="ledger link">
            {a.policyVersion}
          </Link>
        </Fact>
        <Fact term={<><GlossaryTerm id="hash">Fingerprint</GlossaryTerm> of this alert</>}>
          <Hash value={a.hash} label="Alert hash" />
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

function Fact({ term, children }: { term: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt>
        <Eyebrow>{term}</Eyebrow>
      </dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

/**
 * About Tripwire's own log of the check that wrote this alert (not the withdrawal, which is confirmed above), from
 * the anchor state of the alert's run (never a fixed claim), and what "Double-check it yourself" can compare.
 */
function AnchorSentence({ anchor }: { anchor: Extract<Loaded, { kind: "alert" }>["anchor"] }) {
  if (!anchor) return <>Whether Tripwire&rsquo;s own log of this check is stamped on Solana could not be read; the Double-check button reports it.</>;
  if (anchor.memoSig) return <><AnchorWords done /> The Double-check button also compares that stamp with the log.</>;
  return (
    <>
      <AnchorWords /> So the Double-check button compares this page with Tripwire&rsquo;s stored records, but there is no stamp on Solana to compare them with yet.
    </>
  );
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
        ? "The removal was confirmed on Solana but matched a policy exclusion, so it was logged without an alert."
        : d.pending
          ? "The agent saw this removal on CoinGecko but could not read the transaction yet. It is retried on the next scheduled run; nothing is concluded until then."
          : "Tripwire writes an alert only for a removal it confirmed on Solana and that fired a policy rule. This signature has neither an alert nor a pending check.";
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
            Money taken out, last 24 hours <ArrowRight size={12} />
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
      <p className="mt-1 text-small">The data branch did not answer. Nothing is shown rather than something partial; this page retries within five minutes.</p>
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
