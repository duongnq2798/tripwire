/**
 * GET /check/mints.json: every alert in the archive, grouped by coin (mint), written once at build time.
 * The archived /check page looks a coin up in this file in the browser. Rows come from index/alerts.json:
 * [alert id, removal time (CoinGecko block_timestamp), severity, dex, quote symbol, share of the pot in %,
 * 1 when the archive keeps the alert's page (else the record is read on GitHub)].
 */
import { keptAlerts } from "@/lib/archive";
import { listAlerts } from "@/lib/data";
import { ARCHIVED_AT_MS } from "@/lib/site";

export const dynamic = "force-static";

export async function GET() {
  const { items } = await listAlerts();
  const kept = await keptAlerts();
  const byMint: Record<string, Array<[string, string, string, string, string, number | null, 0 | 1]>> = {};
  for (const a of items) {
    (byMint[a.baseMint] ??= []).push([a.id, a.eventAt, a.severity, a.dex, a.quoteSymbol, a.sharePct, kept.has(a.id) ? 1 : 0]);
  }
  for (const rows of Object.values(byMint)) rows.sort((x, y) => (x[1] < y[1] ? 1 : x[1] > y[1] ? -1 : 0));
  return Response.json({ archivedAt: new Date(ARCHIVED_AT_MS).toISOString(), alerts: items.length, byMint });
}
