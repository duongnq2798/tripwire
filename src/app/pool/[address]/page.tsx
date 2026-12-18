import type { Metadata } from "next";
import Link from "next/link";
import { cacheLife } from "next/cache";
import { Suspense, type ReactNode } from "react";
import type { AftermathFile, AlertFile, Case, PendingVerification, Pool, PoolCursor, SeenTx, Severity } from "../../../../agent/types";
import { Address, Sig } from "@/components/address";
import { ArrowRight } from "@/components/icons";
import { Rc as Num, ReceiptSheet, registerReceipts } from "@/components/alert/rc";
import { SeverityBadge, SeverityGlyph } from "@/components/severity-badge";
import { LineEnd } from "@/components/line-end";
import { UntrustedText } from "@/components/untrusted-text";
import { CaseGlyph, CaseView, CASE_WORD, type Packs } from "@/components/alert/case-view";
import { reportMistakeUrl } from "@/components/alert/report-link";
import { Eyebrow, Section, Tag } from "@/components/alert/section";
import { PoolTimelineLegend, type PoolTimelineEvent } from "@/components/pool/pool-timeline";
import { CliffLine, cliffPct, cliffScale, type CliffEvent } from "@/components/pool/cliff-chart";
import { CliffFoot, CliffNote } from "@/components/pool/cliff-labels";
import { priceCloses } from "@/components/pool/price-closes";
import { GlossaryTerm } from "@/components/glossary-term";
import { FactChips, NotProof, StoryStrip } from "@/components/story";
import { alertFacts, type AlertFacts } from "@/lib/facts";
import { utcDateTime, utcTime } from "@/lib/time";
import { alertView, DEX_LABEL } from "@/lib/alert-view";
import { getAftermath, getAlert, getCases, getCursors, getEvidencePack, getPending, getSeen, getUniverse, listAlerts } from "@/lib/data";
import { computed, fromEvidence, fromRecord, type Receipt } from "@/lib/receipts";
import { cleanUntrusted, plural } from "@/lib/text";

type Props = { params: Promise<{ address: string }> };
const ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/* ======================================================================
 * Route config
 * ==================================================================== */

/** Prerender pools with alerts; any other address renders on first visit and is then cached. */
export async function generateStaticParams(): Promise<Array<{ address: string }>> {
  try {
    const { items } = await listAlerts();
    const pools = [...new Set(items.map((a) => a.pool))].slice(0, 24);
    if (pools.length) return pools.map((address) => ({ address }));
  } catch {
    /* unreachable at build */
  }
  return [{ address: "11111111111111111111111111111111" }];
}

/**
 * Whether Tripwire has any record of this address: watched now, scanned before (cursor), or named by an alert, a
 * case, a decision or a pending check. null when the data cannot be read (the page shows its own error).
 */
async function poolKnown(address: string): Promise<boolean | null> {
  try {
    const [universe, cursors, index, cases, seen, pending] = await Promise.all([getUniverse(), getCursors(), listAlerts(), getCases(), getSeen(), getPending()]);
    return (
      !!universe?.pools.some((p) => p.address === address) ||
      !!cursors[address] ||
      index.items.some((a) => a.pool === address) ||
      Object.values(cases).some((c) => c.pool === address) ||
      Object.values(seen).some((x) => x.pool === address) ||
      pending.some((p) => p.pool === address)
    );
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { address } = await params;
  if (!ADDR_RE.test(address)) return { title: "Not a pool address", robots: { index: false } };
  if ((await poolKnown(address)) === false) return { title: "Never watched by Tripwire", robots: { index: false } };
  const u = await getUniverse().catch(() => null);
  const p = u?.pools.find((x) => x.address === address);
  const name = cleanUntrusted(p?.name, 40);
  return {
    title: name ? `Trading pot ${name}` : `Trading pot ${address.slice(0, 4)}…${address.slice(-4)}`,
    description: "Every time money was taken out of or put back into this coin's trading pot, as Tripwire recorded it, with the proof for each. Data by CoinGecko API.",
  };
}

export default function PoolPage({ params }: Props) {
  return (
    <main className="mx-auto w-full max-w-frame px-4 pb-16 sm:px-6">
      <Suspense fallback={<PoolSkeleton />}>
        <PoolRoute params={params} />
      </Suspense>
    </main>
  );
}

async function PoolRoute({ params }: Props) {
  const { address } = await params;
  return <PoolContent address={address} />;
}

/* ======================================================================
 * Data
 * ==================================================================== */

type Meta = Pick<Pool, "address" | "dex" | "name" | "baseMint" | "quoteMint" | "quoteSymbol" | "poolCreatedAt" | "origin">;

type Loaded =
  | {
      kind: "pool";
      nowMs: number;
      address: string;
      meta: Meta | null;
      universePool: Pool | null;
      universeIndex: number;
      cursor: PoolCursor | null;
      alerts: AlertFile[];
      cases: Case[];
      packs: Packs;
      seen: Array<[string, SeenTx]>;
      pending: PendingVerification[];
      aftermath: AftermathFile | null;
      /** Facts of the newest alert (the story told at the top), with its newest aftermath reading. */
      facts: AlertFacts | null;
      /** Closes of the newest alert's stored 5-min candles (the faint price line), or null. */
      price: Array<[number, number]> | null;
      /** Pools in the watch list taken from CoinGecko's busiest list (megafilter inclusion). */
      watchedCount: number;
    }
  | { kind: "invalid"; nowMs: number }
  | { kind: "unknown"; nowMs: number; address: string }
  | { kind: "error"; nowMs: number; error: string };

async function load(address: string): Promise<Loaded> {
  const nowMs = Date.now();
  if (!ADDR_RE.test(address)) return { kind: "invalid", nowMs };
  try {
    const [universe, index, allCases, cursors, seenAll, pendingAll] = await Promise.all([getUniverse(), listAlerts(), getCases(), getCursors(), getSeen(), getPending()]);
    const universeIndex = universe?.pools.findIndex((p) => p.address === address) ?? -1;
    const universePool = universeIndex >= 0 && universe ? universe.pools[universeIndex] : null;
    const alerts = (await Promise.all(index.items.filter((a) => a.pool === address).map((a) => getAlert(a.id)))).filter((a): a is AlertFile => a !== null);
    alerts.sort((x, y) => (x.createdAt === y.createdAt ? x.event.blockTimestamp.localeCompare(y.event.blockTimestamp) : x.createdAt.localeCompare(y.createdAt)));
    const cases = Object.values(allCases)
      .filter((c) => c.pool === address)
      .sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
    const packIds = new Set<string>();
    for (const c of cases) for (const r of c.removals) for (const ref of Object.values(r.evidenceRefs ?? {})) packIds.add(ref.split("#")[0]);
    const packs: Packs = {};
    for (const a of alerts) packs[a.id] = a.evidence;
    await Promise.all(
      [...packIds]
        .filter((id) => !packs[id])
        .map(async (id) => {
          const p = await getEvidencePack(id).catch(() => null);
          if (p) packs[id] = p;
        }),
    );
    const newest = alerts[alerts.length - 1] ?? null;
    const aftermath = newest ? ((await getAftermath(newest.id, "24h")) ?? (await getAftermath(newest.id, "1h"))) : null;
    const facts = newest ? alertFacts(newest, { aftermath: [aftermath] }) : null;
    const price = newest ? await priceCloses(newest).catch(() => null) : null;
    const watchedCount = universe?.pools.filter((p) => p.inclusion.some((x) => x.kind === "megafilter")).length ?? 0;
    const meta: Meta | null = universePool ?? newest?.pool ?? pendingAll.find((p) => p.pool === address)?.poolMeta ?? null;
    const seen = Object.entries(seenAll).filter(([, s]) => s.pool === address);
    const pending = pendingAll.filter((p) => p.pool === address);
    // Never watched: no universe entry, no cursor, no alert, case, decision or pending check. Drawing a taut line
    // here would claim "watched, nothing happened" for an address Tripwire never looked at.
    if (!universePool && !cursors[address] && !alerts.length && !cases.length && !seen.length && !pending.length) {
      return { kind: "unknown", nowMs, address };
    }
    return {
      kind: "pool",
      nowMs,
      address,
      meta,
      universePool,
      universeIndex,
      cursor: cursors[address] ?? null,
      alerts,
      cases,
      packs,
      seen,
      pending,
      aftermath,
      facts,
      price,
      watchedCount,
    };
  } catch (e) {
    return { kind: "error", nowMs, error: e instanceof Error ? e.message.replace(/https?:\/\/\S+/g, "<url>") : "unknown error" };
  }
}

async function PoolContent({ address }: { address: string }) {
  "use cache";
  cacheLife({ stale: 300, revalidate: 900, expire: 86_400 });
  const d = await load(address);
  if (d.kind === "invalid") return <Invalid />;
  if (d.kind === "unknown") return <NeverWatched address={d.address} />;
  if (d.kind === "error") return <Unreachable error={d.error} />;
  return <PoolRecord d={d} />;
}

/* ======================================================================
 * Events (removals and adds, from cases and alerts)
 * ==================================================================== */

interface Row {
  key: string;
  atMs: number;
  kind: "remove" | "refill";
  txSig: string;
  at: Receipt;
  share: Receipt | null;
  amount: Receipt | null;
  remover: string | null;
  alert: AlertFile | null;
  caseState: Case["state"] | null;
  severity: Severity | null;
  backfilled: boolean;
}

function buildRows(d: Extract<Loaded, { kind: "pool" }>): { rows: Row[]; events: PoolTimelineEvent[] } {
  const alertBy = new Map(d.alerts.map((a) => [a.id, a]));
  const rows: Row[] = [];
  const seenTx = new Set<string>();
  const q = d.meta?.quoteSymbol ?? "SOL";
  for (const c of d.cases) {
    c.removals.forEach((r, i) => {
      if (seenTx.has(r.txSig)) return;
      seenTx.add(r.txSig);
      const a = alertBy.get(r.txSig) ?? null;
      const pick = (key: "sharePct" | "quoteRemoved") => {
        const ref = r.evidenceRefs?.[key];
        if (ref) {
          const [pid, rid] = ref.split("#");
          const row = d.packs[pid]?.rows.find((x) => x.id === rid);
          if (row && row.key === key) return fromEvidence(d.packs[pid], rid);
        }
        return fromRecord({ ref: "state/cases.json", pointer: `/${c.id}/removals/${i}/${key}`, label: key === "sharePct" ? "Share of the quote vault removed" : "Quote side removed", value: r[key] ?? null, unit: key === "sharePct" ? "pct" : q, kind: "state" });
      };
      rows.push({
        key: `r-${r.txSig}`,
        atMs: Date.parse(r.at),
        kind: "remove",
        txSig: r.txSig,
        at: fromRecord({ ref: "state/cases.json", pointer: `/${c.id}/removals/${i}/at`, label: "Removal time (CoinGecko block_timestamp)", value: r.at, unit: "iso", kind: "state" }),
        share: pick("sharePct"),
        amount: pick("quoteRemoved"),
        remover: c.remover,
        alert: a,
        caseState: c.state,
        severity: a?.severity ?? null,
        backfilled: a?.backfilled ?? false,
      });
    });
    c.refills.forEach((f, i) => {
      if (seenTx.has(f.txSig)) return;
      seenTx.add(f.txSig);
      const r = f.evidence ? fromEvidence({ schema: "tripwire.evidence.v1", id: c.id, createdAt: c.updatedAt, rows: [f.evidence], bodies: [] }, f.evidence.id) : null;
      rows.push({
        key: `a-${f.txSig}`,
        atMs: Date.parse(f.at),
        kind: "refill",
        txSig: f.txSig,
        at: fromRecord({ ref: "state/cases.json", pointer: `/${c.id}/refills/${i}/at`, label: "Add time (CoinGecko block_timestamp)", value: f.at, unit: "iso", kind: "state" }),
        share: null,
        amount: r ? { ...r, packId: null } : fromRecord({ ref: "state/cases.json", pointer: `/${c.id}/refills/${i}/quoteAdded`, label: "Quote side added", value: f.quoteAdded, unit: q, kind: "state" }),
        remover: null,
        alert: null,
        caseState: null,
        severity: null,
        backfilled: false,
      });
    });
  }
  // Alerts whose case is no longer in the state still belong on the line.
  for (const a of d.alerts) {
    if (seenTx.has(a.id)) continue;
    seenTx.add(a.id);
    const v = alertView(a);
    rows.push({ key: `r-${a.id}`, atMs: v.eventMs, kind: "remove", txSig: a.id, at: v.eventAt!, share: v.share, amount: v.quoteRemoved, remover: a.remover, alert: a, caseState: null, severity: a.severity, backfilled: a.backfilled });
  }
  rows.sort((x, y) => x.atMs - y.atMs);

  // Drawing: removal steps by their exact share; adds as a share of the vault before the first removal drawn.
  const firstRemoval = d.cases.flatMap((c) => c.removals).sort((x, y) => x.at.localeCompare(y.at))[0];
  const base = firstRemoval?.quoteVaultPre ?? null;
  const events: PoolTimelineEvent[] = rows.map((r) => {
    const a = r.alert;
    const share = typeof r.share?.value === "number" ? r.share.value : null;
    const added = typeof r.amount?.value === "number" ? r.amount.value : null;
    return {
      id: r.txSig,
      atMs: r.atMs,
      kind: r.kind,
      sharePct: r.kind === "remove" ? share : base && added != null ? Math.min(100, (100 * added) / base) : null,
      severity: r.severity,
      alerted: !!a,
      backfilled: r.backfilled,
      disputed: a?.disputed ?? false,
      ghostSharePct: a ? alertView(a).event.ghostSharePct ?? null : null,
    };
  });
  return { rows, events };
}

/* ======================================================================
 * The page
 * ==================================================================== */

function PoolRecord({ d }: { d: Extract<Loaded, { kind: "pool" }> }) {
  const m = d.meta;
  const q = m?.quoteSymbol ?? "SOL";
  const { rows, events } = buildRows(d);
  const armedAtMs = d.cursor ? Date.parse(d.cursor.firstScannedAt) : null;
  const removals = rows.filter((r) => r.kind === "remove");
  const adds = rows.filter((r) => r.kind === "refill");
  const newest = d.alerts[d.alerts.length - 1] ?? null;
  const f = d.facts;
  const alertIds = new Set(d.alerts.map((a) => a.id));
  const alertSeverity = Object.fromEntries(d.alerts.map((a) => [a.id, a.severity]));
  const nameRow = newest ? fromEvidence(newest.evidence, "pool.name") : null;
  const name = (typeof nameRow?.value === "string" ? nameRow.value : null) ?? m?.name ?? null;
  const uRef = (pointer: string, label: string, value: number | string | null, unit: "count" | "iso" | "USD" | "text" | "address") =>
    fromRecord({ ref: "state/universe.json", pointer: `/pools/${d.universeIndex}${pointer}`, label, value, unit, kind: "state" });
  const mega = d.universePool?.inclusion.findIndex((x) => x.kind === "megafilter") ?? -1;
  const megaInc = mega >= 0 && d.universePool ? d.universePool.inclusion[mega] : null;
  const openCase = d.universePool?.inclusion.find((x) => x.kind === "open-case") ?? null;
  const shared: Array<Receipt | null> = rows.flatMap((r) => [r.share, r.amount, r.at]);
  if (newest) {
    const n = poolNowReceipts(d, newest);
    shared.push(n.q, n.b, n.rep, n.qUsd);
    for (const r of newest.evidence.rows) shared.push(fromEvidence(newest.evidence, r.id));
  }
  registerReceipts(shared);
  const countR = (id: string, label: string, value: number, formula: string) => computed({ id, label, value, unit: "count", formula, inputs: [] });
  const removalsR = countR("pool-removals", "Removals recorded for this pool", removals.length, "count of distinct removal transactions in state/cases.json and alerts for this pool");
  const addsR = countR("pool-adds", "Times money was put back, recorded in this pool's follow-up files", adds.length, "count of distinct add transactions recorded in this pool's cases");
  const watchedR = countR("pool-watched", "Pools Tripwire watches from CoinGecko's busiest list", d.watchedCount, "count of pools in state/universe.json with a megafilter inclusion");

  // Creation: the story alert's copy (hashed with the alert), else the watch list's.
  const createdR =
    f?.poolCreatedAt ?? (d.universePool?.poolCreatedAt ? uRef("/poolCreatedAt", "Pool created at (CoinGecko pool_created_at)", d.universePool.poolCreatedAt, "iso") : null);
  const createdIso = typeof createdR?.value === "string" ? createdR.value : null;
  const creator = (typeof f?.poolCreator?.value === "string" ? f.poolCreator.value : null) ?? m?.origin?.creator ?? null;
  const story = newest && f ? { a: newest, f } : null;
  const storyRemovedAt = typeof story?.f.removedAt?.value === "string" ? story.f.removedAt.value : null;
  const storyMs = storyRemovedAt ? Date.parse(storyRemovedAt) : null;
  const addsSince = storyMs !== null ? adds.filter((r) => r.atMs > storyMs) : adds;

  const s = cliffScale(events, createdIso ? Date.parse(createdIso) : null, d.nowMs);
  const cliffEvents: CliffEvent[] = events.map((e) => ({
    id: e.id,
    atMs: e.atMs,
    kind: e.kind,
    sharePct: e.sharePct,
    severity: e.severity,
    alerted: e.alerted,
    backfilled: e.backfilled,
    disputed: e.disputed,
    ghostSharePct: e.ghostSharePct ?? null,
  }));
  const priceRow = newest ? (fromEvidence(newest.evidence, "price.before") ?? fromEvidence(newest.evidence, "price.after")) : null;

  return (
    <article aria-labelledby="pool-title">
      <nav aria-label="Breadcrumb" className="face flex flex-wrap items-center gap-x-2 gap-y-1 pt-6 text-small text-muted sm:pt-8">
        <Link href="/#feed" className="link">
          Money taken out
        </Link>
        <span aria-hidden="true">/</span>
        <span aria-current="page">
          Pot <span className="ledger">{d.address.slice(0, 4)}…{d.address.slice(-4)}</span>
        </span>
      </nav>

      <section className="pt-6 pb-10 lg:pt-10">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Eyebrow>{m ? <GlossaryTerm id="exchanges">{DEX_LABEL[m.dex]}</GlossaryTerm> : "Pool"}</Eyebrow>
          {d.universePool ? <Tag tone="verified">watched by Tripwire now</Tag> : <Tag>not in the watch list now</Tag>}
          {d.cases.some((c) => c.state === "open" || c.state === "escalated") ? (
            <Tag tone="warning">
              <GlossaryTerm id="case">follow-up</GlossaryTerm> open
            </Tag>
          ) : null}
        </div>
        <p className="mt-3 text-h2 leading-tight">
          <UntrustedText value={name} max={40} className="font-medium" />
        </p>
        <p className="face mt-1 text-small text-muted">The name as its creator typed it: the coin on the left, traded for {q} on the right.</p>
        <h1 id="pool-title" className="face mt-2 text-title font-semibold">
          Money in and out of this <GlossaryTerm id="coin">coin</GlossaryTerm>&rsquo;s trading <GlossaryTerm id="pool">pot</GlossaryTerm>, as Tripwire recorded it
        </h1>
        <ul className="face mt-3 flex max-w-measure flex-col gap-1 text-small text-muted">
          {d.universePool && megaInc && megaInc.kind === "megafilter" ? (
            <li>
              <span className="text-ink">
                #<Num r={uRef(`/inclusion/${mega}/rank`, "Rank on CoinGecko's list of the busiest pools (by 24 h trading volume)", megaInc.rank, "count")} />
              </span>{" "}
              on CoinGecko&rsquo;s list of the busiest pools by 24 h trading (Tripwire watches <Num r={watchedR} /> from it)
            </li>
          ) : openCase && openCase.kind === "open-case" ? (
            <li>
              Kept on watch while its <GlossaryTerm id="case">follow-up</GlossaryTerm> is open
            </li>
          ) : null}
          {createdIso ? (
            <li>
              Created{" "}
              <Num r={createdR} label="Pool created at">
                {utcDateTime(createdIso)}
              </Num>
              {creator ? (
                <>
                  {" "}
                  by <Address value={creator} label="Pool creator" />
                </>
              ) : null}
            </li>
          ) : null}
          {story && storyRemovedAt && story.f.creatorIsRemover?.value === true ? (
            <li>
              The{" "}
              <Num r={story.f.creatorIsRemover} label="Remover is the pool creator" className="face">
                same wallet
              </Num>{" "}
              took out{" "}
              {typeof story.f.shareWords?.value === "string" ? (
                <>
                  <Num r={story.f.shareWords} label="Share taken, in plain words" className="face">
                    {story.f.shareWords.value}
                  </Num>{" "}
                  of its <GlossaryTerm id="sol-side">{q}</GlossaryTerm>
                </>
              ) : (
                <>
                  <Num r={story.f.share} label={`Share of the pot's ${q} side taken`} /> of its {q}
                </>
              )}{" "}
              at{" "}
              <Num r={story.f.removedAt} label="Removal time">
                {utcTime(storyRemovedAt)}
              </Num>
            </li>
          ) : null}
          <li>
            <Num r={removalsR} /> {plural(removals.length, "removal")} · money put back <Num r={addsR} /> {plural(adds.length, "time", "times")} (recorded in its
            follow-up files). How much the creator put in when the pot was created is not in Tripwire&rsquo;s records.
          </li>
        </ul>
        {story ? <FactChips facts={story.f} className="mt-4" /> : null}

        {story ? (
          <div className="mt-8 border-t border-line pt-6">
            <StoryStrip alert={story.a} facts={story.f} title={d.alerts.length > 1 ? "The latest alert, step by step" : "What happened, step by step"} />
            <p className="mt-5">
              <Link href={`/alert/${story.a.id}`} className="press face inline-flex min-h-11 items-center gap-2 rounded-pill bg-ink px-5 text-small font-semibold text-on-ink hover:opacity-90">
                See what happened <ArrowRight size={12} />
              </Link>
            </p>
          </div>
        ) : null}

        <div className="mt-8 rounded-md border border-line-strong bg-surface p-4 sm:p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Eyebrow>
              The pot&rsquo;s <GlossaryTerm id="sol-side">{q} side</GlossaryTerm>, {s.fromCreation ? "from its creation" : "step by step"}
            </Eyebrow>
            <span className="ledger text-caption text-muted">recorded by the agent</span>
          </div>
          <figure className="m-0 mt-6" aria-label={`The pot's ${q} side over time: ${removals.length} ${plural(removals.length, "removal")} and ${adds.length} ${plural(adds.length, "add")} recorded; every value is listed below.`}>
            {story && storyMs !== null ? (
              <CliffNote atPct={cliffPct(storyMs, s)}>
                {story.f.creatorIsRemover?.value === true ? (
                  <>
                    <Num r={story.f.creatorIsRemover} label="Remover is the pool creator" className="face font-semibold">
                      Same wallet
                    </Num>{" "}
                    takes <Num r={story.f.share} label={`Share of the pot's ${q} side taken`} className="font-semibold" />
                  </>
                ) : (
                  <>
                    A wallet takes <Num r={story.f.share} label={`Share of the pot's ${q} side taken`} className="font-semibold" />
                  </>
                )}{" "}
                <span className="whitespace-nowrap">
                  ·{" "}
                  <Num r={story.f.removedAt} label="Removal time">
                    {utcTime(storyRemovedAt!)}
                  </Num>
                </span>
              </CliffNote>
            ) : null}
            <div className={!story || cliffEvents.length > 1 ? "pt-4" : ""}>
              <CliffLine events={cliffEvents} scale={s} height={120} armedAtMs={armedAtMs} price={d.price} flags hideMarkFor={story?.a.id ?? null} className="sm:h-[140px]!" />
            </div>
            <CliffFoot
              start={
                s.fromCreation && createdIso ? (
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
                      <Num r={createdR} label="Pool created at">
                        {utcTime(createdIso)}
                      </Num>
                    </span>
                  </>
                ) : (
                  <span className="ledger text-caption text-muted">{utcDateTime(s.startMs)}</span>
                )
              }
              end={
                story && addsSince.length ? (
                  <>
                    <Num r={countR("pool-adds-since", "Adds recorded after the latest alerted removal", addsSince.length, "count of add transactions in this pool's cases later than the removal")} />{" "}
                    {plural(addsSince.length, "add")} recorded since
                  </>
                ) : story && story.f.anythingPutBack?.value === false ? (
                  <>
                    <Num r={story.f.anythingPutBack} label="Anything put back" className="face">
                      Nothing
                    </Num>{" "}
                    put back since
                  </>
                ) : (
                  <span className="text-muted">now, {utcTime(d.nowMs)}</span>
                )
              }
              note={
                <>
                  {s.folded ? <>the break in the line skips a long stretch with nothing recorded · </> : null}
                  right edge: now, {utcTime(d.nowMs)}
                </>
              }
            />
          </figure>
          <div className="mt-4 flex flex-col gap-2 border-t border-line pt-3">
            <PoolTimelineLegend showArming={armedAtMs !== null} />
            <p className="text-caption text-muted">
              Each step down is the share of the pot&rsquo;s {q} that left in that transaction (from the transaction&rsquo;s own balances). Adds step back up relative to the
              pot before the first removal. Trades between events are not drawn.
              {d.price && priceRow ? (
                <>
                  {" "}
                  The faint line is the coin&rsquo;s{" "}
                  <Num r={priceRow} label="Coin price from CoinGecko's 5-minute candles (stored response)" className="face">
                    price
                  </Num>{" "}
                  from CoinGecko&rsquo;s 5-minute candles, scaled to its highest point.
                </>
              ) : null}
              {armedAtMs !== null ? (
                <>
                  {" "}
                  Tripwire&rsquo;s first look at this pot was the run that started at{" "}
                  <Num r={fromRecord({ ref: "state/cursors.json", pointer: `/${d.address}/firstScannedAt`, label: "First scan of this pool (start of that run)", value: d.cursor!.firstScannedAt, unit: "iso", kind: "state" })} />;
                  removals found in that first look (it also reads the pot&rsquo;s recent history) are marked &ldquo;<GlossaryTerm id="found-on-first-look">found on first look</GlossaryTerm>&rdquo;.
                </>
              ) : null}
            </p>
          </div>
        </div>

        {story ? <NotProof className="mt-6 max-w-measure" /> : null}
      </section>

      <div className="flex flex-col gap-14">
        <Section id="events" index="01" title="Every removal and add recorded" lede={
            <>
              Oldest first. Each row opens its <GlossaryTerm id="receipt">receipt</GlossaryTerm>; removals that alerted link to their full record.
            </>
          }
        >
          {rows.length ? (
            <ol className="flex flex-col">
              {rows.map((r) => (
                <li
                  key={r.key}
                  className="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] gap-x-3 gap-y-1 border-b border-line py-3 md:grid-cols-[1.25rem_12rem_minmax(0,1fr)_9rem_9rem] md:items-baseline"
                >
                  <span className="pt-1">
                    {r.kind === "refill" ? (
                      <svg width="12" height="10" viewBox="0 0 10 8" aria-hidden="true" className="text-verified">
                        <path d="M1 7 L5 1.5 L9 7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    ) : r.severity ? (
                      <SeverityGlyph severity={r.severity} />
                    ) : (
                      <span className="ml-1.5 inline-block h-3 w-px bg-muted" aria-hidden="true" />
                    )}
                  </span>
                  <span className="text-small">
                    <Num r={r.at} />
                  </span>
                  <span className="col-start-2 min-w-0 text-small md:col-start-auto">
                    <span className="face font-semibold">{r.kind === "refill" ? "Put back" : "Taken out"}</span>{" "}
                    {r.kind === "remove" ? (
                      <span className="text-muted">
                        by <Address value={r.remover ?? ""} label="Remover" />{" "}
                        {r.alert ? (
                          <>
                            ·{" "}
                            <Link href={`/alert/${r.alert.id}`} className="face link font-semibold text-ink">
                              alert
                            </Link>{" "}
                            <SeverityBadge severity={r.alert.severity} className="ml-1 text-caption" />
                            {r.backfilled ? <span> · found on first look</span> : null}
                          </>
                        ) : (
                          <>
                            · no alert · tx <Sig value={r.txSig} label="Removal transaction" />
                          </>
                        )}
                      </span>
                    ) : (
                      <span className="text-muted">
                        tx <Sig value={r.txSig} label="Add transaction" />
                      </span>
                    )}
                  </span>
                  <span className="col-start-3 row-start-1 text-right md:col-start-auto md:row-start-auto">
                    {r.share ? <Num r={r.share} className="text-title font-semibold" /> : <span className="text-small text-muted">—</span>}
                  </span>
                  <span className="col-start-3 text-right text-small md:col-start-auto">
                    <Num r={r.amount} />
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <Empty title="Nothing recorded for this pot" body="Tripwire records a removal only after checking it on Solana. Every run is still listed under Runs, with or without a finding." />
          )}
          {d.pending.length || d.seen.length ? (
            <div className="mt-6 grid gap-4 md:grid-cols-2">
              {d.pending.length ? (
                <div className="rounded-md border border-dashed border-line-strong p-4">
                  <h3 className="face font-semibold">Waiting for the Solana RPC</h3>
                  <p className="mt-1 text-small text-muted">Seen on CoinGecko, not yet read on chain; retried next run. Nothing is concluded until then.</p>
                  <ul className="mt-2 flex flex-col gap-1 text-small">
                    {d.pending.map((p) => (
                      <li key={p.txSig}>
                        <Sig value={p.txSig} label="Pending transaction" />
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {d.seen.length ? (
                <div className="rounded-md border border-dashed border-line-strong p-4">
                  <h3 className="face font-semibold">Not alerted</h3>
                  <p className="mt-1 text-small text-muted">
                    Not confirmed on Solana (the transaction did not match CoinGecko&rsquo;s event), or excluded by policy. Logged in the run record only.
                  </p>
                  <ul className="mt-2 flex flex-col gap-1 text-small">
                    {d.seen.map(([sig, s]) => (
                      <li key={sig} className="flex flex-wrap gap-x-2">
                        <Sig value={sig} label="Transaction" /> <span className="text-muted">{s.outcome === "unverified" ? "not confirmed on Solana" : "excluded"}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}
        </Section>

        <Section id="about" index="02" title="About this pot">
          <dl className="grid gap-x-8 gap-y-4 text-small sm:grid-cols-2 lg:grid-cols-3">
            <Fact term="Name as typed by its creator">
              <UntrustedText value={name} />
              <span className="face mt-1 block text-caption text-muted">
                Anyone can name a coin anything: the name says nothing about who made it. A coin called &ldquo;OpenAI&rdquo; has nothing to do with OpenAI.
              </span>
            </Fact>
            <Fact term="Pot address">
              <Address value={d.address} label="Pool" />
            </Fact>
            <Fact term="Exchange">{m ? DEX_LABEL[m.dex] : <span className="text-muted">unknown</span>}</Fact>
            <Fact term={<><GlossaryTerm id="mint">Coin ID</GlossaryTerm> (mint)</>}>{m ? <Address value={m.baseMint} label="Token mint" /> : <span className="text-muted">unknown</span>}</Fact>
            <Fact term={`For developers: ${q}'s ID (quote mint)`}>{m ? <Address value={m.quoteMint} label="Quote mint" /> : <span className="text-muted">unknown</span>}</Fact>
            <Fact term="Created (CoinGecko)">
              {d.universePool?.poolCreatedAt ? (
                <Num r={uRef("/poolCreatedAt", "Pool created at (CoinGecko pool_created_at)", d.universePool.poolCreatedAt, "iso")} />
              ) : createdR ? (
                <Num r={createdR} />
              ) : (
                <span className="text-muted">n/a</span>
              )}
            </Fact>
            <Fact term="How it was created">
              {m?.origin ? (
                <span>
                  {m.origin.kind === "pumpswap-user"
                    ? "PumpSwap pot created by a wallet, which holds the pot's ownership share (LP tokens)"
                    : m.origin.kind === "pumpfun-canonical"
                      ? "pump.fun migration (migration LP is burned)"
                      : m.origin.kind === "damm-v2"
                        ? "Meteora DAMM v2 pot (each depositor's share is held as a position token, an NFT)"
                        : "unknown"}
                  {m.origin.creator ? (
                    <span className="block text-muted">
                      creator <Address value={m.origin.creator} label="Pool creator" />
                    </span>
                  ) : null}
                </span>
              ) : (
                <span className="text-muted">not read yet</span>
              )}
            </Fact>
          </dl>
          <p className="mt-6">
            <a
              href={reportMistakeUrl({ kind: "pool", id: d.address })}
              target="_blank"
              rel="noopener noreferrer"
              className="press face inline-flex min-h-11 items-center gap-2 rounded-pill border border-line-strong bg-surface px-5 text-small font-semibold hover:border-ink"
            >
              Report a mistake <ArrowRight size={12} />
            </a>
          </p>
        </Section>

        <details id="proof" className="group rounded-md border border-line-strong bg-surface">
          <summary className="flex cursor-pointer list-none items-start justify-between gap-4 rounded-md p-5 hover:bg-surface-2 sm:p-6 [&::-webkit-details-marker]:hidden">
            <span>
              <span className="face block text-title font-semibold">The proof — for auditors and developers</span>
              <span className="human mt-1 block max-w-measure text-small text-muted">
                The pot read from Solana next to CoinGecko&rsquo;s figure, and every follow-up file for this pot.
              </span>
            </span>
            <span aria-hidden="true" className="mt-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-pill border border-line-strong motion-safe:transition-transform motion-safe:duration-200 group-open:rotate-180">
              <svg width="12" height="8" viewBox="0 0 12 8">
                <path d="M1 1.5 L6 6.5 L11 1.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
          </summary>
          <div className="flex flex-col gap-14 border-t border-line px-4 pt-2 pb-8 sm:px-6">
            <Section
              id="now"
              index="03"
              title="On Solana against CoinGecko"
              lede="The pot's SOL or USDC account read from Solana, next to the reserve CoinGecko reports. Tripwire reads both only when it writes an alert or its follow-up readings, so this is the newest such reading, not a live value."
            >
              <PoolNow d={d} newest={newest} />
            </Section>

            <Section id="cases" index="04" title="Follow-up files" lede="One follow-up file per wallet that took money out of this pot. It holds that wallet's removals here, anything put back, and how its state changed.">
              {d.cases.length ? (
                <div className="flex flex-col gap-6">
                  <ul className="face flex flex-wrap gap-x-5 gap-y-1.5 text-small text-muted">
                    {(["open", "escalated", "refilled", "closed"] as const).map((st) => (
                      <li key={st} className="inline-flex items-center gap-1.5">
                        <CaseGlyph state={st} /> {CASE_WORD[st]}
                      </li>
                    ))}
                  </ul>
                  {d.cases.map((c) => (
                    <CaseView key={c.id} c={c} packs={d.packs} alertIds={alertIds} alertSeverity={alertSeverity} quoteSymbol={q} nowMs={d.nowMs} />
                  ))}
                </div>
              ) : (
                <Empty title="No follow-up file for this pot" body="A follow-up file opens when a removal confirmed on Solana is recorded for a wallet in this pot." />
              )}
            </Section>
          </div>
        </details>
      </div>
      <ReceiptSheet receipts={shared} />
    </article>
  );
}

function poolNowReceipts(d: Extract<Loaded, { kind: "pool" }>, newest: AlertFile) {
  const af = d.aftermath;
  const fromAf = (id: string | null) => (af && id ? fromEvidence(af.evidence, id) : null);
  const q = af ? fromAf(af.values.quoteVaultNow) : fromEvidence(newest.evidence, newest.poolNow?.quoteVaultNowEvidenceId ?? "quoteVault.now");
  const b = af ? fromAf(af.values.baseVaultNow) : fromEvidence(newest.evidence, newest.poolNow?.baseVaultNowEvidenceId ?? "baseVault.now");
  const rep = af ? fromAf(af.values.reportedReserveUsd) : fromEvidence(newest.evidence, newest.poolNow?.reportedReserveUsdEvidenceId ?? "pool.reportedReserveUsd");
  const qUsd = af ? null : fromEvidence(newest.evidence, "quoteVault.nowUsd");
  const when = af ? `${af.horizon === "1h" ? "one hour" : "one day"} after the newest alert` : "when the newest alert was written";
  return { q, b, rep, qUsd, when };
}

function PoolNow({ d, newest }: { d: Extract<Loaded, { kind: "pool" }>; newest: AlertFile | null }) {
  if (!newest) {
    return <Empty title="No reading yet" body="Tripwire reads a pool's vault and CoinGecko's reported reserve only when it writes an alert for that pool, then again one hour and one day later." />;
  }
  const { q, b, rep, qUsd, when } = poolNowReceipts(d, newest);
  return (
    <div>
      <div className="grid gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-2">
        <Reading title="Quote vault on chain" source="Solana RPC">
          <span className="block text-display font-bold leading-none">
            <Num r={q} voice="readout" />
          </span>
          {qUsd ? (
            <span className="mt-2 block text-small text-muted">
              ≈ <Num r={qUsd} /> at CoinGecko&rsquo;s {newest.pool.quoteSymbol} price (Tripwire computation)
            </span>
          ) : null}
          <span className="mt-1 block text-small text-muted">
            plus <Num r={b} /> of the token
          </span>
        </Reading>
        <Reading title="Reserve CoinGecko reports" source="CoinGecko API">
          <span className="block text-display font-bold leading-none">
            <Num r={rep} voice="readout" />
          </span>
          <span className="mt-2 block text-small text-muted">reserve_in_usd on the pool endpoint, both sides</span>
        </Reading>
      </div>
      <p className="mt-3 text-small text-muted">
        Read {when} (
        <Link href={`/alert/${newest.id}`} className="link">
          alert {newest.id.slice(0, 4)}…{newest.id.slice(-4)}
        </Link>
        ). Open a value for its exact fetch time. The two can differ: CoinGecko&rsquo;s reserve is an index value, the vault is the token account itself.
      </p>
    </div>
  );
}

function Reading({ title, source, children }: { title: string; source: string; children: ReactNode }) {
  return (
    <div className="bg-surface p-5 sm:p-6">
      <div className="flex items-baseline justify-between gap-2">
        <Eyebrow>{title}</Eyebrow>
        <span className="face text-caption text-muted">{source}</span>
      </div>
      <div className="mt-4">{children}</div>
    </div>
  );
}

function Fact({ term, children }: { term: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt>
        <Eyebrow>{term}</Eyebrow>
      </dt>
      <dd className="mt-1 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-md border border-dashed border-line-strong p-5">
      <h3 className="face font-semibold">{title}</h3>
      <p className="mt-1 max-w-measure text-small text-muted">{body}</p>
    </div>
  );
}

function Invalid() {
  return (
    <section className="pt-10 sm:pt-16">
      <div className="max-w-2xl rounded-md border border-dashed border-line-strong bg-surface p-6 sm:p-8">
        <h1 className="face text-h2 font-bold">That is not a Solana address</h1>
        <p className="mt-2 text-muted">Pool pages are addressed by the pool account&rsquo;s base58 address.</p>
        <p className="mt-5 text-small font-semibold">
          <Link href="/#feed" className="face link inline-flex items-center gap-1">
            Money taken out, last 24 hours <ArrowRight size={12} />
          </Link>
        </p>
      </div>
    </section>
  );
}

/** A valid address Tripwire has no record of: the line stops here (no taut line, no pool name). */
function NeverWatched({ address }: { address: string }) {
  return (
    <section aria-labelledby="never-title" className="flex max-w-2xl flex-col gap-4 pt-12 sm:pt-16">
      <LineEnd />
      <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">Never watched</p>
      <h1 id="never-title" className="face text-h1 font-bold">
        Tripwire has never watched this address.
      </h1>
      <div className="max-w-measure text-lead text-muted">
        <p>
          <span className="ledger text-body text-ink [overflow-wrap:anywhere]">{address}</span> is not in the watch list and has no alert, case or check in the record.
          Tripwire watches the busiest new trading pots on two Solana exchanges (PumpSwap and Meteora DAMM v2), picked from CoinGecko&rsquo;s list each run. No record does NOT mean it is safe: it means
          this address was not looked at.
        </p>
        <p className="mt-3 text-body">If this is a coin&rsquo;s ID (its mint address) rather than a pot, check the coin instead: it lists every watched pot of that coin.</p>
      </div>
      <ul className="face mt-4 flex flex-wrap gap-x-6 gap-y-2 border-t border-line pt-5 text-small font-semibold">
        <li>
          <Link href={`/check?mint=${encodeURIComponent(address)}`} className="link inline-flex items-center gap-1">
            Check it as a coin <ArrowRight size={12} />
          </Link>
        </li>
        <li>
          <Link href="/#feed" className="link inline-flex items-center gap-1">
            Money taken out, last 24 hours <ArrowRight size={12} />
          </Link>
        </li>
        <li>
          <Link href="/limits" className="link inline-flex items-center gap-1">
            What it cannot see <ArrowRight size={12} />
          </Link>
        </li>
      </ul>
    </section>
  );
}

function Unreachable({ error }: { error: string }) {
  return (
    <section className="mt-10 rounded-md border border-fault bg-surface p-6" role="alert">
      <h1 className="face text-title font-semibold text-fault">This pool&rsquo;s record could not be read</h1>
      <p className="mt-1 text-small">The data branch did not answer. Nothing is shown rather than something partial; this page retries within five minutes.</p>
      <p className="ledger mt-3 text-caption text-muted [overflow-wrap:anywhere]">{error}</p>
    </section>
  );
}

function PoolSkeleton() {
  return (
    <div aria-hidden="true" className="pt-12 pb-10">
      <div className="h-5 w-40 rounded-sm bg-surface-2" />
      <div className="mt-4 h-10 w-72 max-w-full rounded-sm bg-surface-2" />
      <div className="mt-8 h-56 rounded-md border border-line bg-surface" />
    </div>
  );
}
