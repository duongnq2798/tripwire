/**
 * decide(prevState, observations, policy) → { findings, stateNext }   (spec section 7)
 *
 * PURE: no network, no clock, no randomness, no environment. Time comes in as `obs.now` and event times.
 * Inputs are never mutated. Same inputs → byte-identical JSON output (replay depends on it), independent of
 * the order of `obs.removals` / `obs.adds`: all removals are decided first in event-time order, then all adds.
 *
 * Rules (thresholds in policy.v1.json, ladder in severity.ts):
 *   V   gate     only VERIFIED removals reach the rules. PENDING → no finding (retried next run).
 *                UNVERIFIED → logged finding, alert=false.
 *   D0  flag     CoinGecko volume_in_usd vs 2 × chain quote-side USD differ by > ratio → disputed.
 *                Every rule below uses the chain values regardless.
 *   R1  trigger  quote removed USD ≥ minQuoteUsd AND share of pre-event quote vault ≥ minSharePct.
 *   R2  trigger  share ≥ singleTxSharePct in one tx, OR (≥ 2 removals by the same address from the same pool
 *                within windowHours AND compounded share ≥ cumulativeSharePct).
 *   R3  raise    same address, same pool, ≥ minRemovals within windowHours, chain total ≥ minTotalQuoteUsd.
 *   R4  raise    remover sold the base token within windowMin after the removal. "n/a" is never "not sold".
 *   R5  lower    adds after the episode's first removal restore ≥ refillSharePct of the quote removed in it.
 *
 * Cases: one per (pool, remover), id = caseId(pool, remover). Lifecycle open → escalated → refilled / closed.
 * Removals that fire no trigger are recorded in a closed, severity-less ("tracked") case so later R2/R3
 * windows can count them. Re-alerts within realertCooldownHours only on escalation. The same tx signature
 * never produces a second finding (cases' removal/refill lists + `seen` ledger for caseless outcomes).
 */
import { createHash } from "node:crypto";
import type {
  AddEvent,
  Case,
  CaseRefill,
  CaseRemoval,
  CaseState,
  DecideFn,
  DecideResult,
  DecideState,
  EvidencePack,
  EvidenceRow,
  EvidenceUnit,
  Finding,
  NotEvaluated,
  Observations,
  Policy,
  PolicyExclusion,
  RemovalObservation,
  RuleHit,
  RuleId,
  SeenTx,
  Severity,
} from "../types";
import { lower, maxSeverity, raise, rank } from "./severity";

const HOUR_MS = 3_600_000;
const MIN_MS = 60_000;

/** How long caseless tx signatures (UNVERIFIED, excluded) are remembered for idempotency. */
export const SEEN_RETENTION_HOURS = 168;

/** sha256(`${pool}:${remover}`) hex, first 16 chars. */
export function caseId(pool: string, remover: string): string {
  return createHash("sha256").update(`${pool}:${remover}`).digest("hex").slice(0, 16);
}

/* ---------------------------------------------------------------- helpers */

function ms(iso: string): number {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) throw new Error(`decide: invalid time "${iso}"`);
  return t;
}

function isoOf(t: number): string {
  return new Date(t).toISOString();
}

function clone<T>(x: T): T {
  return x === undefined ? x : (JSON.parse(JSON.stringify(x)) as T);
}

function sortedRecord<T>(r: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const k of Object.keys(r).sort()) out[k] = r[k];
  return out;
}

function uniq(xs: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const x of xs) if (x && !out.includes(x)) out.push(x);
  return out;
}

const ACTIVE: ReadonlySet<CaseState> = new Set<CaseState>(["open", "escalated", "refilled"]);

function lastActivityMs(c: Case): number {
  let t = Number.NEGATIVE_INFINITY;
  for (const r of c.removals) t = Math.max(t, ms(r.at));
  for (const r of c.refills) t = Math.max(t, ms(r.at));
  return Number.isFinite(t) ? t : ms(c.openedAt);
}

/** Moves a case to `to` and records it. `isNew`: the case was just created (history shows from = null). */
function transition(c: Case, to: CaseState, at: string, reason: string, findingId: string, isNew = false): { from: CaseState | null; to: CaseState } {
  const from = isNew ? null : c.state;
  c.history.push({ at, from, to, reason, findingId });
  c.state = to;
  return { from, to };
}

/**
 * Collects one finding's hits, computed evidence rows and n/a notes. Reads row ids from the removal's
 * EvidencePack by semantic key; creates "Tripwire computation" rows (ids d1, d2, ...) for values the pack lacks.
 */
class Draft {
  readonly hits: RuleHit[] = [];
  readonly computed: EvidenceRow[] = [];
  readonly notEvaluated: NotEvaluated[] = [];
  private readonly packIds: Set<string>;

  constructor(private readonly pack: EvidencePack | null) {
    this.packIds = new Set((pack?.rows ?? []).map((r) => r.id));
  }

  id(key: string): string | null {
    const r = this.pack?.rows.find((x) => x.key === key) ?? this.computed.find((x) => x.key === key);
    return r ? r.id : null;
  }

  ids(...keys: string[]): string[] {
    return uniq(keys.map((k) => this.id(k)));
  }

  private nextId(): string {
    let n = this.computed.length + 1;
    while (this.packIds.has(`d${n}`) || this.computed.some((r) => r.id === `d${n}`)) n++;
    return `d${n}`;
  }

  /** A new computed row (always added). */
  compute(key: string, label: string, value: number | string | boolean | null, unit: EvidenceUnit, derivedFrom: Array<string | null | undefined>, formula: string): string {
    const id = this.nextId();
    this.computed.push({
      id,
      key,
      label,
      value,
      unit,
      kind: "computed",
      source: "tripwire",
      request: null,
      jsonPointer: null,
      fetchedAt: null,
      bodySha256: null,
      bodyRef: null,
      derivedFrom: uniq(derivedFrom),
      formula,
    });
    return id;
  }

  /** The pack's row for `key` if present, else a computed row. */
  ensure(key: string, label: string, value: number | string | boolean | null, unit: EvidenceUnit, derivedFrom: Array<string | null | undefined>, formula: string): string {
    return this.id(key) ?? this.compute(key, label, value, unit, derivedFrom, formula);
  }

  /** Re-cite an observed row (e.g. an add event amount) under a fresh id in this finding. */
  observed(row: EvidenceRow): string {
    const id = this.nextId();
    this.computed.push({ ...clone(row), id });
    return id;
  }

  hit(rule: RuleId, effect: RuleHit["effect"], inputs: RuleHit["inputs"], evidenceIds: Array<string | null | undefined>): void {
    this.hits.push({ rule, effect, inputs, evidenceIds: uniq(evidenceIds) });
  }

  na(rule: RuleId, reason: string): void {
    this.notEvaluated.push({ rule, reason });
  }

  evidenceIds(): string[] {
    return uniq(this.hits.flatMap((h) => h.evidenceIds));
  }
}

function matchExclusion(exclusions: PolicyExclusion[], ro: RemovalObservation): PolicyExclusion | null {
  for (const ex of exclusions) {
    const keys = Object.keys(ex.match) as Array<keyof PolicyExclusion["match"]>;
    if (keys.length === 0) continue; // an empty match never applies
    const ok = keys.every((k) => {
      if (k === "dex") return ro.verification.dex === ex.match.dex;
      if (k === "poolOrigin") return ro.context?.poolOrigin === ex.match.poolOrigin;
      if (k === "removerIsPoolCreator") return ro.context?.removerIsPoolCreator === ex.match.removerIsPoolCreator;
      return false;
    });
    if (ok) return ex;
  }
  return null;
}

function quoteUnit(symbol: string | null): EvidenceUnit {
  return symbol === "SOL" || symbol === "USDC" ? symbol : "token";
}

/* ---------------------------------------------------------------- decide */

type TimelineItem =
  | { kind: 0; t: number; sig: string; id: string; removal: RemovalObservation }
  | { kind: 1; t: number; sig: string; id: string; add: AddEvent };

export const decide: DecideFn = (prev: DecideState, obs: Observations, policy: Policy): DecideResult => {
  const now = obs.now;
  const nowMs = ms(now);
  const cases: Record<string, Case> = clone(prev.cases ?? {});
  const seen: Record<string, SeenTx> = clone(prev.seen ?? {});
  const findings: Finding[] = [];

  const known = new Set<string>();
  for (const c of Object.values(cases)) for (const r of c.removals) known.add(r.txSig);

  // 1. Close cases with no activity for closeAfterHours (before this run's events, so a new removal reopens).
  for (const id of Object.keys(cases).sort()) {
    const c = cases[id];
    if (ACTIVE.has(c.state) && nowMs - lastActivityMs(c) >= policy.cases.closeAfterHours * HOUR_MS) {
      transition(c, "closed", now, "no removal or add for policy.cases.closeAfterHours", `${c.id}:close:${obs.slot}`);
      c.updatedAt = now;
    }
  }

  // 2. Removals first (by event time), then adds (by event time), ties by signature and event id. Adds go last
  //    so an add is judged against the cases this run's removals left behind; otherwise an add older than a
  //    removal that opens a case would be ignored now and counted on a re-run (not idempotent).
  const items: TimelineItem[] = [
    ...obs.removals.map((r): TimelineItem => ({ kind: 0, t: ms(r.event.blockTimestamp), sig: r.event.txSig, id: r.event.id, removal: r })),
    ...obs.adds.map((a): TimelineItem => ({ kind: 1, t: ms(a.blockTimestamp), sig: a.txSig, id: a.id, add: a })),
  ];
  items.sort((a, b) => a.kind - b.kind || a.t - b.t || (a.sig < b.sig ? -1 : a.sig > b.sig ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  for (const it of items) {
    const f = it.kind === 0 ? onRemoval(it.removal) : onAdd(it.add);
    if (f) findings.push(...f);
  }

  // 3. Forget caseless signatures after the retention window.
  for (const sig of Object.keys(seen)) {
    if (nowMs - ms(seen[sig].at) > SEEN_RETENTION_HOURS * HOUR_MS) delete seen[sig];
  }

  return { findings, stateNext: { cases: sortedRecord(cases), seen: sortedRecord(seen) } };

  /* ------------------------------------------------------------ removal */

  function onRemoval(ro: RemovalObservation): Finding[] | null {
    const ev = ro.event;
    const v = ro.verification;
    const sig = ev.txSig;
    const pool = ev.pool;
    const remover = ev.from;
    const cid = caseId(pool, remover);

    if (v.status === "PENDING") return null; // retried next run; no finding from partial data
    if (known.has(sig) || seen[sig]) return null; // idempotent: a signature decides once

    const base = {
      id: sig,
      slot: obs.slot,
      pool,
      remover,
      caseId: cid,
      txSig: sig,
      backfilled: ro.backfilled,
      policyVersion: policy.version,
    };

    if (v.status !== "VERIFIED") {
      const d = new Draft(ro.evidence);
      d.hit("V", "gate", {
        passed: false,
        status: v.status,
        failedChecks: v.checks.filter((c) => c.pass === false).map((c) => c.id).join(",") || null,
        reasons: v.reasons.join("; ") || null,
      }, []);
      seen[sig] = { at: now, outcome: "unverified", pool, findingId: sig };
      return [{
        ...base,
        type: "unverified",
        rulesFired: [],
        hits: d.hits,
        severity: null,
        disputed: false,
        alert: false,
        suppressedReason: "UNVERIFIED",
        caseTransition: null,
        evidenceIds: [],
      }];
    }

    const d = new Draft(ro.evidence);
    const at = ev.blockTimestamp;
    const t = ms(at);
    const share = v.sharePct;
    const quoteRemoved = v.quoteRemoved;
    const qUsd = v.quoteRemovedUsd ?? (quoteRemoved != null && v.quotePriceUsd != null ? quoteRemoved * v.quotePriceUsd : null);
    const unit = quoteUnit(v.quoteSymbol);

    // V: gate passed.
    d.hit("V", "gate", {
      passed: true,
      status: v.status,
      checksPassed: v.checks.filter((c) => c.pass === true).length,
      checksTotal: v.checks.length,
      signer: v.signer,
      program: v.program,
      blockTimeDeltaSec: v.blockTimeDeltaSec,
    }, d.ids("tx.signer", "event.txFrom", "tx.program", "tx.blockTime", "event.blockTimestamp", "quoteVault.pre", "quoteVault.post", "baseVault.pre", "baseVault.post"));

    // Exclusions (none in v1): logged, never alerted, not part of any case.
    const ex = matchExclusion(policy.exclusions, ro);
    if (ex) {
      seen[sig] = { at: now, outcome: "excluded", pool, findingId: sig };
      return [{
        ...base,
        type: "removal",
        rulesFired: ["V"],
        hits: d.hits,
        severity: null,
        disputed: false,
        alert: false,
        suppressedReason: `exclusion:${ex.id}`,
        caseTransition: null,
        evidenceIds: d.evidenceIds(),
        ...(d.computed.length ? { computedEvidence: d.computed } : {}),
      }];
    }

    // Rows for the chain-derived quantities the rules use (pack rows when present, else Tripwire computations).
    const idQuoteRemoved = quoteRemoved == null ? null
      : d.ensure("quoteRemoved", "Quote side removed (chain vault delta)", quoteRemoved, unit, d.ids("quoteVault.pre", "quoteVault.post"), "quoteVault.pre - quoteVault.post");
    const idQUsd = qUsd == null ? null
      : d.ensure("quoteRemovedUsd", "Quote side removed, USD (chain amount × event quote price)", qUsd, "USD", [idQuoteRemoved, d.id("event.quotePriceUsd")], "quoteRemoved * event.quotePriceUsd");
    const idShare = share == null ? null
      : d.ensure("sharePct", "Share of pre-event quote vault removed", share, "pct", d.ids("quoteVault.pre", "quoteVault.post"), "100 * (1 - quoteVault.post / quoteVault.pre)");

    // D0 DISPUTED (flag; decisions stay on chain values).
    let disputed = false;
    // v.cgVolumeUsd is summed over the tx's events when it has several (same group as the vault delta); it
    // equals ev.volumeUsd for a single event. No fallback to one event's volume for a group.
    const cgUsd = v.cgVolumeUsd;
    const idCgUsd = d.id("event.volumeUsdTx") ?? d.id("event.volumeUsd");
    const cgUsdKey = d.id("event.volumeUsdTx") ? "event.volumeUsdTx" : "event.volumeUsd";
    if (cgUsd == null || qUsd == null || qUsd <= 0) {
      d.na("D0", cgUsd == null ? "CoinGecko volume_in_usd missing" : "chain quote-side USD unknown or zero");
    } else {
      const ratio = cgUsd / (2 * qUsd);
      const R = policy.rules.D0.ratio;
      if (ratio > R || ratio < 1 / R) {
        disputed = true;
        const idRatio = d.ensure("disputeRatio", "CoinGecko volume_in_usd ÷ (2 × chain quote-side USD)", ratio, "ratio", [idCgUsd, idQUsd], `${cgUsdKey} / (2 * quoteRemovedUsd)`);
        d.hit("D0", "flag", {
          cgVolumeUsd: cgUsd,
          chainQuoteRemoved: quoteRemoved,
          quotePriceUsd: v.quotePriceUsd,
          chainQuoteRemovedUsd: qUsd,
          chainTwoSidedUsd: 2 * qUsd,
          disputeRatio: ratio,
          ratioThreshold: R,
          decidedOn: "chain",
        }, [d.id("event.volumeUsd"), idQUsd, idRatio]);
      }
    }

    // Prior removals by this address from this pool (state + earlier in this run).
    const c0 = cases[cid];
    const prior = (c0?.removals ?? []).filter((r) => ms(r.at) <= t);
    const inWindow = (hours: number) => prior.filter((r) => t - ms(r.at) <= hours * HOUR_MS);

    // R1 PULL
    const triggers: Severity[] = [];
    const P1 = policy.rules.R1;
    if (qUsd == null) d.na("R1", "quote-side USD unknown (no quote price)");
    else if (share == null) d.na("R1", "pre-event quote vault share unknown");
    else if (qUsd >= P1.minQuoteUsd && share >= P1.minSharePct) {
      triggers.push(P1.severity);
      d.hit("R1", "trigger", { quoteRemovedUsd: qUsd, minQuoteUsd: P1.minQuoteUsd, sharePct: share, minSharePct: P1.minSharePct, severity: P1.severity }, [idQUsd, idShare]);
    }

    // R2 DRAIN
    const P2 = policy.rules.R2;
    if (share == null) d.na("R2", "pre-event quote vault share unknown");
    else {
      const w2 = inWindow(P2.windowHours);
      const shares = [...w2.map((r) => r.sharePct), share].filter((s): s is number => s != null);
      const count = w2.length + 1;
      const cum = 100 * (1 - shares.reduce((p, s) => p * (1 - Math.min(100, Math.max(0, s)) / 100), 1));
      const single = share >= P2.singleTxSharePct;
      const cumulative = count >= 2 && cum >= P2.cumulativeSharePct;
      if (single || cumulative) {
        triggers.push(P2.severity);
        const ev2: Array<string | null> = [idShare];
        if (count >= 2) {
          ev2.push(d.compute("case.cumulativeSharePct", "Compounded share removed by this address within the R2 window", cum, "pct",
            [idShare, ...w2.map((r) => r.evidenceRefs?.sharePct)], "100 * (1 - Π(1 - sharePct_i / 100)) over the window's removals"));
        }
        d.hit("R2", "trigger", {
          branch: single ? "single-tx" : "cumulative",
          sharePct: share,
          singleTxSharePct: P2.singleTxSharePct,
          cumulativeSharePct: count >= 2 ? cum : null,
          cumulativeSharePctMin: P2.cumulativeSharePct,
          removalsInWindow: count,
          windowHours: P2.windowHours,
          severity: P2.severity,
        }, ev2);
      }
    }

    const baseSeverity = triggers.reduce<Severity | null>((s, x) => maxSeverity(s, x), null);
    let raises = 0;

    // R3 REPEAT REMOVER
    const P3 = policy.rules.R3;
    {
      const w3 = inWindow(P3.windowHours);
      const count = w3.length + 1;
      if (count >= P3.minRemovals) {
        const usd = [...w3.map((r) => r.quoteRemovedUsd), qUsd];
        const usdKnown = usd.filter((x): x is number => x != null);
        const total = usdKnown.reduce((a, b) => a + b, 0);
        const missing = usd.length - usdKnown.length;
        if (total >= P3.minTotalQuoteUsd) {
          const applied = baseSeverity ? P3.raiseLevels : 0;
          raises += applied;
          const idCount = d.compute("case.removalCount24h", "Removals by this address from this pool within the R3 window", count, "count",
            [d.id("event.txFrom"), ...w3.map((r) => r.evidenceRefs?.quoteRemoved)], "count of removals with at in [t - windowHours, t]");
          const idTotal = d.compute("case.totalQuoteRemovedUsd24h", "Quote side removed (USD) by this address within the R3 window", total, "USD",
            [idQUsd, ...w3.map((r) => r.evidenceRefs?.quoteRemovedUsd)], "Σ quoteRemovedUsd_i over the window's removals");
          d.hit("R3", "raise", {
            removalsInWindow: count,
            minRemovals: P3.minRemovals,
            totalQuoteRemovedUsd: total,
            minTotalQuoteUsd: P3.minTotalQuoteUsd,
            windowHours: P3.windowHours,
            usdUnknownRemovals: missing,
            priorTxSigs: w3.map((r) => r.txSig).join(","),
            raiseLevels: P3.raiseLevels,
            appliedLevels: applied,
          }, [idCount, idTotal]);
        } else if (missing > 0) {
          d.na("R3", "quote-side USD unknown for some removals in the window; total below threshold without them");
        }
      }
    }

    // R4 REMOVE + SELL ("n/a" is never "not sold")
    const P4 = policy.rules.R4;
    const act = ro.removerActivity;
    if (!act) d.na("R4", "remover activity not checked");
    else if (act.status === "n/a") d.na("R4", act.reason ?? "no source covers the window");
    else if (act.status === "sold") {
      const sells = act.sells
        .filter((s) => ms(s.at) >= t && ms(s.at) - t <= P4.windowMin * MIN_MS)
        .sort((a, b) => ms(a.at) - ms(b.at) || (a.txSig < b.txSig ? -1 : 1));
      if (sells.length > 0) {
        const applied = baseSeverity ? P4.raiseLevels : 0;
        raises += applied;
        d.hit("R4", "raise", {
          status: "sold",
          source: act.source,
          sellsInWindow: sells.length,
          firstSellTx: sells[0].txSig,
          firstSellAt: sells[0].at,
          minutesAfterRemoval: (ms(sells[0].at) - t) / MIN_MS,
          baseSold: sells.reduce((a, s) => a + s.baseSold, 0),
          windowMin: P4.windowMin,
          raiseLevels: P4.raiseLevels,
          appliedLevels: applied,
        }, d.ids("remover.soldBaseAmount"));
      }
    }

    const severity = baseSeverity ? raise(baseSeverity, raises) : null;

    // Case bookkeeping.
    const rec: CaseRemoval = {
      txSig: sig,
      at,
      quoteRemoved: quoteRemoved ?? 0,
      quoteRemovedUsd: qUsd,
      sharePct: share,
      quoteVaultPre: v.quoteVault?.pre ?? 0,
      evidenceRefs: refs(ro.evidence?.id ?? sig, { quoteRemoved: idQuoteRemoved, quoteRemovedUsd: idQUsd, sharePct: idShare, "quoteVault.pre": d.id("quoteVault.pre") }),
    };
    known.add(sig);

    let c = c0;
    let caseTransition: Finding["caseTransition"] = null;
    let alert = false;
    let suppressedReason: string | null = null;

    if (severity === null) {
      suppressedReason = "below thresholds";
      if (!c) {
        c = newCase(cid, pool, remover, at);
        cases[cid] = c;
        caseTransition = transition(c, "closed", now, "tracked: verified removal, no trigger rule fired", sig, true);
      }
      c.removals.push(rec);
      c.updatedAt = now;
      if (ACTIVE.has(c.state)) c.watchUntil = isoOf(lastActivityMs(c) + policy.scope.openCaseWatchHours * HOUR_MS);
    } else {
      const inCooldown = !!c?.cooldownUntil && nowMs < ms(c.cooldownUntil);
      if (!c || c.state === "closed") {
        const reopen = !!c;
        if (!c) {
          c = newCase(cid, pool, remover, at);
          cases[cid] = c;
        }
        const startMs = Math.min(t, ...inWindow(Math.max(P2.windowHours, P3.windowHours)).map((r) => ms(r.at)));
        c.episodeStartAt = isoOf(startMs);
        c.severity = severity;
        caseTransition = transition(c, "open", now, reopen ? `reopened: ${severity}` : `opened: ${severity}`, sig, !reopen);
        alert = !(inCooldown && rank(severity) <= rank(c.lastAlertSeverity));
        if (!alert) suppressedReason = "cooldown";
      } else if (rank(severity) > rank(c.severity)) {
        if (c.state === "refilled") c.episodeStartAt = at;
        caseTransition = transition(c, "escalated", now, `escalated: ${c.severity ?? "none"} → ${severity}`, sig);
        c.severity = severity;
        alert = true; // escalation always re-alerts, cooldown or not
      } else {
        if (c.state === "refilled") {
          c.episodeStartAt = at;
          caseTransition = transition(c, "open", now, "removal after refill", sig);
        }
        c.severity = maxSeverity(c.severity, severity);
        alert = !inCooldown;
        if (!alert) suppressedReason = "cooldown";
      }
      c.removals.push(rec);
      c.updatedAt = now;
      c.watchUntil = isoOf(lastActivityMs(c) + policy.scope.openCaseWatchHours * HOUR_MS);
      if (alert) {
        c.lastAlertAt = now;
        c.lastAlertSeverity = severity;
        c.cooldownUntil = isoOf(nowMs + policy.cases.realertCooldownHours * HOUR_MS);
      }
    }

    return [{
      ...base,
      type: "removal",
      rulesFired: d.hits.map((h) => h.rule),
      hits: d.hits,
      severity,
      disputed,
      alert,
      suppressedReason,
      caseTransition,
      evidenceIds: d.evidenceIds(),
      ...(d.computed.length ? { computedEvidence: d.computed } : {}),
      ...(d.notEvaluated.length ? { notEvaluated: d.notEvaluated } : {}),
    }];
  }

  /* ------------------------------------------------------------ add (R5) */

  function onAdd(add: AddEvent): Finding[] | null {
    const out: Finding[] = [];
    const t = ms(add.blockTimestamp);
    const P5 = policy.rules.R5;
    const quoteMint = add.raw.quote_token_address;
    const symbol = quoteMint === policy.scope.quoteMints.SOL ? "SOL" : quoteMint === policy.scope.quoteMints.USDC ? "USDC" : null;
    const unit = quoteUnit(symbol);

    const targets = Object.keys(cases).sort().map((k) => cases[k])
      .filter((c) => c.pool === add.pool && (c.state === "open" || c.state === "escalated"));

    for (const c of targets) {
      if (c.refills.some((r) => r.txSig === add.txSig)) continue; // idempotent
      if (!c.episodeStartAt || t <= ms(c.episodeStartAt)) continue; // only adds after the episode's first removal
      const start = ms(c.episodeStartAt);

      const addRow: EvidenceRow = {
        id: "add",
        key: "add.quoteAmount",
        label: "Quote side added (CoinGecko add event)",
        value: add.quoteAmount,
        unit,
        kind: "observed",
        source: "coingecko",
        request: add.provenance.request,
        jsonPointer: `${add.jsonPointer}/quote_token_amount`,
        fetchedAt: add.provenance.fetchedAt,
        bodySha256: add.provenance.bodySha256,
        bodyRef: add.bodyRef,
      };
      const refill: CaseRefill = { txSig: add.txSig, at: add.blockTimestamp, quoteAdded: add.quoteAmount, evidence: addRow };
      c.refills.push(refill);
      c.updatedAt = now;
      c.watchUntil = isoOf(lastActivityMs(c) + policy.scope.openCaseWatchHours * HOUR_MS);

      const removals = c.removals.filter((r) => ms(r.at) >= start);
      const refills = c.refills.filter((r) => ms(r.at) > start);
      const removed = removals.reduce((a, r) => a + r.quoteRemoved, 0);
      const added = refills.reduce((a, r) => a + r.quoteAdded, 0);
      if (removed <= 0) continue;
      const pct = (100 * added) / removed;
      if (pct < P5.refillSharePct) continue;

      const d = new Draft(null);
      const addIds = refills.map((r) => (r.evidence ? d.observed(r.evidence) : null));
      const idRemoved = d.compute("case.episodeQuoteRemoved", "Quote side removed in this case episode (chain)", removed, unit,
        removals.map((r) => r.evidenceRefs?.quoteRemoved), "Σ quoteRemoved_i over the episode's removals");
      const idAdded = d.compute("refill.quoteAdded", "Quote side added after the episode's first removal", added, unit, addIds, "Σ add.quoteAmount_j over adds after the episode start");
      const idPct = d.compute("refill.sharePct", "Share of the removed quote side restored by adds", pct, "pct", [idAdded, idRemoved], "100 * refill.quoteAdded / case.episodeQuoteRemoved");

      const before = c.severity;
      const after = before ? lower(before, P5.lowerLevels) : null;
      const fid = `${c.id}:refill:${add.txSig}`;
      d.hit("R5", "lower", {
        quoteRemovedEpisode: removed,
        quoteAddedEpisode: added,
        refillPct: pct,
        refillSharePct: P5.refillSharePct,
        addsCounted: refills.length,
        addTxSig: add.txSig,
        adder: add.from,
        lowerLevels: P5.lowerLevels,
        severityBefore: before,
        severityAfter: after,
      }, [idRemoved, idAdded, idPct]);
      const caseTransition = transition(c, "refilled", now, `refilled: ${before ?? "none"} → ${after ?? "none"}`, fid);
      c.severity = after;

      out.push({
        id: fid,
        type: "refill",
        slot: obs.slot,
        pool: c.pool,
        remover: c.remover,
        caseId: c.id,
        txSig: add.txSig,
        rulesFired: ["R5"],
        hits: d.hits,
        severity: after,
        disputed: false,
        backfilled: false,
        alert: true,
        suppressedReason: null,
        caseTransition,
        evidenceIds: d.evidenceIds(),
        policyVersion: policy.version,
        computedEvidence: d.computed,
      });
    }
    return out.length ? out : null;
  }

  function newCase(id: string, pool: string, remover: string, at: string): Case {
    return {
      id,
      pool,
      remover,
      state: "closed",
      severity: null,
      openedAt: now,
      updatedAt: now,
      lastAlertAt: null,
      lastAlertSeverity: null,
      cooldownUntil: null,
      watchUntil: at,
      removals: [],
      refills: [],
      history: [],
      episodeStartAt: null,
    };
  }
};

function refs(packId: string, ids: Record<string, string | null>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of Object.keys(ids)) {
    const id = ids[k];
    if (id) out[k] = `${packId}#${id}`;
  }
  return out;
}
