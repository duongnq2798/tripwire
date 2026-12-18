import type { Metadata } from "next";
import Link from "next/link";
import { cacheLife } from "next/cache";
import type { ReactNode } from "react";
import type { AlertFile, EvidenceRow, RunFile } from "../../../agent/types";
import { Sig } from "@/components/address";
import { ArrowRight } from "@/components/icons";
import { Num } from "@/components/receipt";
import { UntrustedText } from "@/components/untrusted-text";
import { alertView, DEX_LABEL } from "@/lib/alert-view";
import { getAlert, getRun, listAlerts, listRuns, type RunIndexEntry } from "@/lib/data";
import { computed, fromEvidence, fromRecord, requestLine, type Receipt } from "@/lib/receipts";
import { ANCHOR_DONE, ANCHOR_NOT_YET } from "@/lib/anchor-copy";
import { ATTRIBUTION, ATTRIBUTION_URL } from "@/lib/site";
import { utcDateTime } from "@/lib/time";
import { PUBLIC_SOLANA_RPCS } from "@/lib/verify-run";
import { GlossaryTerm } from "@/components/glossary-term";

export const metadata: Metadata = {
  title: "Sources",
  description: "The endpoint x-ray: every element on Tripwire traced to the CoinGecko API endpoint, the Solana RPC method or the Tripwire computation it comes from, and why.",
};

/* ======================================================================
 * The map (what calls what, and where it shows). Endpoint keys match RunFile.calls byEndpoint / byMethod.
 * ==================================================================== */

interface Source {
  key: string;
  name: string;
  /** Request shape without any key (the CoinGecko key is a header and is never stored). */
  request: string;
  shows: string[];
  why: string;
  when: string;
}

const COINGECKO: Source[] = [
  {
    key: "/onchain/networks/solana/pools/{pool}/liquidity_events",
    name: "Liquidity events",
    request: "GET /onchain/networks/solana/pools/{pool}/liquidity_events?kind=remove&volume_in_usd_greater_than=…&cursor=…",
    shows: ["Every removal in the feed: transaction, remover, time", "CoinGecko’s USD volume, shown beside the chain amount", "Refills (kind=add) for pools with an open case"],
    why: "The trigger. Tripwire reads removals newer than each pool’s cursor, then checks each one on Solana.",
    when: "Every run, every watched pool",
  },
  {
    key: "/onchain/pools/megafilter",
    name: "Pool megafilter",
    request: "GET /onchain/pools/megafilter?networks=solana&dexes=pumpswap,meteora-damm-v2&reserve_in_usd_min=…&h24_volume_usd_min=…&sort=h24_volume_usd_desc&page=…",
    shows: ["Which pools are watched (each hairline on the home page)", "Pools watched, in the run record"],
    why: "The universe: the busiest PumpSwap and Meteora DAMM v2 pools paired with SOL or USDC.",
    when: "Hourly",
  },
  {
    key: "/onchain/networks/solana/pools/{pool}",
    name: "Pool",
    request: "GET /onchain/networks/solana/pools/{pool}",
    shows: ["Pool name (untrusted text)", "Reported reserve, beside the vault balance read on chain"],
    why: "Context for an alert, and the reported side of reported-versus-onchain.",
    when: "Once per alert",
  },
  {
    key: "/onchain/networks/solana/pools/{pool}/ohlcv/minute",
    name: "Pool candles, 5 minutes",
    request: "GET /onchain/networks/solana/pools/{pool}/ohlcv/minute?aggregate=5&limit=…",
    shows: ["Price before and after the removal", "Price change in the aftermath"],
    why: "What the token’s price did around the removal. Candles exist only where trades happened.",
    when: "Once per alert; aftermath",
  },
  {
    key: "/onchain/networks/solana/pools/{pool}/trades",
    name: "Pool trades",
    request: "GET /onchain/networks/solana/pools/{pool}/trades",
    shows: ["Remover later sold (R4), or n/a when the trades do not reach back far enough"],
    why: "Did the address that withdrew sell the token afterwards. Never read as “did not sell” when the window is not covered.",
    when: "Per alert, after the R4 window",
  },
  {
    key: "/onchain/networks/solana/pools/multi/{pools}",
    name: "Pools, batched",
    request: "GET /onchain/networks/solana/pools/multi/{pool},{pool},…",
    shows: ["Reported reserve at 1 hour and 24 hours after an alert", "Metadata for pools kept by an open case"],
    why: "One call for up to thirty pools, so the aftermath fits the budget.",
    when: "Aftermath; universe gaps",
  },
  {
    key: "/onchain/wallets/{address}/pnl",
    name: "Wallet PnL",
    request: "GET /onchain/wallets/{remover}/pnl?networks=solana&per_page=300",
    shows: ["The remover’s swaps of the token: buys, sells, USD in and out, realized PnL", "The remover’s realized PnL across every token it swapped"],
    why: "Context one hour after an alert: what CoinGecko records about the remover’s own trading. Past swaps only; no rule reads it.",
    when: "Aftermath, 1 hour (from 9 Dec 2026)",
  },
];

const RPC: Source[] = [
  {
    key: "getTransaction",
    name: "getTransaction",
    request: "getTransaction(signature, { encoding: “jsonParsed”, commitment: “confirmed”, maxSupportedTransactionVersion: 1 })",
    shows: ["“Confirmed on Solana”: no error, signer, pool program, block time", "Share of the pool removed: the vault’s balance before and after", "SOL or USDC removed"],
    why: "The fact itself. Every decision uses these chain amounts, not CoinGecko’s USD figure.",
    when: "Once per removal (retried while pending)",
  },
  {
    key: "getTokenAccountBalance",
    name: "getTokenAccountBalance",
    request: "getTokenAccountBalance(vault)",
    shows: ["What the pool’s vaults hold now", "Vault balances in the aftermath"],
    why: "The onchain side of reported-versus-onchain.",
    when: "Per alert; aftermath",
  },
  {
    key: "getTokenSupply",
    name: "getTokenSupply",
    request: "getTokenSupply(lpMint)",
    shows: ["Remover’s share of the LP supply burned (PumpSwap)"],
    why: "Context: how much of the pool’s LP the remover held.",
    when: "Per alert",
  },
  {
    key: "getAccountInfo",
    name: "getAccountInfo",
    request: "getAccountInfo(pool)",
    shows: ["Pool origin and creator (context only)"],
    why: "Whether the remover created the pool. Recorded as context; no rule reads it in v1.",
    when: "Once per pool",
  },
  {
    key: "getSignaturesForAddress",
    name: "getSignaturesForAddress",
    request: "getSignaturesForAddress(remover | agent wallet, { limit, until })",
    shows: ["R4 fallback: the remover’s own later transactions", "Anchor: has this run’s memo already been sent?"],
    why: "Covers R4 when CoinGecko’s trades do not; keeps the memo idempotent.",
    when: "A few removals per run; each anchor",
  },
  {
    key: "sendTransaction",
    name: "getLatestBlockhash, sendTransaction, getSignatureStatuses",
    request: "Memo-program transaction from the agent wallet: “tripwire v1|{slot}|{hash}|alerts:{n}”",
    shows: ["The run’s Solana anchor"],
    why: "Stamps each run’s fingerprint (its hash) on Solana’s public ledger. A guard refuses any transaction with a program other than Memo or ComputeBudget.",
    when: "Each run, once funded",
  },
];

const COMPUTED: Array<{ name: string; formula: string; shows: string }> = [
  { name: "Share of the pool removed", formula: "100 × (1 − quoteVault.post / quoteVault.pre), from the transaction’s token balances", shows: "The big number on every alert, the depth of every kink" },
  { name: "USD removed", formula: "chain SOL or USDC removed × the event’s own quote_token_price_in_usd", shows: "The dollar figure beside the chain amount; R1 and R3" },
  { name: "Dispute ratio", formula: "CoinGecko volume_in_usd / (2 × chain USD removed)", shows: "The disputed tag (D0)" },
  { name: "Severity, rules, case state", formula: "decide(previous state, observations, policy v1): pure, replayable", shows: "Severity badges, rules fired, open cases" },
  { name: "Measured latency", formula: "alert commit time − CoinGecko block_timestamp, per alert", shows: "Median and 90th percentile on the home page and limits" },
  { name: "Heartbeat", formula: "every :07 :22 :37 :52 slot since the first run, against the run files present", shows: "OK, degraded, failed, late and missed ticks" },
];

const RECORDS: Array<{ path: string; shows: string }> = [
  { path: "runs/YYYY-MM-DD/HHMM.json", shows: "The heartbeat, the run table, calls used, latency, each run’s hash and the hash before it" },
  { path: "alerts/{signature}.json", shows: "Each alert page and feed item; written once, never edited" },
  { path: "evidence/{signature}/*.json", shows: "Every receipt’s stored body, with its sha256; what Verify re-hashes in your browser" },
  { path: "index/runs.json, index/alerts.json", shows: "Listings (GitHub raw has no directory listing)" },
  { path: "state/*.json, chain/head.json", shows: "Cases, pending checks, the watch list, the chain head; /check and its API read these" },
  { path: "feed.json, feed.xml", shows: "The public feeds, served at /feed.json and /feed.xml" },
];

/* ======================================================================
 * Data: the last run's calls, and the newest alert's evidence rows grouped by where they came from.
 * ==================================================================== */

interface Loaded {
  last: RunIndexEntry | null;
  run: RunFile | null;
  alert: AlertFile | null;
}

async function load(): Promise<Loaded | null> {
  try {
    const [runs, alerts] = await Promise.all([listRuns(), listAlerts()]);
    const last = runs.items[runs.items.length - 1] ?? null;
    const [run, alert] = await Promise.all([last ? getRun(last.slot) : Promise.resolve(null), alerts.items[0] ? getAlert(alerts.items[0].id) : Promise.resolve(null)]);
    return { last, run, alert };
  } catch {
    return null;
  }
}

const esc = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");

function callsReceipt(d: Loaded | null, origin: "coingecko" | "rpc", key: string): Receipt | null {
  if (!d?.run || !d.last) return null;
  const table: Record<string, { count: number }> = origin === "coingecko" ? d.run.calls.coingecko.byEndpoint : d.run.calls.rpc.byMethod;
  const stat = table[key];
  if (!stat) return null;
  return fromRecord({
    ref: d.last.ref,
    pointer: origin === "coingecko" ? `/calls/coingecko/byEndpoint/${esc(key)}/count` : `/calls/rpc/byMethod/${esc(key)}/count`,
    label: `Calls to ${key} in the run of ${d.last.slot}`,
    value: stat.count,
    unit: "count",
    recordHash: d.run.hash,
  });
}

function groupKey(row: EvidenceRow, poolAddr: string): string {
  if (row.kind === "computed" || row.source === "tripwire" || !row.request) return "Tripwire computation";
  if (row.request.source === "solana-rpc") return `Solana RPC · ${row.request.method}`;
  return `CoinGecko API · ${(row.request.path ?? "").split(poolAddr).join("{pool}")}`;
}

// Navigations into this page wait for the server. Its cached render has a 5 min stale time, which Next keeps
// out of the shared App Shell (only 5 min or more qualifies), so instant-navigation validation would flag it
// in dev. Blocking is the intended behaviour: the page is a summary of fresh data.
export const instant = false;

export default async function SourcesPage() {
  "use cache";
  cacheLife({ stale: 300, revalidate: 900, expire: 86_400 });
  const d = await load();
  const v = d?.alert ? alertView(d.alert) : null;

  const groups = new Map<string, EvidenceRow[]>();
  if (d?.alert) {
    for (const row of d.alert.evidence.rows) {
      const k = groupKey(row, d.alert.pool.address);
      const list = groups.get(k) ?? [];
      list.push(row);
      groups.set(k, list);
    }
  }
  const orderedGroups = [...groups.entries()].sort(([a], [b]) => rank(a) - rank(b));

  return (
    <main className="mx-auto w-full max-w-frame px-4 pb-16 sm:px-6">
      <section aria-labelledby="sources-title" className="pt-8 pb-10 sm:pt-12 lg:pt-14">
        <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">Sources</p>
        <h1 id="sources-title" className="face mt-3 max-w-[22ch] text-h1 font-bold">
          Where every number comes from
        </h1>
        <p className="mt-4 max-w-measure text-lead">
          This page is for people who want to audit every number. New here? Start with{" "}
          <Link href="/how-it-works" className="link">
            how it works
          </Link>
          ; every number on the site also opens its own <GlossaryTerm id="receipt">receipt</GlossaryTerm> when you tap it.
        </p>
        <p className="mt-4 max-w-measure text-body">
          Each element on this site is wired to one of three things: a CoinGecko API endpoint, a Solana RPC method, or a Tripwire computation over those two. Here is the wiring, then one real alert taken apart row by row.
        </p>
        <p className="mt-4 max-w-measure text-small text-muted">
          Only the agent calls CoinGecko and Solana, from GitHub Actions. This site reads the agent&rsquo;s committed files and holds no key.{" "}
          <a className="link font-semibold text-ink" href={ATTRIBUTION_URL} target="_blank" rel="noopener noreferrer">
            {ATTRIBUTION}
          </a>
          .
        </p>
      </section>

      <SourceBlock id="cg" title="CoinGecko API" lead="The trigger and the context. The key is a request header; it is never stored, so no stored request contains it." sources={COINGECKO} d={d} origin="coingecko" />
      <SourceBlock id="rpc" title="Solana RPC" lead="The check. Public mainnet RPC; every alert decision is made on these amounts." sources={RPC} d={d} origin="rpc" />

      <section aria-labelledby="calc-title" className="mt-12 border-t border-line pt-8">
        <h2 id="calc-title" className="face text-h2 font-bold">
          Tripwire computation
        </h2>
        <p className="mt-2 max-w-measure text-small text-muted">Labelled &ldquo;Tripwire computation&rdquo; wherever it appears, with its formula and inputs in the receipt. Never presented as a CoinGecko field.</p>
        <ul className="mt-6 grid gap-px overflow-hidden rounded-md border border-line bg-line md:grid-cols-2">
          {COMPUTED.map((c) => (
            <li key={c.name} className="bg-surface p-4 sm:p-5">
              <p className="face font-semibold">{c.name}</p>
              <p className="ledger mt-1 text-small [overflow-wrap:anywhere]">{c.formula}</p>
              <p className="mt-2 text-small text-muted">{c.shows}</p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="records-title" className="mt-12 border-t border-line pt-8">
        <h2 id="records-title" className="face text-h2 font-bold">
          Tripwire&rsquo;s own records
        </h2>
        <p className="mt-2 max-w-measure text-small text-muted">
          The agent commits these to the <span className="ledger">data</span> branch of the public repository. The site reads them from GitHub; Verify fetches them into your browser and hashes them with WebCrypto.
          To compare a run&rsquo;s Solana memo, Verify asks a free public Solana server from your browser, in this order:{" "}
          {PUBLIC_SOLANA_RPCS.map((u, i) => (
            <span key={u}>
              {i ? ", then " : ""}
              <span className="ledger">{new URL(u).host}</span>
            </span>
          ))}
          . No key is sent, and the result names the server that answered.
        </p>
        <dl className="mt-6 grid gap-px overflow-hidden rounded-md border border-line bg-line">
          {RECORDS.map((r) => (
            <div key={r.path} className="grid gap-1 bg-surface p-4 sm:grid-cols-[minmax(0,20rem)_1fr] sm:gap-6">
              <dt className="ledger text-small [overflow-wrap:anywhere]">{r.path}</dt>
              <dd className="text-small text-muted">{r.shows}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="xray-title" className="mt-12 border-t border-line pt-8">
        <h2 id="xray-title" className="face text-h2 font-bold">
          One alert, taken apart
        </h2>
        {d?.alert && v ? (
          <>
            <p className="mt-2 max-w-measure">
              The newest alert, <UntrustedText value={v.poolName} /> on {DEX_LABEL[d.alert.pool.dex]} (transaction <Sig value={d.alert.id} label="Removal transaction" />), built from <Num r={rowsCount(d.alert)} /> evidence rows. Each value below opens its receipt: the request without a key, the JSON pointer, when it was fetched, the body&rsquo;s sha256 and the stored body.
            </p>
            <p className="mt-3 text-small">
              <Link href={`/alert/${d.alert.id}`} className="face link inline-flex items-center gap-1 font-semibold">
                Open this alert <ArrowRight size={12} />
              </Link>
            </p>
            <div className="mt-6 flex flex-col gap-6">
              {orderedGroups.map(([k, rows]) => (
                <RowGroup key={k} title={k} rows={rows} alert={d.alert!} />
              ))}
            </div>
          </>
        ) : (
          <div className="mt-6 rounded-md border border-dashed border-line-strong p-6">
            <h3 className="face font-semibold">{d ? "No alert recorded yet" : "The run log could not be read"}</h3>
            <p className="mt-1 text-small text-muted">
              {d ? "When the agent posts its first alert, it is taken apart here, row by row." : "The data branch did not answer. Nothing is shown rather than something stale; this page retries within five minutes."}
            </p>
          </div>
        )}
      </section>

      <section aria-labelledby="unused-title" className="mt-12 border-t border-line pt-8">
        <h2 id="unused-title" className="face text-title font-semibold">
          Not used
        </h2>
        <p className="mt-2 max-w-measure text-small text-muted">
          No Jupiter quotes and no sale simulation: Tripwire watches liquidity leaving pools, not what a seller would get. CoinGecko&rsquo;s token info, top holders and simple price endpoints are in the agent&rsquo;s client but are not called in v1.
        </p>
      </section>
    </main>
  );
}

function rank(k: string): number {
  if (k.startsWith("CoinGecko API · /onchain/networks/solana/pools/{pool}/liquidity_events")) return 0;
  if (k === "Solana RPC · getTransaction") return 1;
  if (k.startsWith("CoinGecko")) return 2;
  if (k.startsWith("Solana RPC")) return 3;
  return 4;
}

function rowsCount(a: AlertFile): Receipt {
  return computed({
    id: "xray-rows",
    label: "Evidence rows in this alert's pack",
    value: a.evidence.rows.length,
    unit: "count",
    formula: `length of /evidence/rows in alerts/${a.id.slice(0, 8)}….json`,
    inputs: [],
  });
}

function SourceBlock({ id, title, lead, sources, d, origin }: { id: string; title: string; lead: string; sources: Source[]; d: Loaded | null; origin: "coingecko" | "rpc" }) {
  return (
    <section aria-labelledby={`${id}-title`} className="mt-4 border-t border-line pt-8 first-of-type:mt-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={`${id}-title`} className="face text-h2 font-bold">
          {title}
        </h2>
        {d?.last ? <p className="ledger text-caption text-muted">calls counted in the run of {utcDateTime(`${d.last.slot}:00Z`)}</p> : null}
      </div>
      <p className="mt-2 max-w-measure text-small text-muted">{lead}</p>
      <ol className="mt-6 flex flex-col">
        {sources.map((s) => {
          const calls = callsReceipt(d, origin, s.key);
          return (
            <li key={s.key} className="grid gap-x-8 gap-y-3 border-b border-line py-5 first:border-t lg:grid-cols-[minmax(0,1fr)_1.5rem_minmax(0,1.15fr)]">
              {/* left: where it shows on the site */}
              <div>
                <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">Shows as</p>
                <ul className="mt-1.5 flex flex-col gap-1">
                  {s.shows.map((x) => (
                    <li key={x} className="face font-medium">
                      {x}
                    </li>
                  ))}
                </ul>
                {s.key === "sendTransaction" ? <p className="mt-1.5 text-caption text-muted">{anchorState(d)}</p> : null}
              </div>
              {/* the wire */}
              <Wire />
              {/* right: the source */}
              <div className="min-w-0">
                <p className="ledger font-medium [overflow-wrap:anywhere]">{s.name}</p>
                <p className="ledger mt-1 text-caption text-muted [overflow-wrap:anywhere]">{s.request}</p>
                <p className="mt-2 text-small">{s.why}</p>
                <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-caption text-muted">
                  <span className="face">{s.when}</span>
                  <span>{calls ? <>last run: <Num r={calls} /> calls</> : <span className="face">not called in the last run</span>}</span>
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** The last run's anchor state, from its run record (never a fixed claim), in the site's one anchor sentence. */
function anchorState(d: Loaded | null): string {
  if (!d?.run || !d.last) return "Anchor state of the last run: could not be read.";
  const when = `the run of ${utcDateTime(`${d.last.slot}:00Z`)}`;
  if (d.run.memoSig) return `${ANCHOR_DONE} Last run: ${when}; its run page shows the memo.`;
  return `${ANCHOR_NOT_YET} Last run: ${when}, anchor ${d.run.anchor?.status ?? "pending"}; retried on later runs.`;
}

/** The connector between an element and its source: a short taut line with a post at each end. */
function Wire() {
  return (
    <div aria-hidden="true" className="hidden items-start pt-6 lg:flex">
      <span className="relative block h-px w-full bg-line-strong">
        <span className="absolute -top-1 left-0 h-2 w-px bg-ink" />
        <span className="absolute -top-1 right-0 h-2 w-px bg-ink" />
      </span>
    </div>
  );
}

function RowGroup({ title, rows, alert }: { title: string; rows: EvidenceRow[]; alert: AlertFile }) {
  const [origin, ...rest] = title.split(" · ");
  const endpoint = rest.join(" · ");
  const sample = rows.find((r) => r.request)?.request ?? null;
  return (
    <div className="rounded-md border border-line-strong bg-surface">
      <div className="border-b border-line px-4 py-3 sm:px-5">
        <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">{origin}</p>
        {endpoint ? <p className="ledger mt-0.5 font-medium [overflow-wrap:anywhere]">{endpoint}</p> : null}
        {sample ? <p className="ledger mt-1 text-caption text-muted [overflow-wrap:anywhere]">{requestLine(sample)}</p> : null}
      </div>
      <ul className="divide-y divide-line">
        {rows.map((row) => (
          <XrayRow key={row.id} row={row} alert={alert} />
        ))}
      </ul>
    </div>
  );
}

function XrayRow({ row, alert }: { row: EvidenceRow; alert: AlertFile }) {
  const r = fromEvidence(alert.evidence, row.id);
  // Text that came from CoinGecko (names, symbols) is untrusted: shown only through <UntrustedText>.
  const untrusted = row.unit === "text" && row.source === "coingecko";
  let value: ReactNode;
  if (untrusted && typeof row.value === "string") value = <Num r={r}><UntrustedText value={row.value} max={32} /></Num>;
  else value = <Num r={r} />;
  return (
    <li className="grid gap-x-4 gap-y-1 px-4 py-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)] sm:px-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,16rem)_minmax(0,18rem)]">
      <span className="text-small">
        <span className="ledger mr-2 text-caption text-muted">{row.id}</span>
        {row.label}
      </span>
      <span className="min-w-0 text-small [overflow-wrap:anywhere] sm:text-right lg:text-left">{value}</span>
      <span className="ledger hidden min-w-0 text-caption text-muted [overflow-wrap:anywhere] lg:block">{row.jsonPointer ?? row.formula ?? ""}</span>
    </li>
  );
}
