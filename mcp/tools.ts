/**
 * The four Tripwire MCP tools, as plain async functions over a DataReader (server.ts wires them to MCP;
 * mcp/smoke.ts calls them through a real stdio client).
 *
 *  - tripwire_feed(limit)   newest alerts, each number with its evidence id and receipt
 *  - tripwire_check(mint)   watched pools of a token, its removals in the last 24 h, open cases, pending checks
 *  - tripwire_alert(sig)    one alert: text, rules, the Solana checks, evidence rows with receipts, hash check
 *  - tripwire_verify(slot)  recompute a run's hash with the agent's canonical.ts, walk the prevHash chain,
 *                           check archived attempts, alert hashes and the Solana memo anchor
 *
 * Every result carries "Data by CoinGecko API", the evidence ids it cites and links to the stored files.
 * No result states intent: a removal of liquidity is not proof of wrongdoing.
 */
import { createHash } from "node:crypto";
import type { AlertIndexEntry, AlertsIndex, RunsIndex } from "../agent/act/index";
import { alertHashPreimage, anchorMemo, runHashPreimage } from "../agent/act/canonical";
import type { AftermathFile, AlertFile, Case, ChainHead, EvidencePack, PendingVerification, RunFile, Severity, Universe } from "../agent/types";
import {
  ATTRIBUTION,
  ATTRIBUTION_URL,
  NOT_PROOF,
  SCHEDULE_NOTE,
  UNTRUSTED_NOTE,
  factByKey,
  recordFact,
  rowFact,
  untrusted,
  type Fact,
} from "./receipts";
import { DataUnreachableError, type DataReader } from "./source";

/* ======================================================================
 * Shared
 * ==================================================================== */

export const AGENT_WALLET = "9XgKnggGTLT6hySFdJk9ZW9aHdbaQd9PNWevL75nBMEK";
const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdu5ZPj1Ej9a3RsUqTTGLqCvh2oSsEgDgNbpTnBD";
const SEVERITY_RANK: Record<Severity, number> = { NOTICE: 0, WARNING: 1, CRITICAL: 2 };

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]+$/;
export const isSig = (s: string) => BASE58_RE.test(s) && s.length >= 64 && s.length <= 100;
export const isAddress = (s: string) => BASE58_RE.test(s) && s.length >= 32 && s.length <= 44;
const SLOT_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/;

export const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export function runRefFor(slot: string): string {
  const m = SLOT_RE.exec(slot);
  if (!m) throw new ToolInputError(`slot must look like 2026-12-03T04:37 (UTC, minute precision) or "latest"; got "${slot.slice(0, 40)}"`);
  return `runs/${m[1]}/${m[2]}${m[3]}.json`;
}
const slotMs = (slot: string) => Date.parse(`${slot}:00Z`);
const msToSlot = (ms: number) => new Date(ms).toISOString().slice(0, 16);

export class ToolInputError extends Error {}

export interface ToolResult {
  ok: boolean;
  tool: string;
  summary: string;
  attribution: typeof ATTRIBUTION;
  attributionUrl: typeof ATTRIBUTION_URL;
  dataSource: { kind: "remote" | "local"; base: string };
  /** Evidence row ids cited in this result, as "{packId}#{rowId}". */
  evidenceIds: string[];
  /** Stored files this result was built from, with links (receipts). */
  files: Array<{ ref: string; url: string; githubUrl?: string }>;
  notes: string[];
  [k: string]: unknown;
}

/** Collects the refs and evidence ids a tool used, so the envelope can list them. */
class Trail {
  refs = new Set<string>();
  ids = new Set<string>();
  use(ref: string) {
    this.refs.add(ref);
  }
  cite(f: Fact | null) {
    if (f?.evidenceId) this.ids.add(`${f.packId}#${f.evidenceId}`);
    if (f?.receipt.kind === "observed" && f.receipt.bodyRef) this.refs.add(f.receipt.bodyRef);
    return f;
  }
}

function envelope(tool: string, data: DataReader, trail: Trail, summary: string, payload: Record<string, unknown>, ok = true): ToolResult {
  return {
    ok,
    tool,
    summary,
    ...payload,
    evidenceIds: [...trail.ids],
    files: [...trail.refs].map((ref) => {
      const gh = data.githubUrl(ref);
      return gh ? { ref, url: data.url(ref), githubUrl: gh } : { ref, url: data.url(ref) };
    }),
    dataSource: data.describe(),
    attribution: ATTRIBUTION,
    attributionUrl: ATTRIBUTION_URL,
    notes: [NOT_PROOF, SCHEDULE_NOTE, UNTRUSTED_NOTE],
  };
}

function siteAlertUrl(sig: string): string | null {
  const base = (process.env.TRIPWIRE_SITE_URL || process.env.SITE_URL || "").trim().replace(/\/+$/, "");
  return base ? `${base}/alert/${sig}` : null;
}
const solscanTx = (sig: string) => `https://solscan.io/tx/${sig}`;
const solscanAccount = (a: string) => `https://solscan.io/account/${a}`;

/* ======================================================================
 * Listings (raw GitHub has no directory listing: use index/*.json, else the directory, else feed.json)
 * ==================================================================== */

interface AlertListing {
  source: "index/alerts.json" | "alerts/ directory" | "feed.json";
  /** Newest first. */
  ids: string[];
  entries: Map<string, AlertIndexEntry> | null;
  complete: boolean;
}

async function listAlerts(data: DataReader, trail: Trail): Promise<AlertListing> {
  const idx = await data.json<AlertsIndex>("index/alerts.json");
  if (idx?.alerts) {
    trail.use("index/alerts.json");
    return { source: "index/alerts.json", ids: idx.alerts.map((a) => a.id), entries: new Map(idx.alerts.map((a) => [a.id, a])), complete: true };
  }
  const names = await data.list("alerts");
  if (names) {
    const ids = names.filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5)).filter(isSig);
    const alerts = (await Promise.all(ids.map((id) => data.json<AlertFile>(`alerts/${id}.json`)))).filter((a): a is AlertFile => !!a);
    alerts.sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? 1 : -1));
    return { source: "alerts/ directory", ids: alerts.map((a) => a.id), entries: null, complete: true };
  }
  const feed = await data.json<{ items?: Array<{ id?: string }> }>("feed.json");
  if (feed?.items) trail.use("feed.json");
  const ids = (feed?.items ?? []).map((i) => String(i.id ?? "")).filter(isSig);
  return { source: "feed.json", ids, entries: null, complete: false };
}

interface RunListing {
  source: "index/runs.json" | "runs/ directory";
  /** Ascending. */
  slots: string[];
}

async function listRuns(data: DataReader, trail: Trail): Promise<RunListing | null> {
  const idx = await data.json<RunsIndex>("index/runs.json");
  if (idx?.runs) {
    trail.use("index/runs.json");
    return { source: "index/runs.json", slots: idx.runs.map((r) => r.slot).sort() };
  }
  const days = await data.list("runs");
  if (!days) return null;
  const slots: string[] = [];
  for (const day of days.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))) {
    for (const f of (await data.list(`runs/${day}`)) ?? []) {
      const m = /^(\d{2})(\d{2})\.json$/.exec(f);
      if (m) slots.push(`${day}T${m[1]}:${m[2]}`);
    }
  }
  return { source: "runs/ directory", slots: slots.sort() };
}

const PROBE_SLOTS = 16; // 4 hours of 15-minute slots

/** The run before/after `slot`: from the listing, or by probing 15-minute slots when no listing is published. */
async function neighbourRun(
  data: DataReader,
  listing: RunListing | null,
  slot: string,
  dir: -1 | 1,
  stopAt?: string,
): Promise<{ slot: string; run: RunFile; skipped: string[] } | null> {
  if (listing) {
    const i = listing.slots.indexOf(slot);
    const sorted = listing.slots;
    const j = i >= 0 ? i + dir : dir < 0 ? sorted.filter((s) => s < slot).length - 1 : sorted.findIndex((s) => s > slot);
    const next = j >= 0 && j < sorted.length ? sorted[j] : null;
    if (!next) return null;
    const run = await data.json<RunFile>(runRefFor(next));
    return run ? { slot: next, run, skipped: [] } : null;
  }
  const skipped: string[] = [];
  for (let k = 1; k <= PROBE_SLOTS; k++) {
    const s = msToSlot(slotMs(slot) + dir * k * 15 * 60_000);
    if (stopAt && (dir > 0 ? s > stopAt : s < stopAt)) return null;
    const run = await data.json<RunFile>(runRefFor(s));
    if (run) return { slot: s, run, skipped };
    skipped.push(s);
  }
  return null;
}

/* ======================================================================
 * Alert summaries
 * ==================================================================== */

const FEED_KEYS = ["finding.severity", "event.blockTimestamp", "sharePct", "quoteRemoved", "quoteRemovedUsd"] as const;
const ALERT_KEYS = [
  "finding.severity",
  "finding.rules",
  "verification.status",
  "event.blockTimestamp",
  "event.txFrom",
  "quoteVault.pre",
  "quoteVault.post",
  "quoteRemoved",
  "sharePct",
  "event.quotePriceUsd",
  "quoteRemovedUsd",
  "baseRemoved",
  "event.volumeUsd",
  "disputeRatio",
  "lp.removerSharePct",
  "quoteVault.now",
  "pool.reportedReserveUsd",
  "remover.activity",
  "case.state",
  "case.removalCount24h",
  "case.cumulativeSharePct",
  "case.totalQuoteRemovedUsd24h",
  "finding.disputed",
  "finding.backfilled",
] as const;

function facts(pack: EvidencePack, keys: readonly string[], data: DataReader, trail: Trail): Record<string, Fact> {
  const out: Record<string, Fact> = {};
  for (const k of keys) {
    const f = trail.cite(factByKey(pack, k, data));
    if (f) out[k] = f;
  }
  return out;
}

function alertHeader(a: AlertFile) {
  return {
    id: a.id,
    slot: a.slot,
    createdAt: a.createdAt,
    severity: a.severity,
    rulesFired: a.rulesFired,
    disputed: a.disputed,
    backfilled: a.backfilled,
    pool: {
      address: a.pool.address,
      dex: a.pool.dex,
      nameUntrusted: untrusted(a.pool.name),
      baseMint: a.pool.baseMint,
      quoteSymbol: a.pool.quoteSymbol,
    },
    remover: a.remover,
    caseId: a.caseId,
    policyVersion: a.policyVersion,
  };
}

/* ======================================================================
 * tripwire_feed
 * ==================================================================== */

export async function tripwireFeed(data: DataReader, args: { limit?: number; minSeverity?: Severity }): Promise<ToolResult> {
  const trail = new Trail();
  const limit = Math.max(1, Math.min(50, Math.floor(args.limit ?? 10)));
  const listing = await listAlerts(data, trail);
  const head = await data.json<ChainHead>("chain/head.json");
  if (head) trail.use("chain/head.json");

  const min = args.minSeverity ? SEVERITY_RANK[args.minSeverity] : 0;
  let candidates = listing.ids;
  if (listing.entries && min > 0) candidates = candidates.filter((id) => SEVERITY_RANK[listing.entries!.get(id)!.severity] >= min);

  const items: unknown[] = [];
  for (let i = 0; i < candidates.length && items.length < limit; i += limit) {
    const batch = await Promise.all(candidates.slice(i, i + limit).map((id) => data.json<AlertFile>(`alerts/${id}.json`)));
    for (const a of batch) {
      if (!a || items.length >= limit || SEVERITY_RANK[a.severity] < min) continue;
      trail.use(`alerts/${a.id}.json`);
      items.push({
        ...alertHeader(a),
        headline: a.text.headline.text,
        facts: facts(a.evidence, FEED_KEYS, data, trail),
        links: { alertFile: data.url(`alerts/${a.id}.json`), solscanTx: solscanTx(a.id), site: siteAlertUrl(a.id) },
      });
    }
  }

  const known = listing.complete ? `${listing.ids.length} alerts on record` : `${listing.ids.length} newest alerts listed in feed.json (index/alerts.json not published yet)`;
  const summary = `${items.length} newest alert(s) returned${min > 0 ? ` at ${args.minSeverity} or above` : ""}; ${known}. Latest run slot: ${head?.slot ?? "n/a"}. ${ATTRIBUTION}.`;
  return envelope("tripwire_feed", data, trail, summary, {
    listing: { source: listing.source, complete: listing.complete, totalListed: listing.ids.length },
    asOf: head ? { slot: head.slot, updatedAt: head.updatedAt, anchorStatus: head.anchorStatus } : null,
    items,
  });
}

/* ======================================================================
 * tripwire_alert
 * ==================================================================== */

export async function tripwireAlert(data: DataReader, args: { sig: string; detail?: "key" | "full" }): Promise<ToolResult> {
  const trail = new Trail();
  const sig = args.sig.trim();
  if (!isSig(sig)) throw new ToolInputError("sig must be a base58 Solana transaction signature (the removal tx = the alert id)");
  const ref = `alerts/${sig}.json`;
  const a = await data.json<AlertFile>(ref);
  if (!a) {
    const pending = (await data.json<PendingVerification[]>("state/pending.json")) ?? [];
    const p = pending.find((x) => x.txSig === sig);
    if (p) trail.use("state/pending.json");
    const summary = p
      ? `No alert for ${sig}: the removal is pending, not yet checked on Solana (${p.attempts} attempt(s) so far). ${ATTRIBUTION}.`
      : `No alert file for ${sig}. Tripwire alerts only on removals that pass its published policy; most transactions never become alerts. ${ATTRIBUTION}.`;
    return envelope("tripwire_alert", data, trail, summary, { found: false, pending: p ? { pool: p.pool, firstSeenAt: p.firstSeenAt, attempts: p.attempts, lastError: p.lastError } : null }, true);
  }
  trail.use(ref);

  const recomputed = sha256Hex(alertHashPreimage(a));
  const keyFacts = facts(a.evidence, ALERT_KEYS, data, trail);

  // Rows the text and the rules cite, plus the key facts; "full" returns every row.
  const cited = new Set<string>([
    ...(a.text.headline.evidenceIds ?? []),
    ...(a.text.body.evidenceIds ?? []),
    ...a.hits.flatMap((h) => h.evidenceIds),
  ]);
  const rows = a.evidence.rows
    .filter((r) => args.detail === "full" || cited.has(r.id))
    .map((r) => trail.cite(rowFact(r, a.evidence, data))!);
  for (const b of a.evidence.bodies) trail.use(b);

  const aftermath: unknown[] = [];
  for (const horizon of ["1h", "24h"] as const) {
    const aref = `aftermath/${sig}-${horizon}.json`;
    const af = await data.json<AftermathFile>(aref);
    if (!af) {
      aftermath.push({ horizon, status: "not recorded yet" });
      continue;
    }
    trail.use(aref);
    const vals = Object.entries(af.values)
      .filter(([, id]) => id)
      .map(([name, id]) => {
        const row = af.evidence.rows.find((r) => r.id === id);
        return row ? { name, fact: trail.cite(rowFact(row, af.evidence, data)) } : { name, fact: null };
      });
    aftermath.push({ horizon, status: af.status, observedAt: af.observedAt, reasons: af.reasons, values: vals });
  }

  const v = a.verification;
  const hashNote = recomputed === a.hash ? "Alert file hash recomputes." : "MISMATCH: this alert file does not recompute to its recorded hash.";
  const summary = `${a.severity} (Tripwire computation, policy ${a.policyVersion}): ${a.text.headline.text} ${hashNote}`;
  return envelope("tripwire_alert", data, trail, summary, {
    found: true,
    ...alertHeader(a),
    text: {
      headline: a.text.headline.text,
      body: a.text.body.text,
      bodyEvidenceIds: a.text.body.evidenceIds ?? [],
      narrator: a.text.body.narrator,
      note: "Every number in this text is filled from the evidence rows listed (number-locked templates).",
    },
    keyFacts,
    checkedOnSolana: {
      status: v.status,
      checks: v.checks.map((c) => ({ id: c.id, pass: c.pass, expected: c.expected, actual: c.actual })),
      txSlot: v.slot,
      program: v.program,
    },
    rules: a.hits.map((h) => ({ rule: h.rule, effect: h.effect, inputs: h.inputs, evidenceIds: h.evidenceIds })),
    evidence: { packId: a.evidence.id, rowsReturned: rows.length, rowsTotal: a.evidence.rows.length, rows, bodies: a.evidence.bodies.map((b) => ({ ref: b, url: data.url(b) })) },
    aftermath,
    integrity: {
      alertHash: a.hash,
      recomputedHash: recomputed,
      hashMatches: recomputed === a.hash,
      method: "sha256(canonicalJson(alert without 'hash')), agent/act/canonical.ts",
      anchoredBy: `run ${a.slot}: use tripwire_verify for the chain and the Solana memo`,
    },
    links: { alertFile: data.url(ref), solscanTx: solscanTx(sig), remover: solscanAccount(a.remover), pool: solscanAccount(a.pool.address), site: siteAlertUrl(sig) },
  });
}

/* ======================================================================
 * tripwire_check
 * ==================================================================== */

export async function tripwireCheck(data: DataReader, args: { mint: string }): Promise<ToolResult> {
  const trail = new Trail();
  const mint = args.mint.trim();
  if (!isAddress(mint)) throw new ToolInputError("mint must be a base58 Solana token mint address");
  if (mint === SOL_MINT || mint === USDC_MINT) {
    throw new ToolInputError("that is a quote token (SOL or USDC), the other side of every watched pool; pass the base token's mint");
  }

  const universe = await data.json<Universe>("state/universe.json");
  if (universe) trail.use("state/universe.json");
  const watchedPools = (universe?.pools ?? [])
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => p.baseMint === mint);

  const listing = await listAlerts(data, trail);
  let alerts: AlertFile[];
  if (listing.entries) {
    const ids = listing.ids.filter((id) => listing.entries!.get(id)!.baseMint === mint);
    alerts = (await Promise.all(ids.map((id) => data.json<AlertFile>(`alerts/${id}.json`)))).filter((a): a is AlertFile => !!a);
  } else {
    const all = await Promise.all(listing.ids.map((id) => data.json<AlertFile>(`alerts/${id}.json`)));
    alerts = all.filter((a): a is AlertFile => !!a && a.pool.baseMint === mint);
  }

  const pools = new Set<string>([...watchedPools.map(({ p }) => p.address), ...alerts.map((a) => a.pool.address)]);
  const now = Date.now();
  const windowStart = new Date(now - 24 * 3600_000).toISOString();

  const toRemoval = (a: AlertFile) => {
    trail.use(`alerts/${a.id}.json`);
    return {
      sig: a.id,
      pool: a.pool.address,
      poolNameUntrusted: untrusted(a.pool.name),
      severity: a.severity,
      verified: a.verification.status === "VERIFIED",
      disputed: a.disputed,
      backfilled: a.backfilled,
      facts: facts(a.evidence, FEED_KEYS, data, trail),
      alertFile: data.url(`alerts/${a.id}.json`),
    };
  };
  const recent = alerts.filter((a) => Date.parse(a.event.blockTimestamp) >= now - 24 * 3600_000);
  const older = alerts.filter((a) => !recent.includes(a)).slice(0, 10);

  const cases = (await data.json<Record<string, Case>>("state/cases.json")) ?? {};
  const openCases = Object.values(cases)
    .filter((c) => pools.has(c.pool) && c.state !== "closed")
    .map((c) => {
      trail.use("state/cases.json");
      return {
        id: c.id,
        pool: c.pool,
        remover: c.remover,
        state: c.state,
        severity: c.severity,
        openedAt: c.openedAt,
        updatedAt: c.updatedAt,
        removalsRecorded: recordFact(data, "state/cases.json", `/${c.id}/removals`, "Removals recorded in this case", c.removals.length, "count"),
        refillsRecorded: recordFact(data, "state/cases.json", `/${c.id}/refills`, "Refills recorded in this case", c.refills.length, "count"),
      };
    });

  const pending = ((await data.json<PendingVerification[]>("state/pending.json")) ?? [])
    .filter((p) => pools.has(p.pool))
    .map((p) => {
      trail.use("state/pending.json");
      return { txSig: p.txSig, pool: p.pool, firstSeenAt: p.firstSeenAt, attempts: p.attempts, status: "pending: not yet checked on Solana" };
    });

  const head = await data.json<ChainHead>("chain/head.json");
  if (head) trail.use("chain/head.json");

  const watched = watchedPools.length > 0;
  const summary = watched || alerts.length
    ? `${watchedPools.length} watched pool(s) for this mint; ${recent.length} alert(s) with a removal in the last 24 h, ${alerts.length} on record; ${openCases.length} open case(s); ${pending.length} pending check(s). Latest run slot ${head?.slot ?? "n/a"}. ${ATTRIBUTION}.`
    : `This mint has no pool in Tripwire's watched universe and no alert on record. Tripwire watches about 100 PumpSwap and Meteora DAMM v2 pools; no alert here is not a clearance. ${ATTRIBUTION}.`;

  return envelope("tripwire_check", data, trail, summary, {
    mint,
    watched,
    pools: watchedPools.map(({ p, i }) => ({
      address: p.address,
      dex: p.dex,
      nameUntrusted: untrusted(p.name),
      quoteSymbol: p.quoteSymbol,
      watchedBecause: p.inclusion.map((x) => x.kind),
      record: { ref: "state/universe.json", url: data.url("state/universe.json"), jsonPointer: `/pools/${i}` },
    })),
    window: { from: windowStart, to: new Date(now).toISOString(), basis: "removal event time (CoinGecko block_timestamp)" },
    removals24h: recent.map(toRemoval),
    earlierAlerts: older.map(toRemoval),
    openCases,
    pending,
    alertListing: { source: listing.source, complete: listing.complete },
    asOfSlot: head?.slot ?? null,
    policyVersion: universe?.policyVersion ?? null,
    coverage: "PumpSwap and Meteora DAMM v2 pools in Tripwire's universe only (SOL or USDC quote).",
  });
}

/* ======================================================================
 * tripwire_verify
 * ==================================================================== */

type Ok = true | false | null;
interface Check {
  id: string;
  ok: Ok;
  detail: string;
}

export async function tripwireVerify(data: DataReader, args: { slot?: string; depth?: number; checkAlerts?: boolean }): Promise<ToolResult> {
  const trail = new Trail();
  const depth = Math.max(0, Math.min(96, Math.floor(args.depth ?? 8)));
  const head = await data.json<ChainHead>("chain/head.json");
  if (head) trail.use("chain/head.json");
  const want = (args.slot ?? "latest").trim();
  const slot = want === "latest" || want === "head" ? head?.slot : want;
  if (!slot) throw new ToolInputError("no chain head published yet; pass a slot like 2026-12-03T04:37");
  const ref = runRefFor(slot);
  const run = await data.json<RunFile>(ref);
  if (!run) {
    return envelope(
      "tripwire_verify",
      data,
      trail,
      `No run file at slot ${slot}: the slot was missed, is not published yet, or is not a scheduled slot (:07, :22, :37, :52 UTC). ${ATTRIBUTION}.`,
      { slot, found: false, chainHead: head },
    );
  }
  trail.use(ref);
  const checks: Check[] = [];

  // 1. The run's own hash.
  const recomputed = sha256Hex(runHashPreimage(run));
  checks.push({
    id: "run-hash",
    ok: recomputed === run.hash,
    detail: recomputed === run.hash ? `sha256 recomputed: ${recomputed}` : `recomputed ${recomputed}, file says ${run.hash}`,
  });

  // 2. The memo text commits to that hash.
  const expectedMemo = anchorMemo(run.slot, run.hash, run.alerts.length);
  if (run.anchor?.memo) {
    checks.push({ id: "memo-text", ok: run.anchor.memo === expectedMemo, detail: run.anchor.memo === expectedMemo ? `memo text is "${expectedMemo}"` : `memo text "${run.anchor.memo}" differs from "${expectedMemo}"` });
  }

  // 3. Solana anchor.
  const anchor = await checkAnchor(run, expectedMemo);
  checks.push(anchor.check);

  // 4. Archived attempts of the same slot (re-runs keep the earlier attempt unchanged).
  const attempts = [];
  for (const att of run.rerunOf ?? []) {
    const ar = await data.json<RunFile>(att.ref);
    if (!ar) {
      checks.push({ id: `attempt-${att.attempt}`, ok: false, detail: `${att.ref} is listed but missing` });
      continue;
    }
    trail.use(att.ref);
    const h = sha256Hex(runHashPreimage(ar));
    const ok = h === att.hash && h === ar.hash && ar.prevHash === run.prevHash;
    attempts.push({ attempt: att.attempt, ref: att.ref, hash: att.hash, recomputed: h, samePrevHash: ar.prevHash === run.prevHash });
    checks.push({ id: `attempt-${att.attempt}`, ok, detail: ok ? `archived attempt ${att.attempt} recomputes to ${h} and links to the same previous run` : `archived attempt ${att.attempt}: recomputed ${h}, listed ${att.hash}` });
  }

  // 5. Alerts the run lists.
  let alertsSummary: { listed: number; checked: number; hashMatches: number; missing: string[]; mismatched: string[] } | null = null;
  if (args.checkAlerts !== false) {
    const ids = run.alerts.slice(0, 60);
    const files = await Promise.all(ids.map((id) => data.json<AlertFile>(`alerts/${id}.json`)));
    const missing: string[] = [];
    const mismatched: string[] = [];
    let hashMatches = 0;
    files.forEach((a, i) => {
      if (!a) return void missing.push(ids[i]);
      trail.use(`alerts/${a.id}.json`);
      if (sha256Hex(alertHashPreimage(a)) === a.hash && a.slot === run.slot) hashMatches++;
      else mismatched.push(a.id);
    });
    alertsSummary = { listed: run.alerts.length, checked: ids.length, hashMatches, missing, mismatched };
    checks.push({
      id: "alert-hashes",
      ok: missing.length || mismatched.length ? false : ids.length < run.alerts.length ? null : true,
      detail: `${hashMatches} of ${run.alerts.length} listed alert files recompute to their hash${ids.length < run.alerts.length ? ` (checked the first ${ids.length})` : ""}${missing.length ? `; ${missing.length} missing` : ""}${mismatched.length ? `; ${mismatched.length} mismatched` : ""}`,
    });
  }

  // 6. Walk the prevHash chain backwards.
  const listing = await listRuns(data, trail);
  const chain: Array<{ slot: string; hash: string; prevHash: string | null; hashRecomputes: boolean; linkOk: boolean | null; skippedSlots: string[] }> = [];
  let cur = run;
  let walkEnd: string = depth === 0 ? "depth 0: chain walk skipped" : `stopped after ${depth} step(s); pass a larger depth to walk further`;
  for (let i = 0; i < depth; i++) {
    if (cur.prevHash === null) {
      walkEnd = `reached the first run of the chain (${cur.slot}, prevHash null)`;
      break;
    }
    const prev = await neighbourRun(data, listing, cur.slot, -1);
    if (!prev) {
      walkEnd = `previous run of ${cur.slot} not found${listing ? "" : ` within ${PROBE_SLOTS} slots of probing (index/runs.json not published yet)`}`;
      checks.push({ id: `link-${cur.slot}`, ok: null, detail: walkEnd });
      break;
    }
    trail.use(runRefFor(prev.slot));
    const h = sha256Hex(runHashPreimage(prev.run));
    const linkOk = cur.prevHash === prev.run.hash && h === prev.run.hash;
    chain.push({ slot: prev.slot, hash: prev.run.hash, prevHash: prev.run.prevHash, hashRecomputes: h === prev.run.hash, linkOk, skippedSlots: prev.skipped });
    checks.push({
      id: `link-${cur.slot}`,
      ok: linkOk,
      detail: linkOk
        ? `${cur.slot}.prevHash = ${prev.slot}.hash, which recomputes`
        : `${cur.slot}.prevHash ${cur.prevHash} vs ${prev.slot}.hash ${prev.run.hash} (recomputed ${h})`,
    });
    cur = prev.run;
  }

  // 7. Forward: is this run the head, or does the next run link to it?
  let forward: { nextSlot: string | null; linksHere: boolean | null; head: string | null } = { nextSlot: null, linksHere: null, head: head?.slot ?? null };
  if (head?.slot === run.slot) {
    checks.push({ id: "chain-head", ok: head.hash === run.hash, detail: head.hash === run.hash ? "this run is the chain head" : `chain/head.json says ${head.hash}` });
  } else if (head && head.slot > run.slot) {
    const next = await neighbourRun(data, listing, run.slot, 1, head.slot);
    if (next) {
      trail.use(runRefFor(next.slot));
      forward = { nextSlot: next.slot, linksHere: next.run.prevHash === run.hash, head: head.slot };
      checks.push({ id: "next-links-here", ok: forward.linksHere, detail: `next run ${next.slot} has prevHash ${next.run.prevHash === run.hash ? "equal to this run's hash" : next.run.prevHash}` });
    } else {
      checks.push({ id: "next-links-here", ok: null, detail: `next run after ${run.slot} not found (head is ${head.slot})` });
    }
  }

  // The record checks (hashes, links) and the Solana anchor are reported separately: an unfunded wallet leaves
  // a run unanchored, which is not the same as a record that does not hash.
  const recordChecks = checks.filter((c) => c.id !== "solana-anchor");
  const outcome = recordChecks.some((c) => c.ok === false) ? "mismatch" : recordChecks.some((c) => c.ok === null) ? "partial" : "match";
  const passed = recordChecks.filter((c) => c.ok === true).length;
  const anchored = anchor.check.ok;
  const words = { match: "hashes and chain links match", partial: "partly checked", mismatch: "MISMATCH found" }[outcome];
  const summary = `Run ${run.slot} (${run.status}): ${words} (${passed} of ${recordChecks.length} record checks pass). Solana anchor: ${anchor.label}. ${ATTRIBUTION}.`;
  return envelope("tripwire_verify", data, trail, summary, {
    slot: run.slot,
    found: true,
    outcome,
    anchored,
    run: {
      status: run.status,
      statusReasons: run.statusReasons,
      trigger: run.trigger,
      scheduledAt: run.scheduledAt,
      finishedAt: run.finishedAt,
      attempt: run.attempt ?? 1,
      policyVersion: run.policyVersion,
      alerts: recordFact(data, ref, "/alerts", "Alerts written by this run", run.alerts.length, "count"),
      poolsScanned: recordFact(data, ref, "/pools/scanned", "Pools scanned", run.pools.scanned, "count"),
      universeSize: recordFact(data, ref, "/pools/universeSize", "Pools in the universe", run.pools.universeSize, "count"),
      hash: run.hash,
      prevHash: run.prevHash,
      recomputedHash: recomputed,
      hashMethod: "sha256(canonicalJson(run without hash, memoSig, anchor)), agent/act/canonical.ts",
    },
    anchor: { ...anchor.info, expectedMemo },
    attempts,
    alerts: alertsSummary,
    chain: { walked: chain.length, end: walkEnd, listing: listing?.source ?? "probing 15-minute slots", steps: chain },
    forward,
    checks,
  });
}

/* ---------------- Solana memo anchor ---------------- */

async function checkAnchor(run: RunFile, expectedMemo: string): Promise<{ check: Check; label: string; info: Record<string, unknown> }> {
  const status = run.anchor?.status ?? "pending";
  const base = { status, memoSig: run.memoSig, wallet: AGENT_WALLET, walletUrl: solscanAccount(AGENT_WALLET) };
  if (!run.memoSig) {
    const label = status === "not-configured" ? "anchoring not configured (the agent wallet is not funded yet)" : `anchor ${status}`;
    return { check: { id: "solana-anchor", ok: null, detail: `${label}: no memo signature for this run yet` }, label, info: base };
  }
  const rpcUrl = process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
  const host = new URL(rpcUrl).host;
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTransaction", params: [run.memoSig, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }] }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json()) as { result?: { meta?: { err: unknown; logMessages?: string[] }; transaction?: { message?: { accountKeys?: Array<{ pubkey: string; signer: boolean }>; instructions?: Array<{ program?: string; parsed?: unknown }> } } } | null };
    const tx = body.result;
    if (!tx) {
      return { check: { id: "solana-anchor", ok: null, detail: `memo tx ${run.memoSig} not returned by ${host} (not confirmed yet or pruned)` }, label: "anchor not found on RPC", info: { ...base, solscan: solscanTx(run.memoSig), rpcHost: host } };
    }
    const memos = (tx.transaction?.message?.instructions ?? []).filter((i) => i.program === "spl-memo").map((i) => String(i.parsed));
    const signer = (tx.transaction?.message?.accountKeys ?? []).find((k) => k.signer)?.pubkey ?? null;
    const memoOk = memos.includes(expectedMemo);
    const ok = memoOk && tx.meta?.err == null && signer === AGENT_WALLET;
    return {
      check: { id: "solana-anchor", ok, detail: ok ? `memo found on Solana mainnet in ${run.memoSig}, signed by ${AGENT_WALLET}` : `memo tx ${run.memoSig}: memo ${memoOk ? "matches" : "differs"}, signer ${signer}, err ${JSON.stringify(tx.meta?.err ?? null)}` },
      label: ok ? "anchored on Solana mainnet" : "anchor does not match",
      info: { ...base, solscan: solscanTx(run.memoSig), memosFound: memos, signer, rpcHost: host },
    };
  } catch (e) {
    return { check: { id: "solana-anchor", ok: null, detail: `could not reach ${host}: ${(e as Error).message}` }, label: "anchor not checked (RPC unreachable)", info: { ...base, solscan: solscanTx(run.memoSig), rpcHost: host } };
  }
}

export { DataUnreachableError };
