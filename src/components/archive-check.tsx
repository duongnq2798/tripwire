"use client";

/**
 * The archived coin check. The site is static files now, so the lookup runs here: it reads /check/mints.json
 * (every alert in the archive, grouped by coin, written at build time) and lists the alerts on the pasted coin.
 * It says nothing about the coin after the archive time.
 */
import Link from "next/link";
import { useEffect, useState, useSyncExternalStore, type FormEvent } from "react";
import type { Severity } from "../../agent/types";
import { SeverityGlyph } from "@/components/severity-badge";
import { githubBlobUrl } from "@/lib/site";

type Row = [id: string, eventAt: string, severity: Severity, dex: string, quote: string, sharePct: number | null, page: 0 | 1];
type Archive = { archivedAt: string; alerts: number; byMint: Record<string, Row[]> };

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const DEX: Record<string, string> = { pumpswap: "PumpSwap", "meteora-damm-v2": "Meteora DAMM v2" };
const SEVERITY: Record<Severity, string> = { NOTICE: "Notice", WARNING: "Warning", CRITICAL: "Critical" };

const noSubscribe = () => () => {};
const mintInUrl = () => new URLSearchParams(window.location.search).get("mint")?.trim() ?? "";

const utc = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

export function ArchiveCheck() {
  // The ?mint= of the address (empty on the server, so hydration matches the static HTML).
  const fromUrl = useSyncExternalStore(noSubscribe, mintInUrl, () => "");
  const [typed, setTyped] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<string | null>(null);
  const value = typed ?? fromUrl;
  const mint = submitted ?? fromUrl;
  const [data, setData] = useState<Archive | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!mint || data) return;
    fetch("/check/mints.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: Archive) => setData(d))
      .catch(() => setFailed(true));
  }, [mint, data]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const m = value.trim();
    setSubmitted(m);
    const url = new URL(window.location.href);
    url.searchParams.set("mint", m);
    url.hash = "answer";
    window.history.replaceState(null, "", url);
  };

  const rows = mint && data ? (data.byMint[mint] ?? []) : null;

  return (
    <>
      <form onSubmit={submit} role="search" aria-label="Check a coin" className="flex max-w-[40rem] flex-col gap-2 min-[480px]:flex-row">
        <label htmlFor="check-mint" className="sr-only-text">
          The coin&rsquo;s ID (its mint address)
        </label>
        <input
          id="check-mint"
          name="mint"
          value={value}
          onChange={(e) => setTyped(e.target.value)}
          required
          placeholder="Paste the coin's ID"
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          className="ledger h-12 w-full min-w-0 rounded-pill border border-line-strong bg-surface px-5 text-small placeholder:text-muted min-[480px]:flex-1"
        />
        <button type="submit" className="press face h-12 shrink-0 rounded-pill bg-ink px-6 text-body font-semibold text-on-ink">
          Look it up
        </button>
      </form>

      <section id="answer" aria-live="polite" className="max-w-[40rem]">
        {mint && !MINT_RE.test(mint) ? (
          <p className="text-body">That does not look like a Solana coin ID: it should be 32 to 44 letters and digits, with no 0, O, I or l.</p>
        ) : failed ? (
          <p className="text-body">The archive file could not be read. Try again in a moment.</p>
        ) : mint && !data ? (
          <p className="text-small text-muted">Reading the archive…</p>
        ) : rows && rows.length === 0 ? (
          <p className="text-body">
            <span className="face font-semibold">No removal on record for this coin</span> up to {utc(data!.archivedAt)}. Tripwire only watched the busiest trading pots, so this is not a clean bill of health, and it says nothing about the coin today.
          </p>
        ) : rows ? (
          <div>
            <p className="text-body">
              <span className="face font-semibold">
                {rows.length === 1 ? "1 removal" : `${rows.length} removals`} on record for this coin
              </span>{" "}
              before Tripwire stopped. Each one is a receipt you can check on Solana; none of them says anything about the coin today.
            </p>
            <ul className="mt-3 flex flex-col divide-y divide-line border-y border-line">
              {rows.slice(0, 50).map(([id, at, sev, dex, quote, share, page]) => (
                <li key={id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5 text-small">
                  <span className="flex items-center gap-2">
                    <SeverityGlyph severity={sev} />
                    <span className="face font-semibold">{SEVERITY[sev]}</span>
                    <span className="ledger text-muted">{utc(at)}</span>
                  </span>
                  <span className="text-muted">
                    {share !== null ? `${share >= 99.95 ? ">99.9" : share.toFixed(1)}% of the ${quote} side, ` : ""}
                    {DEX[dex] ?? dex}
                  </span>
                  {page ? (
                    <Link href={`/alert/${id}`} className="face link font-semibold">
                      Open the alert
                    </Link>
                  ) : (
                    <a href={githubBlobUrl(`alerts/${id}.json`)} className="face link font-semibold">
                      Open the record on GitHub
                    </a>
                  )}
                </li>
              ))}
            </ul>
            {rows.length > 50 && <p className="mt-2 text-caption text-muted">Showing the newest 50 of {rows.length}.</p>}
          </div>
        ) : null}
      </section>
    </>
  );
}
