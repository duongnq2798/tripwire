import type { Metadata } from "next";
import Link from "next/link";
import { cacheLife } from "next/cache";
import { Suspense, type ReactNode } from "react";
import type { AftermathFile, AlertFile, Case, PendingVerification, Pool, PoolCursor, SeenTx, Severity } from "../../../../agent/types";
import { Address, Sig } from "@/components/address";
import { ArrowRight } from "@/components/icons";
import { Rc as Num, ReceiptSheet, registerReceipts } from "@/components/alert/rc";
import { SeverityBadge, SeverityGlyph } from "@/components/severity-badge";
import { Tripline } from "@/components/tripline";
import { LineEnd } from "@/components/line-end";
import { UntrustedText } from "@/components/untrusted-text";
import { CaseGlyph, CaseView, CASE_WORD, type Packs } from "@/components/alert/case-view";
import { reportMistakeUrl } from "@/components/alert/report-link";
import { Eyebrow, Section, Tag } from "@/components/alert/section";
import { PoolTimeline, PoolTimelineLegend, timelineWindow, type PoolTimelineEvent } from "@/components/pool/pool-timeline";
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
    title: name ? `Pool ${name}` : `Pool ${address.slice(0, 4)}…${address.slice(-4)}`,
    description: "Every liquidity removal and add Tripwire recorded for this pool, its cases, and the vault on chain against CoinGecko's reported reserve. Data by CoinGecko API.",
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
    };
  } catch (e) {
    return { kind: "error", nowMs, error: e instanceof Error ? e.message.replace(/https?:\/\/\S+/g, "<url>") : "unknown error" };
  }
}

async function PoolContent({ address }: { address: string }) {
  "use cache";
  cacheLife({ stale: 60, revalidate: 60, expire: 3600 });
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
  const w = timelineWindow(events, d.nowMs, armedAtMs);
  const removals = rows.filter((r) => r.kind === "remove");
  const adds = rows.filter((r) => r.kind === "refill");
  const newest = d.alerts[d.alerts.length - 1] ?? null;
  const alertIds = new Set(d.alerts.map((a) => a.id));
  const alertSeverity = Object.fromEntries(d.alerts.map((a) => [a.id, a.severity]));
  const nameRow = newest ? fromEvidence(newest.evidence, "pool.name") : null;
  const name = (typeof nameRow?.value === "string" ? nameRow.value : null) ?? m?.name ?? null;
  const uRef = (pointer: string, label: string, value: number | string | null, unit: "count" | "iso" | "USD" | "text") =>
    fromRecord({ ref: "state/universe.json", pointer: `/pools/${d.universeIndex}${pointer}`, label, value, unit, kind: "state" });
  const mega = d.universePool?.inclusion.findIndex((x) => x.kind === "megafilter") ?? -1;
  const megaInc = mega >= 0 && d.universePool ? d.universePool.inclusion[mega] : null;
  const openCase = d.universePool?.inclusion.find((x) => x.kind === "open-case") ?? null;
  const shared: Array<Receipt | null> = rows.flatMap((r) => [r.share, r.amount, r.at]);
  if (newest) {
    const n = poolNowReceipts(d, newest);
    shared.push(n.q, n.b, n.rep, n.qUsd);
  }
  registerReceipts(shared);
  const countR = (id: string, label: string, value: number, formula: string) => computed({ id, label, value, unit: "count", formula, inputs: [] });

  return (
    <article aria-labelledby="pool-title">
      <nav aria-label="Breadcrumb" className="face flex flex-wrap items-center gap-x-2 gap-y-1 pt-6 text-small text-muted sm:pt-8">
        <Link href="/#feed" className="link">
          Removals caught
        </Link>
        <span aria-hidden="true">/</span>
        <span aria-current="page">
          Pool <span className="ledger">{d.address.slice(0, 4)}…{d.address.slice(-4)}</span>
        </span>
      </nav>

      <section className="pt-6 pb-10 lg:pt-10">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Eyebrow>{m ? DEX_LABEL[m.dex] : "Pool"}</Eyebrow>
          {d.universePool ? <Tag tone="verified">watched</Tag> : <Tag>not in the watch list now</Tag>}
          {d.cases.some((c) => c.state === "open" || c.state === "escalated") ? <Tag tone="warning">open case</Tag> : null}
        </div>
        <p className="mt-3 text-h2 leading-tight">
          <UntrustedText value={name} max={40} className="font-medium" />
        </p>
        <h1 id="pool-title" className="face mt-2 text-title font-semibold">
          Liquidity in and out of this pool, as Tripwire recorded it
        </h1>
        <p className="mt-2 max-w-measure text-small text-muted">
          Pool <Address value={d.address} label="Pool" />
          {m ? (
            <>
              {" "}
              · token <Address value={m.baseMint} label="Token mint" /> · quote {q}
            </>
          ) : null}
          {d.universePool && megaInc && megaInc.kind === "megafilter" ? (
            <>
              {" "}
              · watched as rank <Num r={uRef(`/inclusion/${mega}/rank`, "Rank on its megafilter page", megaInc.rank, "count")} /> on page{" "}
              <Num r={uRef(`/inclusion/${mega}/page`, "Megafilter page", megaInc.page, "count")} /> of CoinGecko&rsquo;s busiest pools
            </>
          ) : null}
          {openCase && openCase.kind === "open-case" ? <> · kept watched for an open case</> : null}.
        </p>

        <div className="mt-8 rounded-md border border-line-strong bg-surface p-4 sm:p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Eyebrow>The pool&rsquo;s {q} side, step by step</Eyebrow>
            <span className="text-small text-muted">
              <Num r={countR("pool-removals", "Removals recorded for this pool", removals.length, "count of distinct removal transactions in state/cases.json and alerts for this pool")} /> {plural(removals.length, "removal")} ·{" "}
              <Num r={countR("pool-adds", "Adds recorded for this pool", adds.length, "count of distinct add transactions recorded in this pool's cases")} /> {plural(adds.length, "add")} recorded
            </span>
          </div>
          <div className="mt-6">
            {events.length ? (
              <PoolTimeline
                events={events}
                window={w}
                armedAtMs={armedAtMs}
                height={132}
                nowMs={d.nowMs}
                label={`Tripline for this pool: ${removals.length} ${plural(removals.length, "removal")} and ${adds.length} ${plural(adds.length, "add")} recorded; every value is listed in the table below.`}
              />
            ) : (
              <>
                <Tripline events={[]} window={w} armedAtMs={armedAtMs} height={64} marks={false} />
                <p className="mt-3 text-small text-muted">No removals in the window. The line stays taut until a removal is checked on Solana.</p>
              </>
            )}
          </div>
          <div className="mt-4 flex flex-col gap-2 border-t border-line pt-3">
            <PoolTimelineLegend showArming={armedAtMs !== null} />
            <p className="text-caption text-muted">
              Each step down is the share of the quote vault that left in that transaction (from the transaction&rsquo;s own balances). Adds step back up relative to the vault
              before the first removal. Trades between events are not drawn.
              {armedAtMs !== null ? (
                <>
                  {" "}
                  Tripwire&rsquo;s first look at this pool was the run that started at{" "}
                  <Num r={fromRecord({ ref: "state/cursors.json", pointer: `/${d.address}/firstScannedAt`, label: "First scan of this pool (start of that run)", value: d.cursor!.firstScannedAt, unit: "iso", kind: "state" })} />;
                  removals found in that first look (its look-back reads the pool&rsquo;s recent history, up to the moment of the scan) are marked &ldquo;found on first look&rdquo;.
                </>
              ) : null}
            </p>
          </div>
        </div>
      </section>

      <div className="flex flex-col gap-14">
        <Section id="events" index="01" title="Every removal and add recorded" lede="Newest last. Each row opens its receipt; alerted removals link to their full record.">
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
                    <span className="face font-semibold">{r.kind === "refill" ? "Added back" : "Removed"}</span>{" "}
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
                            {r.backfilled ? <span> · backfilled</span> : null}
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
            <Empty title="Nothing recorded for this pool" body="Tripwire records a removal only after checking it on Solana. Every run is still listed under Runs, with or without a finding." />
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

        <Section
          id="now"
          index="02"
          title="On chain against CoinGecko"
          lede="The pool's quote vault read from Solana, next to the reserve CoinGecko reports. Tripwire reads both only when it writes an alert or its aftermath, so this is the newest such reading, not a live value."
        >
          <PoolNow d={d} newest={newest} />
        </Section>

        <Section id="cases" index="03" title="Cases" lede="One case per remover in this pool. A case holds that address's removals here, anything added back, and how its state changed.">
          {d.cases.length ? (
            <div className="flex flex-col gap-6">
              <ul className="face flex flex-wrap gap-x-5 gap-y-1.5 text-small text-muted">
                {(["open", "escalated", "refilled", "closed"] as const).map((s) => (
                  <li key={s} className="inline-flex items-center gap-1.5">
                    <CaseGlyph state={s} /> {CASE_WORD[s]}
                  </li>
                ))}
              </ul>
              {d.cases.map((c) => (
                <CaseView key={c.id} c={c} packs={d.packs} alertIds={alertIds} alertSeverity={alertSeverity} quoteSymbol={q} nowMs={d.nowMs} />
              ))}
            </div>
          ) : (
            <Empty title="No case for this pool" body="A case opens when a removal checked on Solana is recorded for a remover in this pool." />
          )}
        </Section>

        <Section id="about" index="04" title="About this pool">
          <dl className="grid gap-x-8 gap-y-4 text-small sm:grid-cols-2 lg:grid-cols-3">
            <Fact term="Pool address">
              <Address value={d.address} label="Pool" />
            </Fact>
            <Fact term="Exchange">{m ? DEX_LABEL[m.dex] : <span className="text-muted">unknown</span>}</Fact>
            <Fact term="Token mint">{m ? <Address value={m.baseMint} label="Token mint" /> : <span className="text-muted">unknown</span>}</Fact>
            <Fact term="Quote mint">{m ? <Address value={m.quoteMint} label="Quote mint" /> : <span className="text-muted">unknown</span>}</Fact>
            <Fact term="Pool created (CoinGecko)">
              {d.universePool?.poolCreatedAt ? (
                <Num r={uRef("/poolCreatedAt", "Pool created at (CoinGecko pool_created_at)", d.universePool.poolCreatedAt, "iso")} />
              ) : (
                <span className="text-muted">n/a</span>
              )}
            </Fact>
            <Fact term="How it was created">
              {m?.origin ? (
                <span>
                  {m.origin.kind === "pumpswap-user"
                    ? "PumpSwap pool created by a wallet (the creator holds the LP)"
                    : m.origin.kind === "pumpfun-canonical"
                      ? "pump.fun migration (migration LP is burned)"
                      : m.origin.kind === "damm-v2"
                        ? "Meteora DAMM v2 pool (liquidity in position NFTs)"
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
            <Fact term="Name (CoinGecko, untrusted text)">
              <UntrustedText value={name} />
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

function Fact({ term, children }: { term: string; children: ReactNode }) {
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
            Removals caught <ArrowRight size={12} />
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
          Tripwire watches about 100 busy PumpSwap and Meteora DAMM v2 pools, picked from CoinGecko each run. No record is not a clean bill: it means
          this address was not looked at.
        </p>
        <p className="mt-3 text-body">If this is a token mint rather than a pool, check the token instead: it lists every watched pool of that mint.</p>
      </div>
      <ul className="face mt-4 flex flex-wrap gap-x-6 gap-y-2 border-t border-line pt-5 text-small font-semibold">
        <li>
          <Link href={`/check?mint=${encodeURIComponent(address)}`} className="link inline-flex items-center gap-1">
            Check it as a token <ArrowRight size={12} />
          </Link>
        </li>
        <li>
          <Link href="/#feed" className="link inline-flex items-center gap-1">
            Removals caught <ArrowRight size={12} />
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
      <p className="mt-1 text-small">The data branch did not answer. Nothing is shown rather than something partial; this page retries within a minute.</p>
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
