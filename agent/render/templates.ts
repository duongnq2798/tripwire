/**
 * Typed text templates. Slots take ONLY evidence rows, addressed by semantic key (`k("sharePct")`) and
 * compiled to {{eN}} ids of the pack being rendered. A sentence whose slots are missing (or null) in the pack
 * is left out, never filled with a guess. Every text ends with "Data by CoinGecko API".
 *
 * Vocabulary is fixed: "liquidity removed", "remover later sold", "added back". No intent words; a removal is
 * not proof of wrongdoing. Static text never contains digits, %, $ or addresses: the number lock
 * (render/numberlock.ts) rejects it, and render() throws on a violation so CI fails.
 */
import { ATTRIBUTION_TEXT, type EvidenceKey, type EvidencePack, type RenderedText } from "../types";
import { formatValue } from "./format";
import { checkFilled, fillSlots, NumberLockError } from "./numberlock";

/* ======================================================================
 * Template primitives
 * ==================================================================== */

export type SlotKey = EvidenceKey | (string & {});

/** A sentence: static parts interleaved with evidence keys. Built with the `s` tag. */
export interface Sentence {
  parts: readonly string[];
  keys: readonly SlotKey[];
}

/** Key marker for the `s` tag (keeps keys typed). */
export const k = (key: SlotKey): SlotKey => key;

/** s`Liquidity removed from ${k("pool.name")}.` */
export function s(parts: TemplateStringsArray, ...keys: SlotKey[]): Sentence {
  return { parts: [...parts], keys };
}

export interface Segment<C> {
  /** Alternatives: the first whose keys are all present (non-null) and whose `when` holds is used. */
  alts: Sentence[];
  when?: (ctx: C) => boolean;
  /**
   * Kept verbatim when the text is narrated: the model never sees or rewrites this line; code appends it after
   * the narration (labels, n/a statements, the disputed comparison, the disclaimer). So a narrated text always
   * carries the facts the spec requires, whatever the model wrote.
   */
  keep?: boolean;
}

export interface TemplateDef<C> {
  id: string;
  /** "inline": sentences joined with a space (headline). "paragraph": one sentence per line. */
  layout: "inline" | "paragraph";
  segments: Array<Segment<C> | ((pack: EvidencePack, ctx: C) => Segment<C>[])>;
}

const seg = <C>(when: ((ctx: C) => boolean) | undefined, ...alts: Sentence[]): Segment<C> => ({ alts, when });
/** A segment kept verbatim (appended by code) when the text is narrated. */
const kept = <C>(when: ((ctx: C) => boolean) | undefined, ...alts: Sentence[]): Segment<C> => ({ alts, when, keep: true });

/* ======================================================================
 * Rendering
 * ==================================================================== */

/** formatValue for every row of the pack: the only strings slots can be filled with. */
export function slotValues(pack: EvidencePack): Record<string, string> {
  return Object.fromEntries(pack.rows.map((r) => [r.id, formatValue(r)]));
}

function keyToId(pack: EvidencePack): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of pack.rows) if (!m.has(r.key) && r.value !== null && r.value !== undefined) m.set(r.key, r.id);
  return m;
}

function compile(sentence: Sentence, ids: Map<string, string>): string | null {
  let out = sentence.parts[0];
  for (let i = 0; i < sentence.keys.length; i++) {
    const id = ids.get(sentence.keys[i]);
    if (!id) return null;
    out += `{{${id}}}` + sentence.parts[i + 1];
  }
  return out;
}

/** Appends the attribution so every text ends with it. */
export function withAttribution(source: string, layout: "inline" | "paragraph"): string {
  return source + (layout === "inline" ? " · " : "\n\n") + ATTRIBUTION_TEXT;
}

/** The template's lines in order (slot source, no attribution), each flagged when kept verbatim on narration. */
export function compileLines<C>(def: TemplateDef<C>, pack: EvidencePack, ctx: C): Array<{ source: string; keep: boolean }> {
  const ids = keyToId(pack);
  const lines: Array<{ source: string; keep: boolean }> = [];
  for (const item of def.segments) {
    const segs = typeof item === "function" ? item(pack, ctx) : [item];
    for (const sg of segs) {
      if (sg.when && !sg.when(ctx)) continue;
      for (const alt of sg.alts) {
        const c = compile(alt, ids);
        if (c !== null) {
          lines.push({ source: c, keep: !!sg.keep });
          break;
        }
      }
    }
  }
  return lines;
}

/**
 * What a narrator may rewrite (`draft`) and what code appends verbatim after the narration (`kept`), both as
 * slot source without the attribution.
 */
export function narrationParts<C>(def: TemplateDef<C>, pack: EvidencePack, ctx: C): { draft: string; kept: string[] } {
  const lines = compileLines(def, pack, ctx);
  return {
    draft: lines.filter((l) => !l.keep).map((l) => l.source).join("\n"),
    kept: lines.filter((l) => l.keep).map((l) => l.source),
  };
}

/** Renders a template over a pack. Throws NumberLockError if the result fails the number lock. */
export function render<C>(def: TemplateDef<C>, pack: EvidencePack, ctx: C): RenderedText {
  const lines = compileLines(def, pack, ctx).map((l) => l.source);
  const source = withAttribution(lines.join(def.layout === "inline" ? " " : "\n"), def.layout);
  const values = slotValues(pack);
  const text = fillSlots(source, values);
  const lock = checkFilled(source, text, values);
  if (!lock.ok) throw new NumberLockError(def.id, lock.violations);
  return { templateId: def.id, source, text, narrator: "template", narratorRejected: null, evidenceIds: lock.slotIds, packId: pack.id, model: null };
}

/* ======================================================================
 * Contexts
 * ==================================================================== */

export interface AlertCtx {
  disputed: boolean;
  backfilled: boolean;
  /** RemoverActivity.status, or null when the check was not run. */
  removerStatus: "sold" | "not_sold" | "n/a" | null;
}

export interface CaseCtx {
  to: "open" | "escalated" | "refilled" | "closed";
}

export type DigestCtx = Record<string, never>;
export type RunCtx = Record<string, never>;

/* ======================================================================
 * Alert brief: short (headline) and long (body)
 * ==================================================================== */

export const alertShort: TemplateDef<AlertCtx> = {
  id: "alert.short.v1",
  layout: "inline",
  segments: [
    seg(
      undefined,
      s`${k("finding.severity")}: liquidity removed from ${k("pool.name")}, ${k("sharePct")} of the pool's quote vault in a single transaction, checked on Solana.`,
      s`${k("finding.severity")}: liquidity removed from pool ${k("pool.address")}, ${k("sharePct")} of the pool's quote vault in a single transaction, checked on Solana.`,
      s`Liquidity removed from pool ${k("pool.address")}: ${k("sharePct")} of the pool's quote vault in a single transaction, checked on Solana.`,
    ),
    seg((c) => c.disputed, s`Disputed: CoinGecko's USD figure and the chain amount disagree.`),
    seg((c) => c.backfilled, s`Backfilled on the pool's initial scan.`),
  ],
};

export const alertLong: TemplateDef<AlertCtx> = {
  id: "alert.long.v1",
  layout: "paragraph",
  segments: [
    seg(
      undefined,
      s`Liquidity removed from ${k("pool.name")} (pool ${k("pool.address")}) at ${k("event.blockTimestamp")}.`,
      s`Liquidity removed from pool ${k("pool.address")} at ${k("event.blockTimestamp")}.`,
    ),
    seg(
      undefined,
      s`Address ${k("event.txFrom")} withdrew ${k("quoteRemoved")} from the pool's quote vault, which went from ${k("quoteVault.pre")} to ${k("quoteVault.post")} in transaction ${k("event.txSig")}: ${k("sharePct")} of the vault.`,
    ),
    seg(undefined, s`At the event's quote price that is ${k("quoteRemovedUsd")} (Tripwire computation).`),
    seg(undefined, s`Checked against the Solana transaction at slot ${k("tx.slot")}: signer, pool program ${k("tx.program")} and vault changes match the CoinGecko event.`),
    kept(
      (c) => c.disputed,
      s`CoinGecko lists ${k("event.volumeUsdTx")} for the events of this transaction, against ${k("quoteRemovedUsd")} on the quote side by the chain amounts (ratio ${k("disputeRatio")}). The event is marked disputed and Tripwire decides on the chain amounts.`,
      s`CoinGecko lists ${k("event.volumeUsd")} for this event, against ${k("quoteRemovedUsd")} on the quote side by the chain amounts (ratio ${k("disputeRatio")}). The event is marked disputed and Tripwire decides on the chain amounts.`,
    ),
    seg(
      undefined,
      s`Now the quote vault holds ${k("quoteVault.now")} onchain, while CoinGecko's pool endpoint reports a reserve of ${k("pool.reportedReserveUsd")}.`,
      s`Now the quote vault holds ${k("quoteVault.now")} onchain.`,
    ),
    seg(undefined, s`Base token price went from ${k("price.before")} before the removal to ${k("price.after")} after it (${k("price.changePct")}).`),
    kept((c) => c.removerStatus === "sold", s`The remover later sold ${k("remover.soldBaseAmount")} of the base token within ${k("remover.windowMin")} minutes.`),
    kept((c) => c.removerStatus === "not_sold", s`No sale of the base token by the remover was found within ${k("remover.windowMin")} minutes.`),
    kept((c) => c.removerStatus === "n/a", s`Whether the remover later sold: n/a, not counted (${k("remover.reason")}).`, s`Whether the remover later sold: n/a, not counted.`),
    kept(undefined, s`Rules fired: ${k("finding.rules")}. Severity ${k("finding.severity")} (Tripwire computation, not a CoinGecko field).`),
    kept((c) => c.backfilled, s`Found by the backfill on the pool's initial scan.`),
    kept(undefined, s`A removal of liquidity is not proof of wrongdoing.`),
  ],
};

/* ======================================================================
 * Case update
 * ==================================================================== */

export const caseUpdate: TemplateDef<CaseCtx> = {
  id: "case.update.v1",
  layout: "paragraph",
  segments: [
    seg(
      undefined,
      s`Case update for ${k("pool.name")} (pool ${k("pool.address")}), remover ${k("case.remover")}: state ${k("case.state")}, severity ${k("finding.severity")}.`,
      s`Case update for pool ${k("pool.address")}, remover ${k("case.remover")}: state ${k("case.state")}.`,
    ),
    seg(
      (c) => c.to !== "refilled",
      s`Removals by this address from this pool in the last ${k("case.windowHours")} hours: ${k("case.removalCount24h")}, totalling ${k("case.totalQuoteRemovedUsd24h")} on the quote side, ${k("case.cumulativeSharePct")} of the quote vault cumulatively.`,
      s`Removals by this address from this pool in the last ${k("case.windowHours")} hours: ${k("case.removalCount24h")}.`,
    ),
    seg((c) => c.to !== "refilled", s`Latest: ${k("quoteRemoved")} removed in transaction ${k("event.txSig")}, ${k("sharePct")} of the vault at the time.`),
    seg((c) => c.to === "refilled", s`Liquidity added back: ${k("refill.quoteAdded")}, ${k("refill.sharePct")} of the quote side removed in this case.`),
    kept(undefined, s`Rules: ${k("finding.rules")} (Tripwire computation).`),
    kept(undefined, s`A removal of liquidity is not proof of wrongdoing.`),
  ],
};

/* ======================================================================
 * Daily digest
 * ==================================================================== */

export const dailyDigest: TemplateDef<DigestCtx> = {
  id: "digest.daily.v1",
  layout: "paragraph",
  segments: [
    seg(undefined, s`Tripwire daily digest, ${k("digest.windowStart")} to ${k("digest.windowEnd")}.`),
    seg(
      undefined,
      s`Alerts: ${k("digest.alertCount")} (critical ${k("digest.criticalCount")}, warning ${k("digest.warningCount")}, notice ${k("digest.noticeCount")}); disputed: ${k("digest.disputedCount")}.`,
    ),
    seg(undefined, s`Runs: ${k("digest.runCount")}, of which OK: ${k("digest.runOkCount")}.`),
    (pack) => {
      const out: Segment<DigestCtx>[] = [];
      for (let i = 0; pack.rows.some((r) => r.key.startsWith(`alerts.${i}.`)); i++) {
        const p = (x: string) => `alerts.${i}.${x}`;
        out.push(
          seg(
            undefined,
            s`- ${k(p("finding.severity"))}: ${k(p("pool.name"))} (${k(p("pool.address"))}), liquidity removed ${k(p("quoteRemoved"))}, ${k(p("sharePct"))} of the quote vault, at ${k(p("event.blockTimestamp"))}.`,
            s`- ${k(p("finding.severity"))}: pool ${k(p("pool.address"))}, liquidity removed ${k(p("quoteRemoved"))}, ${k(p("sharePct"))} of the quote vault.`,
            s`- Pool ${k(p("pool.address"))}: liquidity removed ${k(p("quoteRemoved"))}.`,
          ),
        );
      }
      return out;
    },
    kept(undefined, s`Severity and shares are Tripwire computations, decided on chain amounts. A removal of liquidity is not proof of wrongdoing.`),
  ],
};

/* ======================================================================
 * Run summary
 * ==================================================================== */

export const runSummary: TemplateDef<RunCtx> = {
  id: "run.summary.v1",
  layout: "inline",
  segments: [
    seg(undefined, s`Run ${k("run.slot")}: ${k("run.status")}.`),
    seg(undefined, s`Pools scanned: ${k("run.poolsScanned")} of ${k("run.universeSize")}, skipped: ${k("run.poolsSkipped")}.`),
    seg(undefined, s`Findings: ${k("run.findings")}, alerts: ${k("run.alerts")}, unverified: ${k("run.unverified")}, pending: ${k("run.pending")}.`),
    seg(undefined, s`Calls: CoinGecko ${k("run.cgCalls")}, Solana RPC ${k("run.rpcCalls")}.`),
    seg(undefined, s`Errors: ${k("run.errors")}.`),
    seg(undefined, s`Hash ${k("run.hash")}, anchor ${k("run.anchorStatus")}.`),
  ],
};

export const TEMPLATES = { alertShort, alertLong, caseUpdate, dailyDigest, runSummary } as const;

/* ======================================================================
 * Convenience
 * ==================================================================== */

/** Headline + body for an alert file, plus the body's narration split (what a narrator may rewrite). */
export function renderAlert(pack: EvidencePack, ctx: AlertCtx): { headline: RenderedText; body: RenderedText; bodyParts: { draft: string; kept: string[] } } {
  return { headline: render(alertShort, pack, ctx), body: render(alertLong, pack, ctx), bodyParts: narrationParts(alertLong, pack, ctx) };
}
