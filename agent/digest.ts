/**
 * Daily digest: written once per UTC day (the first run of the day), covering the 24h before that run.
 * The published text is always the template: counts and summaries are stated by code. DeepSeek may write an
 * optional secondary narration (number lock plus wording gates, agent/render/narrator.ts) that is stored
 * beside it and never replaces it. Stored at digests/YYYY-MM-DD.json.
 */
import { ATTRIBUTION_TEXT } from "./types";
import { buildDigestPack } from "./evidence";
import { narrate } from "./render/narrator";
import { dailyDigest, narrationParts, render } from "./render/templates";
import type { DataStore } from "./act/store";
import type { DigestFile, Iso, RenderedText, RunStatus, SlotId } from "./types";

export function digestRef(day: string): string {
  return `digests/${day}.json`;
}

export async function maybeWriteDigest(o: {
  store: DataStore;
  now: Iso;
  slot: SlotId;
  narrator: { apiKey: string; baseUrl?: string; model?: string } | null;
  /**
   * The run writing the digest. Its run file is written after the digest, so it is counted from here
   * (replacing an earlier attempt of the same slot, if any).
   */
  currentRun?: { slot: SlotId; status: RunStatus; startedAt: Iso } | null;
}): Promise<{ ref: string; file: DigestFile } | null> {
  const { store, now } = o;
  const day = now.slice(0, 10);
  const ref = digestRef(day);
  if (store.exists(ref)) return null;
  const endMs = Date.parse(now);
  const windowStart = new Date(endMs - 24 * 3600_000).toISOString();
  const windowEnd = new Date(endMs).toISOString();
  const alerts = store.listAlerts().filter((a) => a.createdAt >= windowStart && a.createdAt <= windowEnd);
  const inWindow = (startedAt: string) => startedAt >= windowStart && startedAt <= windowEnd;
  const runs = store
    .listRunSlots()
    .filter((s) => s !== o.currentRun?.slot)
    .map((s) => store.readRun(s))
    .filter((r): r is NonNullable<typeof r> => !!r && inWindow(r.startedAt))
    .map((r) => ({ slot: r.slot, status: r.status }));
  if (o.currentRun && inWindow(o.currentRun.startedAt)) runs.push({ slot: o.currentRun.slot, status: o.currentRun.status });
  runs.sort((a, b) => a.slot.localeCompare(b.slot));
  const pack = buildDigestPack({
    id: `digest-${day}`,
    createdAt: now,
    windowStart,
    windowEnd,
    alerts: alerts.map((a) => ({ id: a.id, severity: a.severity, disputed: a.disputed, evidence: a.evidence })),
    runs,
  });
  const template = render(dailyDigest, pack, {});
  let narration: RenderedText | null = null;
  let narrationRejected: string | null = null;
  if (o.narrator) {
    const n = await narrate(pack, template, {
      apiKey: o.narrator.apiKey,
      baseUrl: o.narrator.baseUrl,
      model: o.narrator.model,
      purpose: "digest",
      parts: narrationParts(dailyDigest, pack, {}),
    });
    if (n.narrator === "deepseek") narration = n;
    else narrationRejected = n.narratorRejected ?? null;
  }
  const file: DigestFile = {
    schema: "tripwire.digest.v1",
    day,
    createdAt: now,
    slot: o.slot,
    windowStart,
    windowEnd,
    evidence: pack,
    text: template,
    template,
    narration,
    narrationRejected,
    attribution: ATTRIBUTION_TEXT,
  };
  store.writeOnce(ref, file);
  return { ref, file };
}
