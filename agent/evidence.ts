/**
 * Evidence: every number Tripwire shows or decides on becomes an EvidenceRow with a receipt.
 *
 *  - Observed rows are READ from a StoredBody through an RFC 6901 JSON pointer: the row value is whatever the
 *    body holds at that pointer (parsed), never a value passed in by the caller. So the receipt
 *    (request without key, jsonPointer, fetchedAt, bodySha256, bodyRef) always reproduces the value.
 *  - Computed rows (shares, USD conversions, dispute ratio, severity, case aggregates) have source "tripwire"
 *    ("Tripwire computation, not a CoinGecko field"), list their input row ids in `derivedFrom`, and say how
 *    in `formula` (ids in the formula refer to rows of the same pack).
 *  - Rows copied from another pack (digests) keep their receipt; their `derivedFrom` ids are qualified as
 *    "<packId>#<id>".
 *
 * Pure: no network, no clock (createdAt is passed in). Row ids are e1..eN in insertion order, so the same
 * inputs always give the same pack.
 */
import type {
  Case,
  EvidenceKey,
  EvidencePack,
  EvidenceRow,
  EvidenceUnit,
  Finding,
  Iso,
  Pool,
  QuoteSymbol,
  RemovalEvent,
  RemoverActivity,
  RuleId,
  RunFile,
  StoredBody,
  VerifiedRemoval,
} from "./types";

export const TRIPWIRE_COMPUTATION = "Tripwire computation, not a CoinGecko field";

export const RULE_NAMES: Record<RuleId, string> = {
  V: "VERIFIED",
  D0: "DISPUTED",
  R1: "PULL",
  R2: "DRAIN",
  R3: "REPEAT REMOVER",
  R4: "REMOVE + SELL",
  R5: "REFILL",
};

/* ======================================================================
 * JSON pointers (RFC 6901)
 * ==================================================================== */

export function escapePointerToken(t: string | number): string {
  return String(t).replace(/~/g, "~0").replace(/\//g, "~1");
}

/** pointer("result", "meta", 2) → "/result/meta/2". */
export function pointer(...tokens: Array<string | number>): string {
  return tokens.map((t) => "/" + escapePointerToken(t)).join("");
}

/** Joins a base pointer ("/data/3/attributes") with more tokens. */
export function joinPointer(base: string, ...tokens: Array<string | number>): string {
  return base.replace(/\/$/, "") + pointer(...tokens);
}

export function resolvePointer(doc: unknown, ptr: string): { found: boolean; value: unknown } {
  if (ptr === "") return { found: true, value: doc };
  if (!ptr.startsWith("/")) return { found: false, value: undefined };
  let cur: unknown = doc;
  for (const raw of ptr.slice(1).split("/")) {
    const tok = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur)) {
      if (!/^(0|[1-9]\d*)$/.test(tok)) return { found: false, value: undefined };
      const i = Number(tok);
      if (i >= cur.length) return { found: false, value: undefined };
      cur = cur[i];
    } else if (cur !== null && typeof cur === "object") {
      if (!Object.prototype.hasOwnProperty.call(cur, tok)) return { found: false, value: undefined };
      cur = (cur as Record<string, unknown>)[tok];
    } else {
      return { found: false, value: undefined };
    }
  }
  return { found: true, value: cur };
}

/* Stored bodies: see agent/sources/stored.ts (toStoredBody, trimmers). */

/* ======================================================================
 * Pack builder
 * ==================================================================== */

export type Parse = "number" | "string" | "bool" | "unix-to-iso" | "as-is";

export interface ObserveSpec {
  key: EvidenceKey | string;
  label: string;
  unit: EvidenceUnit;
  /** How to read the value at the pointer (default: "number" for numeric units, "string" otherwise). */
  parse?: Parse;
}

export interface ComputeSpec {
  key: EvidenceKey | string;
  label: string;
  unit: EvidenceUnit;
  value: number | string | boolean | null;
  /** Input rows (null entries are skipped) or already-qualified ids. */
  derivedFrom: Array<EvidenceRow | string | null | undefined>;
  formula: string;
  /** Optional receipt for computed rows read from Tripwire's own files (run file, cases state). */
  bodyRef?: string | null;
  jsonPointer?: string | null;
  fetchedAt?: Iso | null;
  /** Hash of the receipt file's content when it is a frozen Tripwire snapshot (e.g. the case at alert time). */
  bodySha256?: string | null;
}

const NUMERIC_UNITS = new Set<EvidenceUnit>(["SOL", "USDC", "token", "lp-token", "USD", "pct", "ratio", "count", "slot", "unix-s", "seconds"]);

function parseValue(v: unknown, parse: Parse): number | string | boolean | null {
  if (v === null || v === undefined) return null;
  switch (parse) {
    case "number": {
      if (typeof v === "number") return Number.isFinite(v) ? v : null;
      if (typeof v === "string" && v.trim() !== "") {
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
      }
      return null;
    }
    case "string":
      return typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : null;
    case "bool":
      return typeof v === "boolean" ? v : null;
    case "unix-to-iso":
      return typeof v === "number" && Number.isFinite(v) ? new Date(v * 1000).toISOString().replace(".000Z", "Z") : null;
    case "as-is":
      return typeof v === "number" || typeof v === "string" || typeof v === "boolean" ? v : null;
  }
}

export class PackBuilder {
  private readonly rows: EvidenceRow[] = [];
  private readonly bodies: string[] = [];
  private readonly byKey = new Map<string, EvidenceRow>();

  constructor(
    readonly id: string,
    readonly createdAt: Iso,
    /** Start from an existing pack (rows keep their ids; new rows continue the numbering). */
    base?: EvidencePack,
  ) {
    if (base) {
      for (const r of base.rows) this.push(r);
      for (const b of base.bodies) this.bodies.push(b);
    }
  }

  private push(row: EvidenceRow): EvidenceRow {
    this.rows.push(row);
    if (!this.byKey.has(row.key)) this.byKey.set(row.key, row);
    return row;
  }

  private nextId(): string {
    return `e${this.rows.length + 1}`;
  }

  private addBody(ref: string) {
    if (!this.bodies.includes(ref)) this.bodies.push(ref);
  }

  get(key: EvidenceKey | string): EvidenceRow | undefined {
    return this.byKey.get(key);
  }

  /** Reads one value from a stored body. Returns null (no row) when the pointer does not resolve. */
  observe(body: StoredBody, ptr: string, spec: ObserveSpec): EvidenceRow | null {
    const r = resolvePointer(body.body, ptr);
    if (!r.found) return null;
    const parse = spec.parse ?? (NUMERIC_UNITS.has(spec.unit) ? "number" : "string");
    this.addBody(body.ref);
    return this.push({
      id: this.nextId(),
      key: spec.key,
      label: spec.label,
      value: parseValue(r.value, parse),
      unit: spec.unit,
      kind: "observed",
      source: body.request.source,
      request: body.request,
      jsonPointer: ptr,
      fetchedAt: body.fetchedAt,
      bodySha256: body.bodySha256,
      bodyRef: body.ref,
    });
  }

  /** A value whose receipt is the request itself (e.g. the pool address in the request path); no pointer. */
  observeRequest(body: StoredBody, value: string, spec: ObserveSpec): EvidenceRow {
    this.addBody(body.ref);
    return this.push({
      id: this.nextId(),
      key: spec.key,
      label: spec.label,
      value,
      unit: spec.unit,
      kind: "observed",
      source: body.request.source,
      request: body.request,
      jsonPointer: null,
      fetchedAt: body.fetchedAt,
      bodySha256: body.bodySha256,
      bodyRef: body.ref,
    });
  }

  computed(spec: ComputeSpec): EvidenceRow {
    const derivedFrom = spec.derivedFrom.flatMap((d) => (d == null ? [] : [typeof d === "string" ? d : d.id]));
    const value = typeof spec.value === "number" && !Number.isFinite(spec.value) ? null : spec.value;
    return this.push({
      id: this.nextId(),
      key: spec.key,
      label: spec.label,
      value,
      unit: spec.unit,
      kind: "computed",
      source: "tripwire",
      request: null,
      jsonPointer: spec.jsonPointer ?? null,
      fetchedAt: spec.fetchedAt ?? null,
      bodySha256: spec.bodySha256 ?? null,
      bodyRef: spec.bodyRef ?? null,
      derivedFrom,
      formula: spec.formula,
    });
  }

  /** Copies a row from another pack with a new id; the receipt is kept, derivedFrom ids are qualified. */
  importRow(row: EvidenceRow, fromPackId: string, override: { key?: string; label?: string } = {}): EvidenceRow {
    if (row.bodyRef) this.addBody(row.bodyRef);
    const qualified = (row.derivedFrom ?? []).map((d) => (d.includes("#") ? d : `${fromPackId}#${d}`));
    return this.push({
      ...row,
      id: this.nextId(),
      key: override.key ?? row.key,
      label: override.label ?? row.label,
      derivedFrom: row.kind === "computed" ? [`${fromPackId}#${row.id}`, ...qualified] : row.derivedFrom,
      formula: row.kind === "computed" ? `copied from ${fromPackId}#${row.id}${row.formula ? `: ${row.formula}` : ""}` : row.formula,
    });
  }

  build(): EvidencePack {
    return { schema: "tripwire.evidence.v1", id: this.id, createdAt: this.createdAt, rows: [...this.rows], bodies: [...this.bodies] };
  }
}

/* ======================================================================
 * Pack lookups
 * ==================================================================== */

export function rowByKey(pack: EvidencePack, key: EvidenceKey | string): EvidenceRow | undefined {
  return pack.rows.find((r) => r.key === key);
}

export function rowById(pack: EvidencePack, id: string): EvidenceRow | undefined {
  return pack.rows.find((r) => r.id === id);
}

/** key → id for the first row with each key. */
export function idsByKey(pack: EvidencePack): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of pack.rows) if (!(r.key in out)) out[r.key] = r.id;
  return out;
}

/* ======================================================================
 * Removal evidence (alert packs)
 * ==================================================================== */

export interface RemovalEvidenceInput {
  /** Pack creation time (the run's clock, passed in). */
  createdAt: Iso;
  event: RemovalEvent;
  /** The liquidity_events body the event was read from (event.jsonPointer points into it). */
  eventBody: StoredBody;
  verification: VerifiedRemoval;
  /** The getTransaction body (verification.txBodyRef). */
  txBody: StoredBody;
  /**
   * Every event of this tx in this pool (first = `event`), each with the body it was read from, when the tx has
   * several (the vault delta is compared with their sum). Adds per-event rows and the summed `*Tx` rows.
   */
  sameTxEvents?: Array<{ event: RemovalEvent; body: StoredBody | null }>;
  pool?: Pick<Pool, "address" | "name" | "dex" | "origin"> | null;
  /** pools/{pool} (attrsPointer "/data/attributes") or pools/multi (attrsPointer "/data/{i}/attributes"). */
  poolNow?: { body: StoredBody; attrsPointer?: string } | null;
  /** getTokenAccountBalance on the quote / base vaults now. */
  quoteVaultNow?: StoredBody | null;
  baseVaultNow?: StoredBody | null;
  /** ohlcv/minute?aggregate=5 for the pool (newest first). */
  ohlcv?: StoredBody | null;
  /** getTokenSupply on the LP mint now (PumpSwap). */
  lpSupplyNow?: StoredBody | null;
  removerActivity?: RemoverActivity | null;
}

interface TokenBalanceLike {
  accountIndex: number;
  mint: string;
  owner?: string;
  uiTokenAmount: { amount: string; decimals: number; uiAmountString?: string };
}

function txBalances(txBody: StoredBody, which: "preTokenBalances" | "postTokenBalances"): TokenBalanceLike[] {
  const r = resolvePointer(txBody.body, pointer("result", "meta", which));
  return Array.isArray(r.value) ? (r.value as TokenBalanceLike[]) : [];
}

/** Exact decimal difference of two raw integer strings, as a number in UI units. */
function rawDiffUi(preRaw: string, postRaw: string, decimals: number): number {
  const d = BigInt(preRaw) - BigInt(postRaw);
  return Number(d) / 10 ** decimals;
}

/**
 * Vault rows: account, pre, post, removed, share. The vault is located in the tx body by its accountIndex
 * (from the verifier), so pointers address the exact array element. A vault missing from postTokenBalances
 * (account closed) gets a computed post row of 0.
 */
function vaultRows(
  b: PackBuilder,
  txBody: StoredBody,
  side: "quote" | "base",
  accountIndex: number,
  unit: EvidenceUnit,
  label: string,
) {
  const pre = txBalances(txBody, "preTokenBalances");
  const post = txBalances(txBody, "postTokenBalances");
  const pi = pre.findIndex((x) => x.accountIndex === accountIndex);
  const qi = post.findIndex((x) => x.accountIndex === accountIndex);
  if (pi < 0) return null;
  const k = `${side}Vault`;
  const account = b.observe(txBody, pointer("result", "transaction", "message", "accountKeys", accountIndex, "pubkey"), {
    key: `${k}.account`,
    label: `${label} vault token account`,
    unit: "address",
  });
  b.observe(txBody, pointer("result", "meta", "preTokenBalances", pi, "owner"), { key: `${k}.owner`, label: `${label} vault owner`, unit: "address" });
  const preRow = b.observe(txBody, pointer("result", "meta", "preTokenBalances", pi, "uiTokenAmount", "uiAmountString"), {
    key: `${k}.pre`,
    label: `${label} vault before the removal (tx preTokenBalances)`,
    unit,
  });
  const postRow =
    qi >= 0
      ? b.observe(txBody, pointer("result", "meta", "postTokenBalances", qi, "uiTokenAmount", "uiAmountString"), {
          key: `${k}.post`,
          label: `${label} vault after the removal (tx postTokenBalances)`,
          unit,
        })
      : b.computed({
          key: `${k}.post`,
          label: `${label} vault after the removal (account absent from postTokenBalances: closed)`,
          unit,
          value: 0,
          derivedFrom: [account],
          formula: "account absent from meta.postTokenBalances → 0",
        });
  const preRaw = pre[pi].uiTokenAmount.amount;
  const postRaw = qi >= 0 ? post[qi].uiTokenAmount.amount : "0";
  const decimals = pre[pi].uiTokenAmount.decimals;
  const removed = b.computed({
    key: side === "quote" ? "quoteRemoved" : "baseRemoved",
    label: `${label} removed from the vault in this tx`,
    unit,
    value: rawDiffUi(preRaw, postRaw, decimals),
    derivedFrom: [preRow, postRow],
    formula: `${preRow?.id} - ${postRow?.id} (exact, from raw amounts)`,
  });
  const preN = Number(preRaw);
  const share = b.computed({
    key: side === "quote" ? "sharePct" : "baseSharePct",
    label: `Share of the pre-event ${label.toLowerCase()} vault removed`,
    unit: "pct",
    value: preN > 0 ? 100 * (1 - Number(postRaw) / preN) : null,
    derivedFrom: [preRow, postRow],
    formula: `100 * (1 - ${postRow?.id} / ${preRow?.id})`,
  });
  return { preRow, postRow, removed, share };
}

/** Instruction pointer where `program` is invoked (top level first, then inner). */
function programPointer(txBody: StoredBody, program: string): string | null {
  const top = resolvePointer(txBody.body, pointer("result", "transaction", "message", "instructions")).value;
  if (Array.isArray(top)) {
    const i = top.findIndex((x: { programId?: string }) => x?.programId === program);
    if (i >= 0) return pointer("result", "transaction", "message", "instructions", i, "programId");
  }
  const inner = resolvePointer(txBody.body, pointer("result", "meta", "innerInstructions")).value;
  if (Array.isArray(inner)) {
    for (let j = 0; j < inner.length; j++) {
      const ins = (inner[j] as { instructions?: Array<{ programId?: string }> })?.instructions ?? [];
      const k = ins.findIndex((x) => x?.programId === program);
      if (k >= 0) return pointer("result", "meta", "innerInstructions", j, "instructions", k, "programId");
    }
  }
  return null;
}

function signerPointer(txBody: StoredBody, signer: string): string | null {
  const keys = resolvePointer(txBody.body, pointer("result", "transaction", "message", "accountKeys")).value;
  if (!Array.isArray(keys)) return null;
  const i = keys.findIndex((k: { pubkey?: string; signer?: boolean }) => k?.pubkey === signer && k?.signer === true);
  return i >= 0 ? pointer("result", "transaction", "message", "accountKeys", i, "pubkey") : null;
}

function quoteUnit(q: QuoteSymbol): EvidenceUnit {
  return q === "USDC" ? "USDC" : "SOL";
}

/**
 * Builds the evidence pack for one VERIFIED removal. Every value is read from the stored bodies; nothing
 * numeric is taken from the caller's parsed objects, which only tell us where to look.
 */
export function buildRemovalPack(input: RemovalEvidenceInput): EvidencePack {
  const { event, eventBody, verification: v, txBody } = input;
  const b = new PackBuilder(event.txSig, input.createdAt);
  const qUnit = quoteUnit(v.quoteSymbol);
  const qLabel = v.quoteSymbol;
  const ev = (field: string) => joinPointer(event.jsonPointer, field);

  /* ---- pool identity ---- */
  const attrs = input.poolNow ? (input.poolNow.attrsPointer ?? "/data/attributes") : null;
  const poolAddr =
    (input.poolNow && attrs && b.observe(input.poolNow.body, joinPointer(attrs, "address"), { key: "pool.address", label: "Pool address", unit: "address" })) ||
    b.observeRequest(eventBody, event.pool, { key: "pool.address", label: "Pool address (in the liquidity_events request path)", unit: "address" });
  if (input.poolNow && attrs) b.observe(input.poolNow.body, joinPointer(attrs, "name"), { key: "pool.name", label: "Pool name (CoinGecko)", unit: "text" });
  if (input.pool?.dex)
    b.computed({ key: "pool.dex", label: "DEX (from the program invoked)", unit: "text", value: input.pool.dex, derivedFrom: [poolAddr], formula: "pool dex id" });

  /* ---- CoinGecko event ---- */
  b.observe(eventBody, ev("tx_hash"), { key: "event.txSig", label: "Removal transaction signature", unit: "signature" });
  const txFrom = b.observe(eventBody, ev("tx_from_address"), { key: "event.txFrom", label: "Remover (tx_from_address)", unit: "address" });
  const evTs = b.observe(eventBody, ev("block_timestamp"), { key: "event.blockTimestamp", label: "Event block time (CoinGecko)", unit: "iso" });
  b.observe(eventBody, ev("quote_token_amount"), { key: "event.quoteAmount", label: `Quote amount removed (CoinGecko, ${qLabel})`, unit: qUnit });
  b.observe(eventBody, ev("base_token_amount"), { key: "event.baseAmount", label: "Base amount removed (CoinGecko)", unit: "token" });
  const qPrice = b.observe(eventBody, ev("quote_token_price_in_usd"), { key: "event.quotePriceUsd", label: `${qLabel} price at the event (CoinGecko)`, unit: "USD" });
  b.observe(eventBody, ev("base_token_price_in_usd"), { key: "event.basePriceUsd", label: "Base token price at the event (CoinGecko)", unit: "USD" });
  const vol = b.observe(eventBody, ev("volume_in_usd"), { key: "event.volumeUsd", label: "Event volume_in_usd (CoinGecko)", unit: "USD" });

  /* ---- several events in this tx: per-event rows and their sums (what the vault delta is compared with) ---- */
  const group = (input.sameTxEvents ?? []).filter((g) => g.event.txSig === event.txSig && g.event.pool === event.pool);
  if (group.length > 1) {
    const sums: Array<[string, string, string, EvidenceUnit]> = [
      ["volume_in_usd", "event.volumeUsdTx", "volume_in_usd summed over this tx's events (CoinGecko)", "USD"],
      ["quote_token_amount", "event.quoteAmountTx", `Quote amount removed, summed over this tx's events (CoinGecko, ${qLabel})`, qUnit],
      ["base_token_amount", "event.baseAmountTx", "Base amount removed, summed over this tx's events (CoinGecko)", "token"],
    ];
    for (const [field, key, label, unit] of sums) {
      const rows: EvidenceRow[] = [];
      group.forEach((g, n) => {
        const body = g.event.id === event.id ? eventBody : g.body;
        const r = body ? b.observe(body, joinPointer(g.event.jsonPointer, field), { key: `${key}.${n}`, label: `${label}: event ${n + 1} of ${group.length}`, unit }) : null;
        if (r) rows.push(r);
      });
      // A sum only when every event's value was read from a stored body.
      if (rows.length === group.length && rows.every((r) => typeof r.value === "number")) {
        b.computed({ key, label, unit, value: rows.reduce((s, r) => s + (r.value as number), 0), derivedFrom: rows, formula: rows.map((r) => r.id).join(" + ") });
      }
    }
  }

  /* ---- Solana transaction ---- */
  const sp = v.signer ? signerPointer(txBody, v.signer) : null;
  const signer = sp ? b.observe(txBody, sp, { key: "tx.signer", label: "Transaction signer", unit: "address" }) : null;
  const pp = v.program ? programPointer(txBody, v.program) : null;
  const program = pp ? b.observe(txBody, pp, { key: "tx.program", label: "Pool program invoked", unit: "address" }) : null;
  const slot = b.observe(txBody, pointer("result", "slot"), { key: "tx.slot", label: "Transaction slot", unit: "slot" });
  const blockTime = b.observe(txBody, pointer("result", "blockTime"), { key: "tx.blockTime", label: "Transaction block time", unit: "unix-s" });
  const errRow = b.observe(txBody, pointer("result", "meta", "err"), { key: "tx.err", label: "Transaction error (null = success)", unit: "text", parse: "as-is" });

  const quote = v.quoteVault ? vaultRows(b, txBody, "quote", v.quoteVault.accountIndex, qUnit, qLabel) : null;
  const base = v.baseVault ? vaultRows(b, txBody, "base", v.baseVault.accountIndex, "token", "Base token") : null;

  if (blockTime && evTs && typeof blockTime.value === "number" && typeof evTs.value === "string") {
    b.computed({
      key: "tx.blockTimeDeltaSec",
      label: "Transaction block time minus CoinGecko block_timestamp",
      unit: "seconds",
      value: blockTime.value - Date.parse(evTs.value) / 1000,
      derivedFrom: [blockTime, evTs],
      formula: `${blockTime.id} - unix(${evTs.id})`,
    });
  }

  b.computed({
    key: "verification.status",
    label: "Verification against the Solana transaction",
    unit: "text",
    value: v.status,
    derivedFrom: [signer, txFrom, program, errRow, slot, blockTime, quote?.preRow, quote?.postRow, base?.preRow, base?.postRow],
    formula: "signer = tx_from_address; pool program invoked; meta.err null; vault deltas match event amounts; block time within tolerance",
  });

  /* ---- USD conversion and dispute ---- */
  const qRemoved = quote?.removed ?? null;
  const qUsd =
    qRemoved && qPrice && typeof qRemoved.value === "number" && typeof qPrice.value === "number"
      ? b.computed({
          key: "quoteRemovedUsd",
          label: `${qLabel} removed, in USD at the event's ${qLabel} price`,
          unit: "USD",
          value: qRemoved.value * qPrice.value,
          derivedFrom: [qRemoved, qPrice],
          formula: `${qRemoved.id} * ${qPrice.id}`,
        })
      : null;
  if (qUsd && vol && typeof qUsd.value === "number" && qUsd.value > 0 && typeof vol.value === "number") {
    b.computed({
      key: "disputeRatio",
      label: "CoinGecko volume_in_usd divided by twice the chain-derived quote side in USD",
      unit: "ratio",
      value: vol.value / (2 * qUsd.value),
      derivedFrom: [vol, qUsd],
      formula: `${vol.id} / (2 * ${qUsd.id})`,
    });
  }

  /* ---- LP context ---- */
  if (v.lp && v.lp.kind === "lp-mint" && v.lp.mint && v.signer) {
    const pre = txBalances(txBody, "preTokenBalances");
    const post = txBalances(txBody, "postTokenBalances");
    const pi = pre.findIndex((x) => x.mint === v.lp!.mint && x.owner === v.signer);
    if (pi >= 0) {
      const acct = pre[pi].accountIndex;
      const qi = post.findIndex((x) => x.accountIndex === acct);
      const lpPre = b.observe(txBody, pointer("result", "meta", "preTokenBalances", pi, "uiTokenAmount", "uiAmountString"), {
        key: "lp.removerPre",
        label: "Remover's LP tokens before the tx",
        unit: "lp-token",
      });
      const lpPost =
        qi >= 0
          ? b.observe(txBody, pointer("result", "meta", "postTokenBalances", qi, "uiTokenAmount", "uiAmountString"), {
              key: "lp.removerPost",
              label: "Remover's LP tokens after the tx",
              unit: "lp-token",
            })
          : b.computed({ key: "lp.removerPost", label: "Remover's LP tokens after the tx (account closed)", unit: "lp-token", value: 0, derivedFrom: [lpPre], formula: "account absent from meta.postTokenBalances → 0" });
      const burned = b.computed({
        key: "lp.burned",
        label: "LP tokens burned by the remover in this tx",
        unit: "lp-token",
        value: rawDiffUi(pre[pi].uiTokenAmount.amount, qi >= 0 ? post[qi].uiTokenAmount.amount : "0", pre[pi].uiTokenAmount.decimals),
        derivedFrom: [lpPre, lpPost],
        formula: `${lpPre?.id} - ${lpPost?.id}`,
      });
      if (input.lpSupplyNow) {
        const supply = b.observe(input.lpSupplyNow, pointer("result", "value", "uiAmountString"), { key: "lp.supplyNow", label: "LP mint supply now", unit: "lp-token" });
        if (supply && typeof supply.value === "number" && typeof burned.value === "number" && supply.value + burned.value > 0) {
          b.computed({
            key: "lp.removerSharePct",
            label: "Remover's burned LP as a share of LP supply (supply now + burned)",
            unit: "pct",
            value: (100 * burned.value) / (supply.value + burned.value),
            derivedFrom: [burned, supply],
            formula: `100 * ${burned.id} / (${supply.id} + ${burned.id})`,
          });
        }
      }
    }
  } else if (v.lp && v.lp.kind === "position-nft") {
    b.computed({ key: "lp.kind", label: "LP form (DAMM v2 has no LP mint)", unit: "text", value: "position NFT closed", derivedFrom: [program], formula: "DAMM v2 position NFT closed in the tx" });
  }

  /* ---- pool now: reported vs onchain ---- */
  if (input.poolNow && attrs) {
    const pb = input.poolNow.body;
    b.observe(pb, joinPointer(attrs, "reserve_in_usd"), { key: "pool.reportedReserveUsd", label: "Reported reserve now (CoinGecko reserve_in_usd)", unit: "USD" });
    b.observe(pb, joinPointer(attrs, "base_token_price_usd"), { key: "pool.priceUsd", label: "Base token price now (CoinGecko)", unit: "USD" });
    b.observe(pb, joinPointer(attrs, "locked_liquidity_percentage"), { key: "pool.lockedLiquidityPct", label: "Reported locked liquidity (CoinGecko)", unit: "pct" });
    b.observe(pb, joinPointer(attrs, "quote_token_price_usd"), { key: "pool.quotePriceUsd", label: `${qLabel} price now (CoinGecko)`, unit: "USD" });
  }
  if (input.quoteVaultNow) {
    const now = b.observe(input.quoteVaultNow, pointer("result", "value", "uiAmountString"), { key: "quoteVault.now", label: `${qLabel} vault balance now (onchain)`, unit: qUnit });
    const px = b.get("pool.quotePriceUsd");
    if (now && px && typeof now.value === "number" && typeof px.value === "number") {
      b.computed({ key: "quoteVault.nowUsd", label: `${qLabel} vault now, in USD at CoinGecko's ${qLabel} price now`, unit: "USD", value: now.value * px.value, derivedFrom: [now, px], formula: `${now.id} * ${px.id}` });
    }
  }
  if (input.baseVaultNow) {
    b.observe(input.baseVaultNow, pointer("result", "value", "uiAmountString"), { key: "baseVault.now", label: "Base vault balance now (onchain)", unit: "token" });
  }

  /* ---- price before / after (OHLCV minute, aggregate 5; candles only where trades happened) ---- */
  if (input.ohlcv && evTs && typeof evTs.value === "string") {
    const list = resolvePointer(input.ohlcv.body, "/data/attributes/ohlcv_list").value;
    const t = Date.parse(evTs.value) / 1000;
    if (Array.isArray(list)) {
      const rows = list as Array<[number, number, number, number, number, number]>;
      // Before: newest candle that ENDED at or before the event. After: oldest candle that STARTED after it.
      let bi = -1;
      let ai = -1;
      for (let i = 0; i < rows.length; i++) {
        const ts = rows[i][0];
        if (ts + 300 <= t && (bi < 0 || ts > rows[bi][0])) bi = i;
        if (ts > t && (ai < 0 || ts < rows[ai][0])) ai = i;
      }
      const ptr = (i: number, j: number) => pointer("data", "attributes", "ohlcv_list", i, j);
      const before = bi >= 0 ? b.observe(input.ohlcv, ptr(bi, 4), { key: "price.before", label: "Base price before: close of the last 5-min candle ending before the event", unit: "USD" }) : null;
      if (bi >= 0) b.observe(input.ohlcv, ptr(bi, 0), { key: "price.beforeAt", label: "Start of that candle", unit: "unix-s" });
      const after = ai >= 0 ? b.observe(input.ohlcv, ptr(ai, 4), { key: "price.after", label: "Base price after: close of the first 5-min candle starting after the event", unit: "USD" }) : null;
      if (ai >= 0) b.observe(input.ohlcv, ptr(ai, 0), { key: "price.afterAt", label: "Start of that candle", unit: "unix-s" });
      if (before && after && typeof before.value === "number" && typeof after.value === "number" && before.value > 0) {
        b.computed({ key: "price.changePct", label: "Base price change across the removal", unit: "pct", value: 100 * (after.value / before.value - 1), derivedFrom: [before, after], formula: `100 * (${after.id} / ${before.id} - 1)` });
      }
    }
  }

  /* ---- remover activity (R4) ---- */
  const ra = input.removerActivity;
  if (ra) {
    const status = b.computed({
      key: "remover.activity",
      label: "Did the remover sell the base token after removing",
      unit: "text",
      value: ra.status === "not_sold" ? "no sale found" : ra.status,
      derivedFrom: ra.provenance.map((p) => `${p.request.method}:${p.bodySha256.slice(0, 16)}`),
      formula: `R4 check over ${ra.source ?? "no source"} within ${ra.windowMin} min after the removal`,
    });
    b.computed({ key: "remover.windowMin", label: "R4 window (minutes after the removal)", unit: "count", value: ra.windowMin, derivedFrom: [], formula: "policy rules.R4.windowMin" });
    if (ra.source) b.computed({ key: "remover.source", label: "Source used for the remover check", unit: "text", value: ra.source, derivedFrom: [status], formula: "first source covering the window" });
    if (ra.status === "n/a" && ra.reason) b.computed({ key: "remover.reason", label: "Why the remover check is n/a", unit: "text", value: ra.reason, derivedFrom: [status], formula: "n/a reason" });
    if (ra.status === "sold") {
      b.computed({ key: "remover.soldBaseAmount", label: "Base tokens the remover sold in the window", unit: "token", value: ra.sells.reduce((s, x) => s + x.baseSold, 0), derivedFrom: [status], formula: "sum of sells[].baseSold" });
      if (ra.firstSellAt) b.computed({ key: "remover.firstSellAt", label: "First sale after the removal", unit: "iso", value: ra.firstSellAt, derivedFrom: [status], formula: "min(sells[].at)" });
    }
  }

  /* ---- context (Day 1: never a decision input in v1) ---- */
  const origin = input.pool?.origin;
  if (origin) {
    b.computed({ key: "pool.origin", label: "Pool origin (context only)", unit: "text", value: origin.kind, derivedFrom: [poolAddr], formula: "creator read from the pool account" });
    if (origin.creator && txFrom && typeof txFrom.value === "string") {
      b.computed({ key: "remover.isPoolCreator", label: "Remover is the pool creator (context only)", unit: "bool", value: origin.creator === txFrom.value, derivedFrom: [txFrom, poolAddr], formula: `${txFrom.id} = pool creator` });
    }
  }

  return b.build();
}

/* ======================================================================
 * Rows added after decide(): severity, rules, case aggregates
 * ==================================================================== */

/** Adds the finding's severity, rules and flags as computed rows (inputs = the hits' evidence ids). */
export function withFindingRows(pack: EvidencePack, finding: Finding): EvidencePack {
  const b = new PackBuilder(pack.id, pack.createdAt, pack);
  const inputs = finding.evidenceIds.filter((id) => pack.rows.some((r) => r.id === id));
  const rules = finding.rulesFired.filter((r) => r !== "V");
  b.computed({
    key: "finding.severity",
    label: "Severity (policy table)",
    unit: "text",
    value: finding.severity,
    derivedFrom: inputs,
    formula: `policy ${finding.policyVersion}: base from trigger rule, then raises/lowers`,
  });
  b.computed({
    key: "finding.rules",
    label: "Rules fired",
    unit: "text",
    value: rules.length ? rules.map((r) => `${r} ${RULE_NAMES[r]}`).join(", ") : null,
    derivedFrom: inputs,
    formula: `policy ${finding.policyVersion}`,
  });
  b.computed({ key: "finding.disputed", label: "CoinGecko and chain amounts disagree (D0)", unit: "bool", value: finding.disputed, derivedFrom: inputs, formula: "rule D0" });
  b.computed({ key: "finding.backfilled", label: "Found by the 24h backfill on first scan of this pool", unit: "bool", value: finding.backfilled, derivedFrom: [], formula: "first scan of the pool" });
  if (finding.caseTransition) {
    b.computed({ key: "case.state", label: "Case state after this finding", unit: "text", value: finding.caseTransition.to, derivedFrom: inputs, formula: "case lifecycle" });
  }
  return b.build();
}

/**
 * Adds case aggregates over the window ending at `now`: removal count, total quote USD, cumulative share
 * (sum of removed / first pre-event vault in the window) and refill share over the case's current episode
 * (the same window decide()'s R5 uses).
 *
 * Receipt: pass `snapshot` (the case frozen at this time, e.g. evidence/{sig}/case.json holding `{ case }`, and
 * its hash) so the rows keep reproducing after state/cases.json moves on. Without it the rows point into the
 * mutable state/cases.json (bodySha256 null).
 */
export function withCaseRows(
  pack: EvidencePack,
  c: Case,
  opts: {
    now: Iso;
    windowHours: number;
    snapshot?: { ref: string; sha256: string; pointerBase: string } | null;
    /** Unit of the pool's quote side (refill amounts). Default SOL. */
    quoteUnit?: "SOL" | "USDC";
  },
): EvidencePack {
  const b = new PackBuilder(pack.id, pack.createdAt, pack);
  const ref = opts.snapshot?.ref ?? "state/cases.json";
  // The window ends at the run's "now" (its start) or at the case's newest removal, whichever is later: a run
  // reads pools after it starts, so the removal it just added can be later than "now" and must be counted.
  const nowMs = Math.max(Date.parse(opts.now), ...c.removals.map((r) => Date.parse(r.at)).filter(Number.isFinite));
  const from = nowMs - opts.windowHours * 3600_000;
  const inWin = c.removals.filter((r) => {
    const t = Date.parse(r.at);
    return t >= from && t <= nowMs;
  });
  const ptr = opts.snapshot ? opts.snapshot.pointerBase : pointer(c.id);
  // Rows decide() already put in the pack (same keys) win: they are the decision inputs.
  const add = (spec: Omit<ComputeSpec, "bodyRef" | "fetchedAt">) =>
    b.get(spec.key) ?? b.computed({ ...spec, bodyRef: ref, fetchedAt: opts.now, bodySha256: opts.snapshot?.sha256 ?? null });
  add({ key: "case.id", label: "Case id", unit: "text", value: c.id, derivedFrom: [], formula: "sha256(pool:remover), first 16 hex", jsonPointer: joinPointer(ptr, "id") });
  add({ key: "case.remover", label: "Remover", unit: "address", value: c.remover, derivedFrom: [], formula: "case remover", jsonPointer: joinPointer(ptr, "remover") });
  add({ key: "case.state", label: "Case state", unit: "text", value: c.state, derivedFrom: [], formula: "case lifecycle", jsonPointer: joinPointer(ptr, "state") });
  add({ key: "case.windowHours", label: "Case window (hours)", unit: "count", value: opts.windowHours, derivedFrom: [], formula: "policy window" });
  add({ key: "case.removalCount24h", label: "Removals by this address from this pool in the window", unit: "count", value: inWin.length, derivedFrom: [], formula: "count of case.removals in window (ending at the later of the run start and the newest removal)", jsonPointer: joinPointer(ptr, "removals") });
  const usd = inWin.every((r) => r.quoteRemovedUsd !== null) ? inWin.reduce((s, r) => s + (r.quoteRemovedUsd ?? 0), 0) : null;
  add({ key: "case.totalQuoteRemovedUsd24h", label: "Quote side removed in the window, USD", unit: "USD", value: usd, derivedFrom: [], formula: "sum of case.removals[].quoteRemovedUsd in window (ending at the later of the run start and the newest removal)", jsonPointer: joinPointer(ptr, "removals") });
  const shares = inWin.map((r) => r.sharePct);
  add({
    key: "case.cumulativeSharePct",
    label: "Compounded share of the quote vault removed by this address in the window",
    unit: "pct",
    value: shares.length && shares.every((x) => x !== null) ? 100 * (1 - shares.reduce((p: number, x) => p * (1 - Math.min(100, Math.max(0, x as number)) / 100), 1)) : null,
    derivedFrom: [],
    formula: "100 * (1 - product(1 - removals[].sharePct / 100)) over the window (ending at the later of the run start and the newest removal)",
    jsonPointer: joinPointer(ptr, "removals"),
  });
  // Refills over the case's current episode, as decide()'s R5: removals at/after episodeStartAt, adds after it.
  const start = c.episodeStartAt ? Date.parse(c.episodeStartAt) : -Infinity;
  const epRefills = c.refills.filter((r) => Date.parse(r.at) > start);
  if (epRefills.length) {
    const added = epRefills.reduce((s, r) => s + r.quoteAdded, 0);
    const addedRow = add({
      key: "refill.quoteAdded",
      label: "Quote side added to the pool (by any address) since the case episode began (CoinGecko add events)",
      unit: opts.quoteUnit ?? "SOL",
      value: added,
      derivedFrom: [],
      formula: "sum of case.refills[].quoteAdded after case.episodeStartAt",
      jsonPointer: joinPointer(ptr, "refills"),
    });
    const totalRemoved = c.removals.filter((r) => Date.parse(r.at) >= start).reduce((s, r) => s + r.quoteRemoved, 0);
    add({
      key: "refill.sharePct",
      label: "Share of the episode's removed quote side added back",
      unit: "pct",
      value: totalRemoved > 0 ? (100 * added) / totalRemoved : null,
      derivedFrom: [addedRow],
      formula: `100 * ${addedRow.id} / sum(case.removals[].quoteRemoved at or after case.episodeStartAt)`,
    });
  }
  return b.build();
}

/* ======================================================================
 * Digest and run-summary packs
 * ==================================================================== */

export interface DigestAlertInput {
  id: string;
  severity: string | null;
  disputed: boolean;
  evidence: EvidencePack;
}

/**
 * Pack for the daily digest. Counts are Tripwire computations over the alert files (receipt: alerts/{sig}.json);
 * per-alert values are copied from each alert's own pack with their receipts.
 */
export function buildDigestPack(opts: { id: string; createdAt: Iso; windowStart: Iso; windowEnd: Iso; alerts: DigestAlertInput[]; runs?: Array<Pick<RunFile, "slot" | "status">>; top?: number }): EvidencePack {
  const b = new PackBuilder(opts.id, opts.createdAt);
  const alertIds = opts.alerts.map((a) => `alert:${a.id}`);
  b.computed({ key: "digest.windowStart", label: "Digest window start", unit: "iso", value: opts.windowStart, derivedFrom: [], formula: "digest window" });
  b.computed({ key: "digest.windowEnd", label: "Digest window end", unit: "iso", value: opts.windowEnd, derivedFrom: [], formula: "digest window" });
  b.computed({ key: "digest.alertCount", label: "Alerts in the window", unit: "count", value: opts.alerts.length, derivedFrom: alertIds, formula: "count of alerts/*.json in window" });
  for (const sev of ["CRITICAL", "WARNING", "NOTICE"] as const) {
    const n = opts.alerts.filter((a) => a.severity === sev).length;
    b.computed({ key: `digest.${sev.toLowerCase()}Count`, label: `${sev} alerts`, unit: "count", value: n, derivedFrom: alertIds, formula: `count with severity ${sev}` });
  }
  b.computed({ key: "digest.disputedCount", label: "Alerts marked disputed", unit: "count", value: opts.alerts.filter((a) => a.disputed).length, derivedFrom: alertIds, formula: "count with disputed = true" });
  if (opts.runs) {
    b.computed({ key: "digest.runCount", label: "Runs in the window", unit: "count", value: opts.runs.length, derivedFrom: opts.runs.map((r) => `run:${r.slot}`), formula: "count of runs/*.json in window" });
    b.computed({ key: "digest.runOkCount", label: "Runs with status OK", unit: "count", value: opts.runs.filter((r) => r.status === "OK").length, derivedFrom: opts.runs.map((r) => `run:${r.slot}`), formula: "count with status OK" });
  }
  const rank = (s: string | null) => (s === "CRITICAL" ? 3 : s === "WARNING" ? 2 : s === "NOTICE" ? 1 : 0);
  const shareOf = (p: EvidencePack) => {
    const v = rowByKey(p, "sharePct")?.value;
    return typeof v === "number" ? v : -1;
  };
  const top = [...opts.alerts].sort((a, z) => rank(z.severity) - rank(a.severity) || shareOf(z.evidence) - shareOf(a.evidence) || a.id.localeCompare(z.id)).slice(0, opts.top ?? 5);
  top.forEach((a, i) => {
    for (const k of ["pool.name", "pool.address", "sharePct", "quoteRemoved", "quoteRemovedUsd", "finding.severity", "event.blockTimestamp"]) {
      const r = rowByKey(a.evidence, k);
      if (r) b.importRow(r, a.evidence.id, { key: `alerts.${i}.${k}` });
    }
  });
  return b.build();
}

/** Pack for a run summary: values read from the run file itself (receipt: runs/YYYY-MM-DD/HHMM.json). */
export function buildRunPack(run: RunFile, runRef: string): EvidencePack {
  const b = new PackBuilder(`run-${run.slot}`, run.finishedAt);
  const c = (key: string, label: string, unit: EvidenceUnit, value: number | string | null, ptr: string, formula = "read from the run file") =>
    b.computed({ key, label, unit, value, derivedFrom: [], formula, bodyRef: runRef, jsonPointer: ptr, fetchedAt: run.finishedAt });
  c("run.slot", "Scheduled slot (UTC)", "text", run.slot, "/slot");
  c("run.status", "Run status", "text", run.status, "/status");
  c("run.durationSec", "Run duration", "seconds", Math.round(run.durationMs / 1000), "/durationMs", "durationMs / 1000");
  c("run.universeSize", "Pools in the universe", "count", run.pools.universeSize, "/pools/universeSize");
  c("run.poolsScanned", "Pools scanned", "count", run.pools.scanned, "/pools/scanned");
  c("run.poolsSkipped", "Pools skipped", "count", run.pools.skipped.length, "/pools/skipped", "length of pools.skipped");
  c("run.findings", "Findings", "count", run.findings.length, "/findings", "length of findings");
  c("run.alerts", "Alerts", "count", run.alerts.length, "/alerts", "length of alerts");
  c("run.unverified", "Unverified removals", "count", run.unverified.length, "/unverified", "length of unverified");
  c("run.pending", "Pending verifications", "count", run.pending.length, "/pending", "length of pending");
  c("run.cgCalls", "CoinGecko calls", "count", run.calls.coingecko.total, "/calls/coingecko/total");
  c("run.rpcCalls", "Solana RPC calls", "count", run.calls.rpc.total, "/calls/rpc/total");
  c("run.errors", "Errors", "count", run.errors.length, "/errors", "length of errors");
  c("run.hash", "Run hash", "text", run.hash, "/hash");
  c("run.anchorStatus", "Anchor status", "text", run.anchor.status, "/anchor/status");
  if (run.memoSig) c("run.memoSig", "Memo signature", "signature", run.memoSig, "/memoSig");
  return b.build();
}
