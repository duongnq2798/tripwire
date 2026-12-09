import type { ReactNode } from "react";
import type { AftermathFile, AlertFile } from "../../../agent/types";
import { Sig } from "@/components/address";
import { Rc as Num } from "./rc";
import { computed, fromEvidence, fromRecord, requestLine } from "@/lib/receipts";
import { Eyebrow, Tag } from "./section";
import { alertRec, ev } from "./records";
import { humanizeIsoInText, lastIsoInText, utcDateTime } from "@/lib/time";

/**
 * What happened after the removal: did the remover sell (R4), the 1 h and 24 h aftermath records, and the pool's
 * vault on chain against CoinGecko's reported reserve at alert time. Missing data is a named state, never a zero.
 */

function Card({ title, state, children }: { title: string; state: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col rounded-md border border-line-strong bg-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Eyebrow>{title}</Eyebrow>
        {state}
      </div>
      <div className="mt-3 flex flex-1 flex-col gap-2">{children}</div>
    </div>
  );
}

export function RemoverActivity({ a, nowMs }: { a: AlertFile; nowMs: number }) {
  const ra = a.removerActivity;
  const windowR = ev(a, "remover.windowMin") ?? (ra ? alertRec(a, "/removerActivity/windowMin", "R4 window (minutes after the removal)", ra.windowMin, "count") : null);
  const reason = ev(a, "remover.reason") ?? (ra?.reason ? alertRec(a, "/removerActivity/reason", "Why n/a", ra.reason, "text") : null);
  const reasonEnd = reason && typeof reason.value === "string" ? lastIsoInText(reason.value) : null;
  if (!ra) {
    return (
      <Card title="Did the remover sell?" state={<Tag>n/a, not counted</Tag>}>
        <p className="text-small text-muted">No remover check is recorded for this alert. Missing data is never counted as &ldquo;not sold&rdquo;.</p>
      </Card>
    );
  }
  const state = ra.status === "sold" ? <Tag tone="warning">Sold</Tag> : ra.status === "not_sold" ? <Tag>No sale found</Tag> : <Tag>n/a, not counted</Tag>;
  return (
    <Card title="Did the remover sell?" state={state}>
      {ra.status === "sold" ? (
        <>
          <p className="face font-semibold">
            The remover sold the token within <Num r={windowR} /> minutes of the removal.
          </p>
          <ul className="flex flex-col gap-1 text-small">
            {ra.sells.map((s, i) => (
              <li key={s.txSig} className="flex flex-wrap gap-x-2">
                <Num r={alertRec(a, `/removerActivity/sells/${i}/at`, "Sale time", s.at, "iso")} />
                <span>
                  sold <Num r={alertRec(a, `/removerActivity/sells/${i}/baseSold`, "Tokens sold", s.baseSold, "token")} />
                </span>
                {s.volumeUsd != null ? <Num r={alertRec(a, `/removerActivity/sells/${i}/volumeUsd`, "Sale value, USD (CoinGecko)", s.volumeUsd, "USD")} /> : null}
                <Sig value={s.txSig} label="Sale transaction" />
              </li>
            ))}
          </ul>
        </>
      ) : ra.status === "not_sold" ? (
        <p className="face font-semibold">
          No sale of the token by the remover was found within <Num r={windowR} /> minutes.
        </p>
      ) : (
        <>
          <p className="face font-semibold">n/a, not counted.</p>
          <p className="text-small">
            <span className="face block text-caption text-muted">
              Reason, as of the start of the run that wrote the alert (
              <Num r={alertRec(a, "/createdAt", "Start of the run that wrote the alert", a.createdAt, "iso")}>{utcDateTime(a.createdAt)}</Num>)
            </span>
            <Num r={reason}>{reason && typeof reason.value === "string" ? humanizeIsoInText(reason.value) : undefined}</Num>
          </p>
          {reasonEnd !== null && nowMs > reasonEnd ? (
            <p className="text-small text-muted">
              That window has since closed (
              <Num r={reason}>{utcDateTime(reasonEnd)}</Num>). The alert is never edited, so its answer stays n/a.
            </p>
          ) : null}
          <p className="text-small text-muted">Rule R4 treats this as unknown, never as &ldquo;not sold&rdquo;.</p>
        </>
      )}
      {ra.provenance.length ? (
        <ul className="mt-auto flex flex-col gap-1 border-t border-line pt-2 text-caption text-muted">
          {ra.provenance.map((p, i) => (
            <li key={i} className="ledger [overflow-wrap:anywhere]">
              {requestLine(p.request)} · fetched{" "}
              <Num r={alertRec(a, `/removerActivity/provenance/${i}/fetchedAt`, "Fetched at", p.fetchedAt, "iso")} />
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

export function AftermathCard({ a, horizon, file, nowMs }: { a: AlertFile; horizon: "1h" | "24h"; file: AftermathFile | null; nowMs: number }) {
  const hours = horizon === "1h" ? 1 : 24;
  const title = horizon === "1h" ? "One hour later" : "One day later";
  if (!file) {
    const created = alertRec(a, "/createdAt", "Start of the run that wrote the alert (alert createdAt)", a.createdAt, "iso");
    const dueMs = Date.parse(a.createdAt) + hours * 3_600_000;
    const due = computed({ id: `aftermath-${horizon}-due`, label: `Aftermath ${horizon} due`, value: new Date(dueMs).toISOString(), unit: "iso", formula: `alert.createdAt + ${horizon}`, inputs: [created] });
    const overdue = nowMs > dueMs;
    return (
      <Card title={title} state={<Tag>{overdue ? "Due" : "Not yet"}</Tag>}>
        <p className="face font-semibold">{overdue ? "Due, not written yet." : "Not yet."}</p>
        <p className="text-small text-muted">
          {overdue ? "It was due at " : "Due at "}
          <Num r={due} />. {overdue ? "The next scheduled run writes it; it is a separate record and never edits this alert." : "Tripwire then re-reads the vaults and CoinGecko's reserve as a separate record; this alert is never edited."}
        </p>
      </Card>
    );
  }
  const pack = file.evidence;
  const row = (id: string | null) => (id ? fromEvidence(pack, id) : null);
  const ref = `aftermath/${a.id}-${horizon}.json`;
  const state = file.status === "ok" ? <Tag tone="verified">Recorded</Tag> : file.status === "partial" ? <Tag tone="warning">Partial</Tag> : <Tag>n/a</Tag>;
  return (
    <Card title={title} state={state}>
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 text-small">
        <dt className="text-muted">Quote vault on chain</dt>
        <dd className="text-right">
          <Num r={row(file.values.quoteVaultNow)} />
        </dd>
        <dt className="text-muted">Token vault on chain</dt>
        <dd className="text-right">
          <Num r={row(file.values.baseVaultNow)} />
        </dd>
        <dt className="text-muted">CoinGecko reported reserve</dt>
        <dd className="text-right">
          <Num r={row(file.values.reportedReserveUsd)} />
        </dd>
        <dt className="text-muted">Price change since the removal</dt>
        <dd className="text-right">
          <Num r={row(file.values.priceChangePct)} />
        </dd>
        <dt className="text-muted">Added back</dt>
        <dd className="text-right">
          <Num r={row(file.values.refillQuoteAdded)} />
        </dd>
      </dl>
      {file.values.remover ? <RemoverRecord v={file.values.remover} row={row} /> : null}
      <p className="mt-auto border-t border-line pt-2 text-caption text-muted">
        Observed <Num r={fromRecord({ ref, pointer: "/observedAt", label: "Observed at", value: file.observedAt, unit: "iso", kind: "aftermath" })} />
        {file.reasons.map((x, i) => (
          <span key={i}>
            {" · "}
            <Num r={fromRecord({ ref, pointer: `/reasons/${i}`, label: "Note", value: x, unit: "text", kind: "aftermath" })} />
          </span>
        ))}
      </p>
    </Card>
  );
}

/**
 * The remover's swap record from CoinGecko wallet PnL, read for the 1 h record. Past swaps only: it says nothing
 * about intent and no rule reads it.
 */
const swaps = (r: { value: unknown } | null) => (r?.value === 1 ? "swap" : "swaps");

function RemoverRecord({ v, row }: { v: NonNullable<AftermathFile["values"]["remover"]>; row: (id: string | null) => ReturnType<typeof fromEvidence> }) {
  const hasToken = v.tokenBuys !== null || v.tokenSells !== null;
  const tokens = row(v.tokens);
  const tokenCount = tokens ? Number(tokens.value) : NaN;
  // A wallet CoinGecko has no swaps for: one line, not "all 0 tokens it swapped, $0".
  if (!hasToken && tokenCount === 0) {
    return (
      <div className="border-t border-line pt-2">
        <span className="face block text-caption text-muted">The remover&rsquo;s swaps, as CoinGecko records them</span>
        <dl className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 text-small">
          <dt className="text-muted">Swaps by this wallet, any token</dt>
          <dd className="text-right">
            <Num r={tokens}>none recorded</Num>
          </dd>
        </dl>
      </div>
    );
  }
  return (
    <div className="border-t border-line pt-2">
      <span className="face block text-caption text-muted">The remover&rsquo;s swaps, as CoinGecko records them</span>
      <dl className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 text-small">
        {hasToken ? (
          <>
            <dt className="text-muted">
              Bought this token, <Num r={row(v.tokenBuys)} /> {swaps(row(v.tokenBuys))}
            </dt>
            <dd className="text-right">
              <Num r={row(v.tokenBoughtUsd)} />
            </dd>
            <dt className="text-muted">
              Sold this token, <Num r={row(v.tokenSells)} /> {swaps(row(v.tokenSells))}
            </dt>
            <dd className="text-right">
              <Num r={row(v.tokenSoldUsd)} />
            </dd>
            <dt className="text-muted">Realized PnL on this token</dt>
            <dd className="text-right">
              <Num r={row(v.tokenRealizedUsd)} />
            </dd>
          </>
        ) : (
          <>
            <dt className="text-muted">This token</dt>
            <dd className="text-right text-muted">no swaps recorded</dd>
          </>
        )}
        <dt className="text-muted">
          Realized PnL, all <Num r={tokens} /> {tokenCount === 1 ? "token" : "tokens"} it swapped
        </dt>
        <dd className="text-right">
          <Num r={row(v.realizedUsd)} />
        </dd>
      </dl>
    </div>
  );
}

export function PoolAtAlert({ a }: { a: AlertFile }) {
  const q = ev(a, a.poolNow?.quoteVaultNowEvidenceId ?? "quoteVault.now");
  const qUsd = ev(a, "quoteVault.nowUsd");
  const b = ev(a, a.poolNow?.baseVaultNowEvidenceId ?? "baseVault.now");
  const rep = ev(a, a.poolNow?.reportedReserveUsdEvidenceId ?? "pool.reportedReserveUsd");
  return (
    <Card title="Pool when the alert was written" state={null}>
      <div className="grid grid-cols-2 gap-4">
        <div className="min-w-0">
          <span className="face block text-caption text-muted">On chain (Solana RPC)</span>
          <span className="block text-lead font-semibold [overflow-wrap:anywhere]">
            <Num r={q} />
          </span>
          {qUsd ? (
            <span className="block text-small text-muted">
              ≈ <Num r={qUsd} />
            </span>
          ) : null}
          <span className="block text-small text-muted">
            + <Num r={b} />
          </span>
        </div>
        <div className="min-w-0">
          <span className="face block text-caption text-muted">CoinGecko reports</span>
          <span className="block text-lead font-semibold [overflow-wrap:anywhere]">
            <Num r={rep} />
          </span>
          <span className="block text-small text-muted">reserve in USD</span>
        </div>
      </div>
      <p className="mt-auto border-t border-line pt-2 text-caption text-muted">
        Both read once, when the alert was written; open a value for its fetch time. Tripwire does not poll pools between runs.
      </p>
    </Card>
  );
}
