/**
 * The coin's price behind the cliff: the closes of the 5-minute candles in the stored CoinGecko OHLCV response
 * that an alert's price rows were read from (the body of price.before, or of price.after). Null when the alert has
 * no such row or the stored body cannot be read: the chart then draws no price line (never a guess).
 * Server only (reads the data source).
 */
import type { AlertFile } from "../../../agent/types";
import { getStoredBody } from "@/lib/data";
import { findRow } from "@/lib/receipts";
import { closesFromOhlcv } from "./cliff-chart";

export async function priceCloses(a: AlertFile): Promise<Array<[number, number]> | null> {
  const row = findRow(a.evidence, "price.before") ?? findRow(a.evidence, "price.after");
  if (!row?.bodyRef) return null;
  const body = await getStoredBody(row.bodyRef).catch(() => null);
  const agg = Number(row.request?.query?.aggregate ?? 5);
  return body ? closesFromOhlcv(body.body, Number.isFinite(agg) && agg > 0 ? agg * 60 : 300) : null;
}
