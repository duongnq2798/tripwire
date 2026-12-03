/**
 * Daily digest: written once per UTC day (the first run of the day), covering the 24h before that run.
 * The template text always exists; DeepSeek may rephrase it under the number lock (agent/render/narrator.ts),
 * falling back to the template on any violation. Stored at digests/YYYY-MM-DD.json.
 */
import { ATTRIBUTION_TEXT } from "./types";
import { buildDigestPack } from "./evidence";
import { narrate } from "./render/narrator";
import { dailyDigest, render } from "./render/templates";
import type { DataStore } from "./act/store";
import type { DigestFile, Iso, SlotId } from "./types";

export function digestRef(day: string): string {
  return `digests/${day}.json`;
}

export async function maybeWriteDigest(o: {
  store: DataStore;
  now: Iso;
  slot: SlotId;
  narrator: { apiKey: string; baseUrl?: string; model?: string } | null;
}): Promise<{ ref: string; file: DigestFile } | null> {
  const { store, now } = o;
  const day = now.slice(0, 10);
  const ref = digestRef(day);
  if (store.exists(ref)) return null;
  const endMs = Date.parse(now);
  const windowStart = new Date(endMs - 24 * 3600_000).toISOString();
  const windowEnd = new Date(endMs).toISOString();
  const alerts = store.listAlerts().filter((a) => a.createdAt >= windowStart && a.createdAt <= windowEnd);
  const runs = store
    .listRunSlots()
    .map((s) => store.readRun(s))
    .filter((r): r is NonNullable<typeof r> => !!r && r.startedAt >= windowStart && r.startedAt <= windowEnd)
    .map((r) => ({ slot: r.slot, status: r.status }));
  const pack = buildDigestPack({
    id: `digest-${day}`,
    createdAt: now,
    windowStart,
    windowEnd,
    alerts: alerts.map((a) => ({ id: a.id, severity: a.severity, disputed: a.disputed, evidence: a.evidence })),
    runs,
  });
  const template = render(dailyDigest, pack, {});
  const text = o.narrator ? await narrate(pack, template, { apiKey: o.narrator.apiKey, baseUrl: o.narrator.baseUrl, model: o.narrator.model, purpose: "digest" }) : template;
  const file: DigestFile = { schema: "tripwire.digest.v1", day, createdAt: now, slot: o.slot, windowStart, windowEnd, evidence: pack, text, template, attribution: ATTRIBUTION_TEXT };
  store.writeOnce(ref, file);
  return { ref, file };
}
