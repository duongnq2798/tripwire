/**
 * What every surface needs from one alert file: its receipts by meaning, and its tripline event.
 * Pure (no data access): pass an AlertFile loaded with getAlert().
 */
import type { AlertFile, Dex } from "../../agent/types";
import type { TripEvent } from "@/components/tripline-geometry";
import { findRow, fromEvidence, type Receipt } from "./receipts";

export const DEX_LABEL: Record<Dex, string> = { pumpswap: "PumpSwap", "meteora-damm-v2": "Meteora DAMM v2" };

export interface AlertView {
  id: string;
  alert: AlertFile;
  /** Untrusted (CoinGecko) pool name: the pack's pool.name row, else the alert's pool metadata name. Render with <UntrustedText>. */
  poolName: string | null;
  share: Receipt | null;
  quoteRemoved: Receipt | null;
  quoteRemovedUsd: Receipt | null;
  eventAt: Receipt | null;
  verification: Receipt | null;
  disputeRatio: Receipt | null;
  quoteVaultPre: Receipt | null;
  quoteVaultPost: Receipt | null;
  quoteVaultNow: Receipt | null;
  reportedReserveUsd: Receipt | null;
  remover: Receipt | null;
  eventMs: number;
  event: TripEvent;
}

export function alertView(a: AlertFile): AlertView {
  const p = a.evidence;
  const share = fromEvidence(p, "sharePct");
  const ratio = fromEvidence(p, "disputeRatio");
  const name = findRow(p, "pool.name");
  const sharePct = typeof share?.value === "number" ? share.value : a.verification?.sharePct ?? null;
  const eventMs = Date.parse(a.event.blockTimestamp);
  const ghost = a.disputed && sharePct != null && typeof ratio?.value === "number" ? Math.min(100, sharePct * ratio.value) : null;
  return {
    id: a.id,
    alert: a,
    poolName: typeof name?.value === "string" && name.value.trim() ? name.value : a.pool.name?.trim() ? a.pool.name : null,
    share,
    quoteRemoved: fromEvidence(p, "quoteRemoved"),
    quoteRemovedUsd: fromEvidence(p, "quoteRemovedUsd"),
    eventAt: fromEvidence(p, "event.blockTimestamp"),
    verification: fromEvidence(p, "verification.status"),
    disputeRatio: ratio,
    quoteVaultPre: fromEvidence(p, "quoteVault.pre"),
    quoteVaultPost: fromEvidence(p, "quoteVault.post"),
    quoteVaultNow: fromEvidence(p, a.poolNow?.quoteVaultNowEvidenceId ?? "quoteVault.now"),
    reportedReserveUsd: fromEvidence(p, a.poolNow?.reportedReserveUsdEvidenceId ?? "pool.reportedReserveUsd"),
    remover: fromEvidence(p, "event.txFrom"),
    eventMs,
    event: {
      id: a.id,
      atMs: eventMs,
      sharePct,
      kind: "remove",
      severity: a.severity,
      backfilled: a.backfilled,
      disputed: a.disputed,
      ghostSharePct: ghost,
    },
  };
}
