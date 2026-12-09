/**
 * AFTERMATH (spec section 3, step 7): for alerts that are 1h and 24h old, a separate record
 * aftermath/{sig}-{1h|24h}.json with the vault balances now (RPC), the reported reserve now (CoinGecko
 * pools/multi), the pool price change since before the removal (OHLCV) and liquidity added back (case refills).
 * Alerts are never edited. Each aftermath has its own evidence pack "{sig}-{1h|24h}" with receipts.
 *
 * The 1 h record also reads the remover's trading record (CoinGecko wallet PnL, agent/remover-pnl.ts): one more
 * call, extra rows only; it never changes the record's status.
 *
 * Budget: the batch is sized first to ceil(pools / 30) pools/multi calls plus one OHLCV call per record (and one
 * wallet PnL call per 1 h record); what
 * does not fit is deferred to the next run (never written half-empty because of the cap). Records are
 * write-once, so a transient gap (pools/multi failed, a Solana RPC error, OHLCV failed) also defers the record;
 * "partial" is written only for values that are truly absent (no row for the pool, no trade since the removal),
 * or AFTERMATH_GIVE_UP_MS after the due time, with the failing call named in `reasons`.
 */
import { ATTRIBUTION_TEXT } from "./types";
import { observeRemoverPnl, PNL_PER_PAGE, trimPnlExcept } from "./remover-pnl";
import { toStoredBody } from "./sources/stored";
import { PackBuilder, joinPointer, pointer, rowByKey } from "./evidence";
import type { DataStore } from "./act/store";
import type { CoinGeckoSource } from "./sources/coingecko";
import type { SolanaRpcSource } from "./sources/rpc";
import type { AftermathFile, AlertFile, Base58, Case, EvidenceUnit, Fetched, Iso, SlotId, StoredBody } from "./types";

export const HORIZONS = { "1h": 3600_000, "24h": 24 * 3600_000 } as const;
export type Horizon = keyof typeof HORIZONS;

export interface AftermathInput {
  store: DataStore;
  cg: CoinGeckoSource;
  rpc: SolanaRpcSource;
  now: Iso;
  slot: SlotId;
  /** Cases after this run's decide() (refills). */
  cases: Record<string, Case>;
  maxPerRun: number;
  bodyOf: <T>(f: Fetched<T>, ref: string, trim?: null) => StoredBody;
  onError: (stage: string, message: string, pool?: Base58) => void;
}

/** Alerts whose 1h/24h aftermath is due and not yet written, oldest due first. */
export function dueAftermath(alerts: AlertFile[], now: Iso, has: (sig: string, h: Horizon) => boolean): Array<{ alert: AlertFile; horizon: Horizon; dueAt: Iso }> {
  const nowMs = Date.parse(now);
  const out: Array<{ alert: AlertFile; horizon: Horizon; dueAt: Iso }> = [];
  for (const a of alerts) {
    for (const h of Object.keys(HORIZONS) as Horizon[]) {
      const due = Date.parse(a.createdAt) + HORIZONS[h];
      if (due <= nowMs && !has(a.id, h)) out.push({ alert: a, horizon: h, dueAt: new Date(due).toISOString() });
    }
  }
  return out.sort((x, y) => x.dueAt.localeCompare(y.dueAt) || x.alert.id.localeCompare(y.alert.id));
}

/** A record still incomplete for a transient reason this long after it was due is written as it is. */
export const AFTERMATH_GIVE_UP_MS = 6 * 3600_000;

export async function runAftermath(i: AftermathInput): Promise<{ written: string[]; deferred: number }> {
  const { store, cg, rpc, now } = i;
  const nowMs = Date.parse(now);
  const due = dueAftermath(store.listAlerts(), now, (sig, h) => store.hasAftermath(sig, h));
  if (!due.length) return { written: [], deferred: 0 };

  // Size the batch to the budget first: ceil(pools / 30) pools/multi calls plus one OHLCV call per record.
  const batch = due.slice(0, i.maxPerRun);
  const multiCalls = (b: typeof batch) => Math.ceil(new Set(b.map((d) => d.alert.pool.address)).size / 30);
  const pnlCalls = (b: typeof batch) => b.filter((d) => d.horizon === "1h").length;
  while (batch.length && multiCalls(batch) + batch.length + pnlCalls(batch) > cg.remaining) batch.pop();
  let deferred = due.length - batch.length;
  if (!batch.length) return { written: [], deferred };

  // Reported reserves for every pool in the batch: pools/multi, ≤30 addresses per call.
  const pools = [...new Set(batch.map((d) => d.alert.pool.address))];
  const multi = new Map<Base58, { body: StoredBody; index: number }>();
  let multiComplete = true;
  const outcomes = await cg.poolsMultiAll(pools);
  outcomes.forEach((r) => {
    if (r.status !== "OK") {
      multiComplete = false;
      i.onError("aftermath", `pools/multi: ${r.status === "SKIPPED" ? "budget cap" : r.reason}`);
      return;
    }
    const sb = i.bodyOf(r.fetched, "pools-multi.json", null);
    (r.fetched.data?.data ?? []).forEach((res, idx) => {
      const addr = (res.attributes as { address?: string })?.address;
      if (addr) multi.set(addr, { body: sb, index: idx });
    });
  });

  const written: string[] = [];
  for (const d of batch) {
    const { alert, horizon } = d;
    // Transient gaps (a failed call) defer the record; only after AFTERMATH_GIVE_UP_MS is it written with them.
    const giveUp = nowMs - Date.parse(d.dueAt) > AFTERMATH_GIVE_UP_MS;
    const m = multi.get(alert.pool.address);
    if (!m && !multiComplete && !giveUp) {
      deferred++;
      continue;
    }
    if (cg.remaining < (horizon === "1h" ? 2 : 1)) {
      deferred++;
      continue;
    }
    const packId = `${alert.id}-${horizon}`;
    const dir = `evidence/${packId}`;
    const b = new PackBuilder(packId, now);
    const bodies: StoredBody[] = [];
    const reasons: string[] = [];
    let transient = false;
    const q = alert.pool.quoteSymbol;
    const qUnit: EvidenceUnit = q === "USDC" ? "USDC" : "SOL";

    // Vault balances now (onchain). An RPC error is transient: the record is deferred.
    const vault = async (account: string | undefined, key: string, label: string, unit: EvidenceUnit, file: string) => {
      if (!account) {
        reasons.push(`${key}: vault account unknown in the alert`);
        return null;
      }
      const r = await rpc.getTokenAccountBalance(account);
      if (r.status !== "OK") {
        transient = true;
        reasons.push(`${key}: Solana RPC error (${r.reason})`);
        return null;
      }
      const sb = i.bodyOf(r.fetched, `${dir}/${file}`);
      bodies.push(sb);
      return b.observe(sb, pointer("result", "value", "uiAmountString"), { key, label, unit });
    };
    const qNow = await vault(alert.verification.quoteVault?.account, "quoteVault.now", `${q} vault balance now (onchain)`, qUnit, "quote-vault-now.json");
    const bNow = await vault(alert.verification.baseVault?.account, "baseVault.now", "Base vault balance now (onchain)", "token", "base-vault-now.json");

    // Reported reserve now.
    let reserve = null;
    if (m) {
      const sb = { ...m.body, ref: `${dir}/pools-multi.json` };
      bodies.push(sb);
      reserve = b.observe(sb, joinPointer(pointer("data", m.index, "attributes"), "reserve_in_usd"), { key: "pool.reportedReserveUsd", label: "Reported reserve now (CoinGecko reserve_in_usd)", unit: "USD" });
    } else if (multiComplete) reasons.push("pool.reportedReserveUsd: n/a, the pools/multi response has no row for this pool");
    else reasons.push("pool.reportedReserveUsd: pools/multi call failed");

    // Price change: the alert's price before the removal → close of the newest candle, only when that candle
    // starts at or after the removal (candles exist only where trades happened; after a drain there may be none).
    let change = null;
    const r = await cg.ohlcvMinute(alert.pool.address, { aggregate: 5, limit: 100 });
    if (r.status === "OK") {
      const sb = i.bodyOf(r.fetched, `${dir}/ohlcv.json`, null);
      const removalSec = Date.parse(alert.event.blockTimestamp) / 1000;
      const startAt = resolveNumber(sb.body, "/data/attributes/ohlcv_list/0/0");
      const beforeRow = rowByKey(alert.evidence, "price.before");
      if (startAt === null) reasons.push("price.changePct: n/a, no candle in the OHLCV response");
      else if (startAt < removalSec || startAt > nowMs / 1000) reasons.push("price.changePct: n/a, no trades since the removal (the newest candle starts before it)");
      else {
        bodies.push(sb);
        const priceNow = b.observe(sb, "/data/attributes/ohlcv_list/0/4", { key: "price.now", label: "Base price now: close of the newest 5-min candle after the removal", unit: "USD" });
        const nowAt = b.observe(sb, "/data/attributes/ohlcv_list/0/0", { key: "price.nowAt", label: "Start of that candle", unit: "unix-s" });
        if (priceNow && beforeRow && typeof beforeRow.value === "number" && beforeRow.value > 0 && typeof priceNow.value === "number") {
          const before = b.importRow(beforeRow, alert.evidence.id);
          change = b.computed({
            key: "price.changePct",
            label: "Base price change from before the removal to the newest candle after it",
            unit: "pct",
            value: 100 * (priceNow.value / beforeRow.value - 1),
            derivedFrom: [before, priceNow, nowAt],
            formula: `100 * (${priceNow.id} / ${before.id} - 1)`,
          });
        } else reasons.push("price.changePct: n/a, no price before the removal in the alert");
      }
    } else {
      transient = true;
      i.onError("aftermath", `ohlcv: ${r.status === "SKIPPED" ? "budget cap" : r.reason}`, alert.pool.address);
      reasons.push(`price: ${r.status === "SKIPPED" ? "budget cap" : r.reason}`);
    }

    // The remover's trading record (1 h only). A failed call is transient like the others.
    let remover: NonNullable<AftermathFile["values"]["remover"]> | undefined;
    if (horizon === "1h" && !(transient && !giveUp)) {
      const p = await cg.walletPnl(alert.remover, PNL_PER_PAGE);
      if (p.status === "OK") {
        const sb = toStoredBody(p.fetched, `${dir}/remover-pnl.json`, trimPnlExcept(alert.pool.baseMint));
        bodies.push(sb);
        const got = observeRemoverPnl(b, sb, alert.pool.baseMint);
        remover = got.values;
        reasons.push(...got.reasons);
      } else {
        transient = true;
        i.onError("aftermath", `wallet pnl: ${p.status === "SKIPPED" ? "budget cap" : p.reason}`, alert.pool.address);
        reasons.push(`remover.pnl: ${p.status === "SKIPPED" ? "budget cap" : p.reason}`);
      }
    }

    if (transient && !giveUp) {
      deferred++;
      continue;
    }

    // Liquidity added to the pool since the removal: case refills are CoinGecko add events in this pool by ANY
    // address (decide() does not filter by adder), so the label says so.
    let refill = null;
    const c = i.cases[alert.caseId];
    const after = (c?.refills ?? []).filter((x) => x.at >= alert.event.blockTimestamp);
    if (c) {
      refill = b.computed({
        key: "refill.quoteAdded",
        label: `${q} added to the pool (by any address) since the removal (CoinGecko add events)`,
        unit: qUnit,
        value: after.reduce((s, x) => s + x.quoteAdded, 0),
        derivedFrom: after.map((x) => `add:${x.txSig}`),
        formula: "sum of case.refills[].quoteAdded after the removal",
        bodyRef: "state/cases.json",
        jsonPointer: joinPointer(pointer(c.id), "refills"),
        fetchedAt: now,
      });
    }

    const core = {
      quoteVaultNow: qNow?.id ?? null,
      baseVaultNow: bNow?.id ?? null,
      reportedReserveUsd: reserve?.id ?? null,
      priceChangePct: change?.id ?? null,
      refillQuoteAdded: refill?.id ?? null,
    };
    const got = Object.values(core).filter(Boolean).length;
    const values: AftermathFile["values"] = remover ? { ...core, remover } : core;
    if (transient) reasons.push(`written ${Math.round((nowMs - Date.parse(d.dueAt)) / 3600_000)}h after it was due with a call still failing`);
    const pack = b.build();
    const file: AftermathFile = {
      schema: "tripwire.aftermath.v1",
      alertId: alert.id,
      horizon,
      dueAt: d.dueAt,
      observedAt: now,
      slot: i.slot,
      status: got === 5 ? "ok" : got === 0 ? "n/a" : "partial",
      reasons,
      values,
      refills: [],
      evidence: pack,
      attribution: ATTRIBUTION_TEXT,
    };
    store.writeEvidence(pack, bodies);
    store.writeAftermath(file);
    written.push(`aftermath/${alert.id}-${horizon}.json`);
  }
  return { written, deferred };
}

function resolveNumber(doc: unknown, ptr: string): number | null {
  let cur: unknown = doc;
  for (const tok of ptr.slice(1).split("/")) {
    if (cur === null || typeof cur !== "object") return null;
    cur = Array.isArray(cur) ? cur[Number(tok)] : (cur as Record<string, unknown>)[tok];
  }
  const n = typeof cur === "string" ? Number(cur) : cur;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}
