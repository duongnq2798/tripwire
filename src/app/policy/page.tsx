import type { Metadata } from "next";
import { cacheLife } from "next/cache";
import type { ReactNode } from "react";
import type { RuleId, Severity } from "../../../agent/types";
import { Address, Hash } from "@/components/address";
import { ArrowRight } from "@/components/icons";
import { PolicyNum } from "@/components/policy-num";
import { GlossaryTerm } from "@/components/glossary-term";
import { Num } from "@/components/receipt";
import { SeverityBadge, SeverityGlyph } from "@/components/severity-badge";
import { listAlerts } from "@/lib/data";
import { RULE_TITLE } from "@/lib/rules";
import { policy, POLICY_BLOB_URL, POLICY_HISTORY_URL, POLICY_RAW_URL, POLICY_SHA256, pv } from "@/lib/policy-receipt";
import { computed, type Receipt } from "@/lib/receipts";
import { utcDateTime } from "@/lib/time";
import { countOf, plural } from "@/lib/text";

export const metadata: Metadata = {
  title: `Policy ${policy.version}`,
  description: "The published, versioned rules that turn a removal confirmed on Solana into an alert, with every threshold and the reason for it.",
};

const RULES: RuleId[] = ["V", "D0", "R1", "R2", "R3", "R4", "R5"];

async function ruleCounts(): Promise<{ total: Receipt; byRule: Record<RuleId, Receipt> } | null> {
  try {
    const alerts = await listAlerts();
    const total = computed({ id: "policy-alerts-total", label: "Alerts recorded", value: alerts.items.length, unit: "count", formula: "entries in index/alerts.json", inputs: [] });
    const byRule = {} as Record<RuleId, Receipt>;
    for (const r of RULES) {
      byRule[r] = computed({
        id: `policy-fired-${r}`,
        label: `Alerts in which ${r} fired`,
        value: alerts.items.filter((a) => a.rulesFired.includes(r)).length,
        unit: "count",
        formula: `count of alerts in index/alerts.json whose rulesFired includes "${r}"`,
        inputs: [],
      });
    }
    return { total, byRule };
  } catch {
    return null;
  }
}

// Navigations into this page wait for the server. Its cached render has a 5 min stale time, which Next keeps
// out of the shared App Shell (only 5 min or more qualifies), so instant-navigation validation would flag it
// in dev. Blocking is the intended behaviour: the page is a summary of fresh data.
export const instant = false;

export default async function PolicyPage() {
  "use cache";
  cacheLife({ stale: 300, revalidate: 900, expire: 86_400 });
  const counts = await ruleCounts();
  const P = policy;

  const r1Share = pv("/rules/R1/minSharePct", "R1: minimum share of the quote vault removed", "pct");
  const r2Cum = pv("/rules/R2/cumulativeSharePct", "R2: compounded share within the window", "pct");
  const r2Single = pv("/rules/R2/singleTxSharePct", "R2: share removed in one transaction", "pct");
  const ex = compoundExample();

  return (
    <main className="mx-auto w-full max-w-frame px-4 pb-16 sm:px-6">
      {/* Header */}
      <section aria-labelledby="policy-title" className="grid gap-6 pt-8 pb-10 sm:pt-12 lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-14 lg:pt-14">
        <div className="flex flex-col gap-4">
          <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">
            Policy <span className="ledger normal-case">{P.version}</span> · published {utcDateTime(P.publishedAt)}
          </p>
          <h1 id="policy-title" className="face text-h1 font-bold">
            The rules that turn a removal into an alert
          </h1>
          <p className="max-w-measure text-lead">
            The rules look at one thing: how much of a <GlossaryTerm id="pool">pot&rsquo;s</GlossaryTerm> <GlossaryTerm id="sol-side">SOL (or USDC)</GlossaryTerm> was taken out, and by which <GlossaryTerm id="wallet">wallet</GlossaryTerm>. They are written down in advance, published, and applied the same way on every run.
          </p>
          <p className="max-w-measure text-small text-muted">
            The decision code reads no clock and no network, so any run can be replayed from its stored inputs and must give the same findings. Change a threshold and the version changes.
          </p>
          <p className="human max-w-measure italic text-muted">Severity is the rule set&rsquo;s reading of a transaction. It says nothing about anyone&rsquo;s intent.</p>
        </div>
        <aside aria-label="The policy file" className="self-start rounded-md border border-line-strong bg-surface p-5">
          <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">The file</p>
          <p className="ledger mt-2 text-small [overflow-wrap:anywhere]">agent/policy/policy.{P.version}.json</p>
          <p className="mt-1 text-small text-muted">
            sha256 <Hash value={POLICY_SHA256} label="sha256 of the policy's canonical JSON" /> <span className="text-caption">(canonical JSON)</span>
          </p>
          <ul className="face mt-4 flex flex-col gap-2 text-small font-semibold">
            <li>
              <a href={POLICY_BLOB_URL} target="_blank" rel="noopener noreferrer" className="link inline-flex items-center gap-1">
                Read it on GitHub <ArrowRight size={12} />
              </a>
            </li>
            <li>
              <a href={POLICY_HISTORY_URL} target="_blank" rel="noopener noreferrer" className="link inline-flex items-center gap-1">
                Every change to it (git history) <ArrowRight size={12} />
              </a>
            </li>
            <li>
              <a href={POLICY_RAW_URL} target="_blank" rel="noopener noreferrer" className="link inline-flex items-center gap-1 text-muted">
                Raw JSON <ArrowRight size={12} />
              </a>
            </li>
          </ul>
          {counts ? (
            <p className="mt-4 border-t border-line pt-3 text-small text-muted">
              Applied to <Num r={counts.total} /> {plural(countOf(counts.total), "alert")} so far. Every alert names the rules that fired, with their inputs.
            </p>
          ) : null}
        </aside>
      </section>

      {/* What each level means, for someone who holds the coin (before any rule or formula). */}
      <section aria-labelledby="levels-title" className="border-t border-line pt-8">
        <h2 id="levels-title" className="face text-h2 font-bold">
          What each level means if you hold the <GlossaryTerm id="coin">coin</GlossaryTerm>
        </h2>
        <p className="mt-2 max-w-measure text-small text-muted">Every alert carries one of three levels. They describe what a transfer did to the pot, never anyone&rsquo;s intent, and they are not advice.</p>
        <div className="mt-6 overflow-hidden rounded-md border border-line-strong">
          <div className="face hidden grid-cols-[10rem_minmax(0,1.1fr)_minmax(0,1fr)] gap-x-6 border-b border-line bg-surface-2 px-5 py-2.5 text-caption font-semibold uppercase tracking-[0.08em] text-muted md:grid" aria-hidden="true">
            <span>Level</span>
            <span>What it means for holders</span>
            <span>When it is set</span>
          </div>
          <dl className="divide-y divide-line bg-surface">
            <Level severity="NOTICE" means={<>A big part of the pot was taken out. Selling the coin into this pot now returns less than before.</>}>
              At least <PolicyNum v={r1Share} /> of the pot&rsquo;s SOL or USDC, worth at least <PolicyNum v={pv("/rules/R1/minQuoteUsd", "R1: minimum quote side removed, in USD", "usd")} />, in one transfer (R1).
            </Level>
            <Level severity="WARNING" means={<>A big part was taken, and then the same wallet took more, or sold the coin soon after.</>}>
              A notice raised one level: the same wallet removed again within <PolicyNum v={pv("/rules/R3/windowHours", "R3: window", "hours")} /> (R3), or sold the coin within{" "}
              <PolicyNum v={pv("/rules/R4/windowMin", "R4: window after the removal", "minutes")} /> of the removal (R4).
            </Level>
            <Level severity="CRITICAL" means={<>The pot is basically empty. Selling the coin into it returns close to nothing.</>}>
              <PolicyNum v={r2Single} /> or more taken in one transfer, or <PolicyNum v={r2Cum} /> or more by the same wallet within <PolicyNum v={pv("/rules/R2/windowHours", "R2: window for compounding", "hours")} /> (R2).
            </Level>
          </dl>
        </div>
        <p className="mt-3 max-w-measure text-small text-muted">
          Money put back lowers the level again (R5). Other pots for the same coin, if any, are judged on their own.
        </p>
      </section>

      {/* Order of reading */}
      <section aria-labelledby="order-title" className="mt-12 border-t border-line pt-8">
        <h2 id="order-title" className="face text-h2 font-bold">
          How one removal is read
        </h2>
        <p className="mt-2 max-w-measure text-small text-muted">Four steps, in this order. A removal that fails the gate never reaches the rules.</p>
        <ol className="mt-6 grid gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
          <Step n="1" kind="Gate" ids={["V"]} title={RULE_TITLE.V}>
            The CoinGecko event must match the transaction itself.
          </Step>
          <Step n="2" kind="Flag" ids={["D0"]} title="Do the sources agree?">
            If CoinGecko&rsquo;s figure and the chain differ a lot, the alert says so and uses the chain.
          </Step>
          <Step n="3" kind="Trigger" ids={["R1", "R2"]} title="Sets the severity">
            How much of the pool&rsquo;s SOL or USDC side left.
          </Step>
          <Step n="4" kind="Adjust" ids={["R3", "R4", "R5"]} title="Raises or lowers it">
            Repeats, a later sale, a refill. Never alerts on their own.
          </Step>
        </ol>
      </section>

      {/* Where the line trips: the share scale, drawn from the policy values. */}
      <section aria-labelledby="trip-title" className="mt-12 border-t border-line pt-8">
        <h2 id="trip-title" className="face text-h2 font-bold">
          Where the line trips
        </h2>
        <p className="human mt-2 max-w-measure text-muted">
          The share is exact: it comes from the pool vault&rsquo;s balance before and after, inside the removal transaction itself.
        </p>
        <ShareScale marks={[
          { v: r1Share, severity: "NOTICE", side: "top", text: "R1, with enough SOL or USDC" },
          { v: r2Cum, severity: "CRITICAL", side: "bottom", text: "R2, compounded in the window" },
          { v: r2Single, severity: "CRITICAL", side: "top", text: "R2, one transaction" },
        ]} />
      </section>

      {/* The rules */}
      <section aria-labelledby="rules-title" className="mt-12 border-t border-line pt-8">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="rules-title" className="face text-h2 font-bold">
            The rules
          </h2>
          <p className="text-small text-muted">Tap any threshold for its place in the file.</p>
        </div>
        <div className="mt-6 grid gap-4 lg:grid-cols-2">
          <Rule id="V" effect="Gate" name={RULE_TITLE.V} fired={counts?.byRule.V}>
            A removal reaches the rules only if its Solana transaction confirms the CoinGecko event: no error; the signer is the event&rsquo;s{" "}
            <code className="ledger text-small">tx_from_address</code>; the pool program is invoked (PumpSwap <Address value={P.verification.programs.pumpswap} label="PumpSwap program" />, Meteora DAMM v2{" "}
            <Address value={P.verification.programs["meteora-damm-v2"]} label="Meteora DAMM v2 program" />
            ); both pool vaults fell by the event&rsquo;s amounts within <PolicyNum v={pv("/verification/vaultDeltaTolerance", "Vault change tolerance against the event amount", "fraction-pct")} />; the block time is within{" "}
            <PolicyNum v={pv("/verification/blockTimeToleranceSec", "Block time tolerance", "seconds")} /> of the event. When the RPC cannot answer, the removal waits (pending) and is retried for up to{" "}
            <PolicyNum v={pv("/verification/maxPendingRuns", "Retries before a pending check is left pending", "runs")} />. A removal that does not match is logged as not confirmed and never alerts.
          </Rule>
          <Rule id="D0" effect="Flag" name={RULE_TITLE.D0} fired={counts?.byRule.D0}>
            Marks the alert <strong className="face">disputed</strong> when CoinGecko&rsquo;s <code className="ledger text-small">volume_in_usd</code> differs from twice the chain&rsquo;s quote-side USD by more than{" "}
            <PolicyNum v={pv("/rules/D0/ratio", "D0: disagreement ratio, either direction", "ratio")} /> in either direction. Both values are shown; every rule decides on the chain values.
          </Rule>
          <Rule id="R1" effect="Trigger" severity={P.rules.R1.severity as Severity} name={RULE_TITLE.R1} fired={counts?.byRule.R1}>
            In one transaction, at least <PolicyNum v={pv("/rules/R1/minQuoteUsd", "R1: minimum quote side removed, in USD", "usd")} /> of the pool&rsquo;s SOL or USDC side left (chain amount × the event&rsquo;s own quote price), and that was at least{" "}
            <PolicyNum v={r1Share} /> of what the quote vault held just before.
          </Rule>
          <Rule id="R2" effect="Trigger" severity={P.rules.R2.severity as Severity} name={RULE_TITLE.R2} fired={counts?.byRule.R2}>
            One transaction removes at least <PolicyNum v={r2Single} /> of the quote vault, or the same address&rsquo;s removals from the same pool within{" "}
            <PolicyNum v={pv("/rules/R2/windowHours", "R2: window for compounding", "hours")} /> compound to at least <PolicyNum v={r2Cum} />. Compounding means each share is taken from what was left: <Num r={ex.first} className="font-semibold" /> taken, then{" "}
            <Num r={ex.second} className="font-semibold" /> of what is left, is <Num r={ex.total} className="font-semibold" /> gone in total.{" "}
            <span className="text-small text-muted">Compounded share = 100 × (1 − the product of (1 − each share)); it needs two or more removals.</span>
          </Rule>
          <Rule id="R3" effect="Raise" name={RULE_TITLE.R3} fired={counts?.byRule.R3}>
            The same address removes from the same pool at least <PolicyNum v={pv("/rules/R3/minRemovals", "R3: removals by the same address", "count")} /> times within{" "}
            <PolicyNum v={pv("/rules/R3/windowHours", "R3: window", "hours")} />, totalling at least <PolicyNum v={pv("/rules/R3/minTotalQuoteUsd", "R3: minimum total quote side, in USD", "usd")} /> on chain. Raises the severity by{" "}
            <PolicyNum v={pv("/rules/R3/raiseLevels", "R3: severity raise", "levels")} />; it never alerts on its own.
          </Rule>
          <Rule id="R4" effect="Raise" name={RULE_TITLE.R4} fired={counts?.byRule.R4}>
            The remover sold the token within <PolicyNum v={pv("/rules/R4/windowMin", "R4: window after the removal", "minutes")} /> after the removal. Raises the severity by{" "}
            <PolicyNum v={pv("/rules/R4/raiseLevels", "R4: severity raise", "levels")} /> when a trigger fired. When no source covers that window the answer is &ldquo;n/a, not counted&rdquo;, never &ldquo;did not sell&rdquo;.
          </Rule>
          <Rule id="R5" effect="Lower" name={RULE_TITLE.R5} fired={counts?.byRule.R5}>
            Adds after the first removal of the case restore at least <PolicyNum v={pv("/rules/R5/refillSharePct", "R5: share of the removed quote side added back", "pct")} /> of the SOL or USDC removed. The case moves to refilled and the severity drops by{" "}
            <PolicyNum v={pv("/rules/R5/lowerLevels", "R5: severity lowered", "levels")} />, never below notice.
          </Rule>
        </div>
      </section>

      {/* Severity ladder + cases */}
      <section aria-labelledby="ladder-title" className="mt-12 grid gap-10 border-t border-line pt-8 lg:grid-cols-2">
        <div>
          <h2 id="ladder-title" className="face text-h2 font-bold">
            Severity
          </h2>
          <p className="mt-2 max-w-measure text-small text-muted">How each level is reached, rule by rule. Each level has its own mark (open, half-filled, filled), so it reads without colour.</p>
          <ol className="mt-5 flex flex-col gap-3">
            <Ladder severity="NOTICE">Set by R1.</Ladder>
            <Ladder severity="WARNING">R1 raised once by R3 or R4.</Ladder>
            <Ladder severity="CRITICAL">Set by R2, or raised to it. The top level: raises stop here.</Ladder>
          </ol>
        </div>
        <div>
          <h2 className="face text-h2 font-bold">Cases</h2>
          <p className="mt-2 max-w-measure text-small text-muted">One case per pool and remover, so a repeat is one story, not a stream of alerts.</p>
          <dl className="mt-5 grid gap-px overflow-hidden rounded-md border border-line bg-line">
            <Def term="Opens">A removal that fires R1 or R2 opens or reopens the case and alerts.</Def>
            <Def term="Escalates">A higher severity escalates it in place and always alerts.</Def>
            <Def term="Quiet period">
              The same or a lower severity alerts again only after <PolicyNum v={pv("/cases/realertCooldownHours", "Re-alert cooldown", "hours")} />.
            </Def>
            <Def term="Closes">
              After <PolicyNum v={pv("/cases/closeAfterHours", "A case with no activity closes after", "hours")} /> with no removal or add. The same transaction never produces a second finding.
            </Def>
          </dl>
        </div>
      </section>

      {/* Scope, verification, budget */}
      <section aria-labelledby="scope-title" className="mt-12 border-t border-line pt-8">
        <h2 id="scope-title" className="face text-h2 font-bold">
          What it watches, and how hard it may look
        </h2>
        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          <dl className="grid gap-px self-start overflow-hidden rounded-md border border-line bg-line">
            <Def term="Pools">
              PumpSwap and Meteora DAMM v2 pools paired with SOL (<Address value={P.scope.quoteMints.SOL} label="SOL mint" />) or USDC (<Address value={P.scope.quoteMints.USDC} label="USDC mint" />), from CoinGecko&rsquo;s megafilter with reserve at least{" "}
              <PolicyNum v={pv("/scope/universe/reserveUsdMin", "Universe: minimum reported reserve, in USD", "usd")} /> and 24-hour volume at least{" "}
              <PolicyNum v={pv("/scope/universe/volume24hUsdMin", "Universe: minimum 24-hour volume, in USD", "usd")} />, first <PolicyNum v={pv("/scope/universe/pages", "Universe: megafilter pages read", "count")} /> pages, refreshed every{" "}
              <PolicyNum v={pv("/scope/universe/refreshMinutes", "Universe refresh", "minutes")} />.
            </Def>
            <Def term="Events">
              Removals reported at more than <PolicyNum v={pv("/scope/minEventVolumeUsd", "Minimum CoinGecko event volume fetched, in USD", "usd")} />. On a pool&rsquo;s first scan it looks back{" "}
              <PolicyNum v={pv("/scope/backfillHours", "Look-back on a pool's first scan", "hours")} /> and labels what it finds backfilled.
            </Def>
            <Def term="Open cases">
              A pool with an open case stays watched for <PolicyNum v={pv("/scope/openCaseWatchHours", "Pools with an open case stay watched for", "hours")} />, even after it leaves the megafilter.
            </Def>
          </dl>
          <dl className="grid gap-px self-start overflow-hidden rounded-md border border-line bg-line">
            <Def term="CoinGecko calls">
              At most <PolicyNum v={pv("/budget/maxCoinGeckoCallsPerRun", "Maximum CoinGecko calls per run", "count")} /> per run, paced under{" "}
              <PolicyNum v={pv("/budget/coingeckoPerSecond", "CoinGecko pacing", "per-second")} />. Pools not reached roll over to the next run, and the run says so.
            </Def>
            <Def term="Solana RPC">
              Paced under <PolicyNum v={pv("/budget/rpcPerSecond", "Solana RPC pacing", "per-second")} />.
            </Def>
            <Def term="Circuit breaker">
              Above <PolicyNum v={pv("/budget/circuitBreakerErrorRate", "CoinGecko error share that ends a run as degraded", "fraction-pct")} /> CoinGecko errors, the run stops cleanly and is marked degraded.
            </Def>
            <Def term="Exclusions">
              None in {P.version}. Pool origin and whether the remover created the pool are recorded as context only.
            </Def>
          </dl>
        </div>
        <details className="group mt-6 max-w-measure rounded-md border border-line bg-surface p-4">
          <summary className="face cursor-pointer text-small font-semibold">Why no exclusions, and how thresholds may change</summary>
          <p className="mt-3 text-small text-muted">{P.rationale.exclusions}</p>
          <p className="mt-3 text-small text-muted">{P.rationale.thresholds}</p>
          <p className="face mt-3 text-caption text-muted">Quoted from the file, /rationale/exclusions and /rationale/thresholds.</p>
        </details>
      </section>
    </main>
  );
}

/* ======================================================================
 * Pieces
 * ==================================================================== */

/**
 * The worked example for compounding (two removals of half each): illustrative inputs, not observed data, and the
 * total computed with the policy's own formula, so its receipt shows the arithmetic.
 */
function compoundExample(): { first: Receipt; second: Receipt; total: Receipt } {
  const a = 50;
  const b = 50;
  const ex = (id: string, label: string, value: number) => computed({ id, label, value, unit: "pct", formula: "Illustrative value for the worked example (not observed data)", inputs: [] });
  const first = ex("policy-example-first", "Worked example: first removal's share of the pot", a);
  const second = ex("policy-example-second", "Worked example: second removal's share of what was left", b);
  const total = computed({
    id: "policy-example-total",
    label: "Worked example: compounded share of the two removals",
    value: 100 * (1 - (1 - a / 100) * (1 - b / 100)),
    unit: "pct",
    formula: `100 × (1 − (1 − first / 100) × (1 − second / 100)), policy ${policy.version} /rationale/R2`,
    inputs: [first, second],
  });
  return { first, second, total };
}

function Level({ severity, means, children }: { severity: Severity; means: ReactNode; children: ReactNode }) {
  return (
    <div className="grid gap-x-6 gap-y-2 px-4 py-4 sm:px-5 md:grid-cols-[10rem_minmax(0,1.1fr)_minmax(0,1fr)] md:items-baseline">
      <dt>
        <SeverityBadge severity={severity} />
      </dt>
      <dd className="face text-body font-medium md:contents">
        <span className="block">{means}</span>
        <span className="mt-1 block text-small font-normal text-muted md:mt-0">{children}</span>
      </dd>
    </div>
  );
}

function Step({ n, kind, ids, title, children }: { n: string; kind: string; ids: string[]; title: string; children: ReactNode }) {
  return (
    <li className="flex flex-col gap-2 bg-surface p-4 sm:p-5">
      <span className="flex items-center gap-2">
        <span className="ledger grid size-6 place-items-center rounded-pill border border-line-strong text-caption" aria-hidden="true">
          {n}
        </span>
        <span className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">{kind}</span>
        <span className="ledger ml-auto text-caption text-muted">{ids.join(" ")}</span>
      </span>
      <span className="face text-title font-semibold">{title}</span>
      <span className="text-small text-muted">{children}</span>
    </li>
  );
}

const EFFECT_TEXT: Record<string, string> = { Gate: "gate", Flag: "flag", Trigger: "sets the severity", Raise: "raises", Lower: "lowers" };

function Rule({ id, effect, name, severity, fired, children }: { id: RuleId; effect: "Gate" | "Flag" | "Trigger" | "Raise" | "Lower"; name: string; severity?: Severity; fired?: Receipt; children: ReactNode }) {
  const why = (policy.rationale as Record<string, string>)[id];
  return (
    <article aria-labelledby={`rule-${id}`} className="flex flex-col rounded-md border border-line-strong bg-surface p-5">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="ledger rounded-sm border border-ink px-1.5 text-small font-semibold">{id}</span>
        <h3 id={`rule-${id}`} className="face text-title font-semibold">
          {name}
        </h3>
        <span className="face ml-auto inline-flex items-center gap-2 text-caption font-semibold uppercase tracking-[0.08em] text-muted">
          {severity ? <SeverityBadge severity={severity} className="text-caption!" /> : null}
          {EFFECT_TEXT[effect]}
        </span>
      </header>
      <p className="mt-3">{children}</p>
      <div className="mt-auto pt-4">
        {why ? (
          <details className="border-t border-line pt-3">
            <summary className="face cursor-pointer text-small font-semibold text-muted hover:text-ink">The reason, from the file</summary>
            <p className="mt-2 text-small text-muted">{why}</p>
          </details>
        ) : null}
        {fired ? (
          <p className="mt-3 text-caption text-muted">
            Fired in <Num r={fired} /> recorded alerts (Tripwire computation).
          </p>
        ) : null}
      </div>
    </article>
  );
}

function Ladder({ severity, children }: { severity: Severity; children: ReactNode }) {
  return (
    <li className="flex items-center gap-4 rounded-md border border-line bg-surface px-4 py-3">
      <SeverityBadge severity={severity} className="w-32 shrink-0" />
      <span className="text-small text-muted">{children}</span>
    </li>
  );
}

function Def({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 bg-surface p-4 sm:grid-cols-[8.5rem_1fr] sm:gap-4">
      <dt className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted sm:pt-0.5">{term}</dt>
      <dd className="text-small">{children}</dd>
    </div>
  );
}

/**
 * The share scale: 0 → 100 % of the quote vault removed, with a peg at each trigger threshold. Peg positions are
 * the policy values; labels sit in an HTML layer above or below so close pegs (75 %, 90 %) never collide.
 */
function ShareScale({ marks }: { marks: Array<{ v: ReturnType<typeof pv>; severity: Severity; side: "top" | "bottom"; text: string }> }) {
  return (
    <figure className="mt-8 max-w-3xl">
      <div className="relative h-36 sm:h-32">
        {/* the scale: one taut line from nothing removed (left) to the whole quote vault (right) */}
        <div className="absolute inset-x-0 top-1/2 h-px bg-ink" aria-hidden="true" />
        <div className="absolute top-1/2 left-0 h-2.5 w-px -translate-y-1/2 bg-ink" aria-hidden="true" />
        <div className="absolute top-1/2 right-0 h-2.5 w-px -translate-y-1/2 bg-ink" aria-hidden="true" />
        {marks.map((m) => {
          const pct = Number(m.v.value);
          const glyphColour = m.severity === "CRITICAL" ? "bg-signal" : m.severity === "WARNING" ? "bg-warning" : "bg-notice";
          return (
            <div key={m.v.pointer} className="absolute inset-y-0" style={{ left: `${pct}%` }}>
              <span className={`absolute top-1/2 left-0 h-7 w-0.5 -translate-x-1/2 -translate-y-1/2 ${glyphColour}`} aria-hidden="true" />
              <span
                className={`absolute flex w-max max-w-[9.5rem] flex-col gap-0.5 sm:max-w-[13rem] ${m.side === "top" ? "bottom-[calc(50%+1.1rem)]" : "top-[calc(50%+1.1rem)]"} ${pct > 60 ? "right-0 items-end translate-x-3 text-right" : "left-0 -translate-x-3"}`}
              >
                <span className="inline-flex items-center gap-1.5 text-small font-semibold">
                  <SeverityGlyph severity={m.severity} />
                  <PolicyNum v={m.v} />
                </span>
                <span className="face text-caption text-muted">{m.text}</span>
              </span>
            </div>
          );
        })}
      </div>
      <figcaption className="ledger mt-1 flex justify-between gap-4 text-[0.6875rem] text-muted">
        <span>nothing removed</span>
        <span>the whole SOL or USDC side</span>
      </figcaption>
      <p className="mt-3 max-w-measure text-small text-muted">
        Share of the pool&rsquo;s SOL or USDC side removed, from the vault&rsquo;s balance before and after the transaction. R1 also needs enough value to leave; R3, R4 and R5 move the severity up or down afterwards.
      </p>
    </figure>
  );
}
