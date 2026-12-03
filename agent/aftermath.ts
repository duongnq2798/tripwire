/**
 * AFTERMATH (spec section 3, step 7): for alerts that are 1h and 24h old, a separate record
 * aftermath/{sig}-{1h|24h}.json with the vault balances now (RPC), the reported reserve now (CoinGecko
 * pools/multi), the pool price change since before the removal (OHLCV) and liquidity added back (case refills).
 * Alerts are never edited. Each aftermath has its own evidence pack "{sig}-{1h|24h}" with receipts.
 *
 * Budget: one pools/multi call per 30 due alerts plus one OHLCV call per alert; when the CoinGecko budget is
 * short, the record is deferred to the next run (never written half-empty because of the cap).
 */
import { ATTRIBUTION_TEXT } from "./types";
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

export async function runAftermath(i: AftermathInput): Promise<{ written: string[]; deferred: number }> {
  const { store, cg, rpc, now } = i;
  const due = dueAftermath(store.listAlerts(), now, (sig, h) => store.hasAftermath(sig, h));
  if (!due.length) return { written: [], deferred: 0 };
  const batch = due.slice(0, i.maxPerRun);
  let deferred = due.length - batch.length;

  // Reported reserves for every pool in the batch: pools/multi, ≤30 addresses per call.
  const pools = [...new Set(batch.map((d) => d.alert.pool.address))];
  const multi = new Map<Base58, { body: StoredBody; index: number }>();
  if (cg.remaining > batch.length) {
    const outcomes = await cg.poolsMultiAll(pools);
    outcomes.forEach((r, k) => {
      if (r.status !== "OK") {
        i.onError("aftermath", `pools/multi: ${r.status === "SKIPPED" ? "budget cap" : r.reason}`);
        return;
      }
      const sb = i.bodyOf(r.fetched, "pools-multi.json", null);
      (r.fetched.data?.data ?? []).forEach((res, idx) => {
        const addr = (res.attributes as { address?: string })?.address;
        if (addr) multi.set(addr, { body: sb, index: idx });
      });
      void k;
    });
  }

  const written: string[] = [];
  for (const d of batch) {
    const { alert, horizon } = d;
    if (cg.remaining < 2) {
      deferred++;
      continue;
    }
    const packId = `${alert.id}-${horizon}`;
    const dir = `evidence/${packId}`;
    const b = new PackBuilder(packId, now);
    const bodies: StoredBody[] = [];
    const reasons: string[] = [];
    const q = alert.pool.quoteSymbol;
    const qUnit: EvidenceUnit = q === "USDC" ? "USDC" : "SOL";

    // Vault balances now (onchain).
    const vault = async (account: string | undefined, key: string, label: string, unit: EvidenceUnit, file: string) => {
      if (!account) return null;
      const r = await rpc.getTokenAccountBalance(account);
      if (r.status !== "OK") {
        reasons.push(`${key}: ${r.reason}`);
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
    const m = multi.get(alert.pool.address);
    if (m) {
      const sb = { ...m.body, ref: `${dir}/pools-multi.json` };
      bodies.push(sb);
      reserve = b.observe(sb, joinPointer(pointer("data", m.index, "attributes"), "reserve_in_usd"), { key: "pool.reportedReserveUsd", label: "Reported reserve now (CoinGecko reserve_in_usd)", unit: "USD" });
    } else reasons.push("pool.reportedReserveUsd: pools/multi had no row for this pool");

    // Price change: alert's price before the removal → latest candle close now.
    let change = null;
    const r = await cg.ohlcvMinute(alert.pool.address, { aggregate: 5, limit: 100 });
    if (r.status === "OK") {
      const sb = i.bodyOf(r.fetched, `${dir}/ohlcv.json`, null);
      bodies.push(sb);
      const priceNow = b.observe(sb, "/data/attributes/ohlcv_list/0/4", { key: "price.now", label: "Base price now: close of the latest 5-min candle", unit: "USD" });
      b.observe(sb, "/data/attributes/ohlcv_list/0/0", { key: "price.nowAt", label: "Start of that candle", unit: "unix-s" });
      const beforeRow = rowByKey(alert.evidence, "price.before");
      if (priceNow && beforeRow && typeof beforeRow.value === "number" && beforeRow.value > 0 && typeof priceNow.value === "number") {
        const before = b.importRow(beforeRow, alert.evidence.id);
        change = b.computed({
          key: "price.changePct",
          label: "Base price change from before the removal to now",
          unit: "pct",
          value: 100 * (priceNow.value / beforeRow.value - 1),
          derivedFrom: [before, priceNow],
          formula: `100 * (${priceNow.id} / ${before.id} - 1)`,
        });
      } else reasons.push("price.changePct: no price before the removal in the alert, or no candle now");
    } else {
      i.onError("aftermath", `ohlcv: ${r.status === "SKIPPED" ? "budget cap" : r.reason}`, alert.pool.address);
      reasons.push(`price: ${r.status === "SKIPPED" ? "budget cap" : r.reason}`);
    }

    // Liquidity added back since the alert (case refills, CoinGecko add events).
    let refill = null;
    const c = i.cases[alert.caseId];
    const after = (c?.refills ?? []).filter((x) => x.at >= alert.event.blockTimestamp);
    if (c) {
      refill = b.computed({
        key: "refill.quoteAdded",
        label: `${q} added back to the pool by this address since the removal (CoinGecko add events)`,
        unit: qUnit,
        value: after.reduce((s, x) => s + x.quoteAdded, 0),
        derivedFrom: after.map((x) => `add:${x.txSig}`),
        formula: "sum of case.refills[].quoteAdded after the removal",
        bodyRef: "state/cases.json",
        jsonPointer: joinPointer(pointer(c.id), "refills"),
        fetchedAt: now,
      });
    }

    const values = {
      quoteVaultNow: qNow?.id ?? null,
      baseVaultNow: bNow?.id ?? null,
      reportedReserveUsd: reserve?.id ?? null,
      priceChangePct: change?.id ?? null,
      refillQuoteAdded: refill?.id ?? null,
    };
    const got = Object.values(values).filter(Boolean).length;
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
