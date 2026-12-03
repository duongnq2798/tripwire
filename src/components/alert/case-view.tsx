import Link from "next/link";
import type { Case, CaseState, EvidencePack, EvidenceUnit, QuoteSymbol, Severity } from "../../../agent/types";
import { Address, Sig } from "@/components/address";
import { Rc as Num } from "./rc";
import { SeverityBadge } from "@/components/severity-badge";
import { PoolTimeline, timelineWindow, type PoolTimelineEvent } from "@/components/pool/pool-timeline";
import { fromEvidence, type Receipt } from "@/lib/receipts";
import { Eyebrow } from "./section";
import { caseRec } from "./records";
import { plural } from "@/lib/text";

/**
 * A case (one pool + one remover): its state drawn as the line's shape, its removals and refills with receipts,
 * and its history. Used on /alert/[sig] and /pool/[address].
 */

export const CASE_WORD: Record<CaseState, string> = { open: "Open case", escalated: "Escalated", refilled: "Refilled", closed: "Closed" };
const CASE_SHORT: Record<CaseState, string> = { open: "Open", escalated: "Escalated", refilled: "Refilled", closed: "Closed" };
const CASE_NOTE: Record<CaseState, string> = {
  open: "The line stays at the lowered level after the removal.",
  escalated: "A further removal by the same address raised the severity.",
  refilled: "Liquidity was added back after the removals.",
  closed: "No removal or add for the closing period, or tracked without an alert.",
};

/** The case state as a line shape (open: stepped down; escalated: two steps; refilled: down then up; closed: flat hair). */
export function CaseGlyph({ state, className = "" }: { state: CaseState; className?: string }) {
  const d =
    state === "open"
      ? "M1 3 H8 L10 10 H23"
      : state === "escalated"
        ? "M1 2 H6 L7.5 6.5 H13 L14.5 11 H23"
        : state === "refilled"
          ? "M1 3 H6 L8 10 H13 L15 5 H23"
          : "M1 7 H23";
  return (
    <svg width="24" height="13" viewBox="0 0 24 13" aria-hidden="true" className={`shrink-0 ${state === "closed" ? "text-muted" : "text-ink"} ${className}`}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export type Packs = Record<string, EvidencePack>;

/** A receipt for a case removal value: the cited evidence row when its pack is loaded and the key matches, else the state record. */
function removalReceipt(c: Case, i: number, key: "sharePct" | "quoteRemoved" | "quoteRemovedUsd", unit: EvidenceUnit, label: string, packs: Packs): Receipt {
  const r = c.removals[i];
  const ref = r.evidenceRefs?.[key];
  if (ref) {
    const [packId, rowId] = ref.split("#");
    const pack = packs[packId];
    const row = pack?.rows.find((x) => x.id === rowId);
    if (pack && row && row.key === key) {
      const rec = fromEvidence(pack, rowId);
      if (rec) return rec;
    }
  }
  return caseRec(c, `/removals/${i}/${key}`, label, (r[key] as number | null) ?? null, unit);
}

function hasDigit(s: string) {
  return /\d/.test(s);
}

/** Timeline events for one case: its removals and refills (refill height relative to the vault before the first removal). */
export function caseEvents(c: Case, alertIds: Set<string>): PoolTimelineEvent[] {
  const sorted = [...c.removals].sort((a, b) => a.at.localeCompare(b.at));
  const base = sorted[0]?.quoteVaultPre ?? null;
  const out: PoolTimelineEvent[] = sorted.map((r) => ({
    id: r.txSig,
    atMs: Date.parse(r.at),
    kind: "remove",
    sharePct: r.sharePct,
    severity: alertIds.has(r.txSig) ? (c.severity ?? null) : null,
    alerted: alertIds.has(r.txSig),
    backfilled: false,
  }));
  for (const f of c.refills) {
    out.push({
      id: f.txSig,
      atMs: Date.parse(f.at),
      kind: "refill",
      sharePct: base && base > 0 ? Math.min(100, (100 * f.quoteAdded) / base) : null,
      severity: null,
      alerted: false,
      backfilled: false,
    });
  }
  return out.sort((x, y) => x.atMs - y.atMs);
}

export function CaseView({
  c,
  packs,
  alertIds,
  alertSeverity,
  quoteSymbol,
  nowMs,
  current,
  headingLevel = 3,
}: {
  c: Case;
  packs: Packs;
  /** Removal signatures that have an alert page. */
  alertIds: Set<string>;
  /** Severity per alert id (alert files), for the flags. */
  alertSeverity?: Record<string, Severity>;
  quoteSymbol: QuoteSymbol;
  nowMs: number;
  /** The alert being viewed (highlighted in the lists). */
  current?: string;
  headingLevel?: 2 | 3;
}) {
  const events = caseEvents(c, alertIds).map((e) => (alertSeverity?.[e.id] ? { ...e, severity: alertSeverity[e.id] } : e));
  const w = timelineWindow(events, nowMs);
  const H = headingLevel === 2 ? "h2" : "h3";
  const removals = c.removals.map((r, i) => ({ r, i })).sort((a, b) => a.r.at.localeCompare(b.r.at));
  return (
    <div className="rounded-md border border-line-strong bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line px-4 py-3 sm:px-5">
        <H className="face flex items-center gap-2.5 text-title font-semibold">
          <CaseGlyph state={c.state} />
          {CASE_WORD[c.state]}
        </H>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {c.severity ? <SeverityBadge severity={c.severity} /> : <span className="face text-small text-muted">no severity (tracked only)</span>}
          <span className="ledger text-caption text-muted">case {c.id}</span>
        </span>
      </div>
      <div className="px-4 py-4 sm:px-5">
        <p className="text-small text-muted">
          Remover <Address value={c.remover} label="Remover" className="text-ink" /> · {CASE_NOTE[c.state]}
        </p>
        <div className="mt-4">
          <PoolTimeline
            events={events}
            window={w}
            height={64}
            nowMs={nowMs}
            label={`Case line: ${c.removals.length} ${plural(c.removals.length, "removal")} and ${c.refills.length} ${plural(c.refills.length, "refill")} by this address in this pool; values are listed below.`}
          />
        </div>

        <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-3 text-small sm:grid-cols-4">
          <div>
            <dt>
              <Eyebrow>Opened (run start)</Eyebrow>
            </dt>
            <dd className="mt-0.5 text-caption sm:text-small">
              <Num r={caseRec(c, "/openedAt", "Case opened: the start of the run that opened it (the removal it found can be later)", c.openedAt, "iso")} />
            </dd>
          </div>
          <div>
            <dt>
              <Eyebrow>Last activity</Eyebrow>
            </dt>
            <dd className="mt-0.5 text-caption sm:text-small">
              <Num r={caseRec(c, "/updatedAt", "Case updated", c.updatedAt, "iso")} />
            </dd>
          </div>
          <div>
            <dt>
              <Eyebrow>No re-alert before</Eyebrow>
            </dt>
            <dd className="mt-0.5 text-caption sm:text-small">{c.cooldownUntil ? <Num r={caseRec(c, "/cooldownUntil", "Cooldown until", c.cooldownUntil, "iso")} /> : <span className="text-muted">no cooldown</span>}</dd>
          </div>
          <div>
            <dt>
              <Eyebrow>Watched until</Eyebrow>
            </dt>
            <dd className="mt-0.5 text-caption sm:text-small">
              <Num r={caseRec(c, "/watchUntil", "Pool kept watched until", c.watchUntil, "iso")} />
            </dd>
          </div>
        </dl>

        <div className="mt-6 grid gap-6 md:grid-cols-2">
          <div>
            <Eyebrow>Removals by this address</Eyebrow>
            <ol className="mt-2 flex flex-col">
              {removals.map(({ r, i }) => (
                <li key={r.txSig} className={`grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-t border-line py-2 text-small ${r.txSig === current ? "font-semibold" : ""}`}>
                  <span className="min-w-0">
                    <Num r={caseRec(c, `/removals/${i}/at`, "Removal time (CoinGecko block_timestamp)", r.at, "iso")} />
                    <span className="block text-caption text-muted">
                      {alertIds.has(r.txSig) ? (
                        r.txSig === current ? (
                          <span>this alert</span>
                        ) : (
                          <Link href={`/alert/${r.txSig}`} className="link">
                            alert {r.txSig.slice(0, 4)}…{r.txSig.slice(-4)}
                          </Link>
                        )
                      ) : (
                        <>
                          no alert · tx <Sig value={r.txSig} label="Removal transaction" />
                        </>
                      )}
                    </span>
                  </span>
                  <span className="text-right">
                    <Num r={removalReceipt(c, i, "sharePct", "pct", "Share of the quote vault removed", packs)} />
                    <span className="block text-caption text-muted">
                      <Num r={removalReceipt(c, i, "quoteRemoved", quoteSymbol, "Quote side removed", packs)} />
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          </div>
          <div>
            <Eyebrow>Added back after the first removal</Eyebrow>
            {c.refills.length ? (
              <ol className="mt-2 flex flex-col">
                {c.refills.map((f, i) => {
                  const r = f.evidence ? fromEvidence({ schema: "tripwire.evidence.v1", id: c.id, createdAt: c.updatedAt, rows: [f.evidence], bodies: [] }, f.evidence.id) : null;
                  return (
                    <li key={f.txSig} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-t border-line py-2 text-small">
                      <span className="min-w-0">
                        <Num r={caseRec(c, `/refills/${i}/at`, "Add time (CoinGecko block_timestamp)", f.at, "iso")} />
                        <span className="block text-caption text-muted">
                          tx <Sig value={f.txSig} label="Add transaction" />
                        </span>
                      </span>
                      <span className="text-right">
                        <Num r={r ? { ...r, packId: null } : caseRec(c, `/refills/${i}/quoteAdded`, "Quote side added", f.quoteAdded, quoteSymbol)} />
                      </span>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="mt-2 border-t border-line py-2 text-small text-muted">Nothing added back by any address since the first removal of this episode.</p>
            )}
          </div>
        </div>

        <div className="mt-6">
          <Eyebrow>History</Eyebrow>
          <ol className="mt-2 flex flex-col">
            {c.history.map((h, i) => (
              <li key={i} className="grid gap-x-4 gap-y-0.5 border-t border-line py-2 text-small sm:grid-cols-[11rem_12rem_minmax(0,1fr)]">
                <Num r={caseRec(c, `/history/${i}/at`, "Case change time", h.at, "iso")} />
                <span className="face flex items-center gap-1.5 font-semibold">
                  <span className="text-muted">{h.from ? CASE_SHORT[h.from] : "New"}</span>
                  <span aria-hidden="true" className="text-muted">
                    →
                  </span>
                  <span className="sr-only-text">to</span>
                  {CASE_SHORT[h.to]}
                </span>
                <span className="min-w-0 text-muted [overflow-wrap:anywhere]">
                  {hasDigit(h.reason) ? <Num r={caseRec(c, `/history/${i}/reason`, "Reason", h.reason, "text")} /> : h.reason}
                  {" · "}
                  {alertIds.has(h.findingId) ? (
                    h.findingId === current ? (
                      "this alert"
                    ) : (
                      <Link href={`/alert/${h.findingId}`} className="link">
                        alert {h.findingId.slice(0, 4)}…{h.findingId.slice(-4)}
                      </Link>
                    )
                  ) : (
                    <Sig value={h.findingId.split(":").pop() ?? h.findingId} label="Finding transaction" />
                  )}
                </span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}
