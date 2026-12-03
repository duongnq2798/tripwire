/**
 * Run URLs. A slot id is "2026-12-03T04:37"; its URL segment drops the colon ("2026-12-03T0437") so the
 * prerendered file name is valid on every filesystem and the link needs no escaping. Both forms are accepted.
 * Pure: safe in server and client code (relative imports only, so vitest can load it).
 */
import type { SlotId } from "../../agent/types";

const PARAM_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):?(\d{2})$/;

/** "2026-12-03T04:37" → "2026-12-03T0437". */
export function slotParam(slot: SlotId): string {
  return slot.replace(":", "");
}

/** "/run/2026-12-03T0437" */
export function runHref(slot: SlotId): string {
  return `/run/${slotParam(slot)}`;
}

/** "2026-12-03T0437", "2026-12-03T04:37" or "2026-12-03T04%3A37" → "2026-12-03T04:37"; null when not a slot. */
export function parseSlotParam(param: string): SlotId | null {
  let s = param;
  try {
    s = decodeURIComponent(param);
  } catch {
    return null;
  }
  const m = PARAM_RE.exec(s);
  if (!m) return null;
  const h = Number(m[2]);
  const min = Number(m[3]);
  if (h > 23 || min > 59) return null;
  const slot = `${m[1]}T${m[2]}:${m[3]}`;
  return Number.isNaN(Date.parse(`${slot}:00.000Z`)) ? null : slot;
}

/** "runs/2026-12-03/0437.json" for a slot. */
export function runRefOf(slot: SlotId): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(slot);
  if (!m) throw new Error(`invalid slot "${slot}"`);
  return `runs/${m[1]}/${m[2]}${m[3]}.json`;
}

/** RFC 6901 JSON pointer from path segments ("/calls/coingecko/byEndpoint/~1onchain~1.../count"). */
export function pointer(...segments: Array<string | number>): string {
  return segments.map((s) => "/" + String(s).replace(/~/g, "~0").replace(/\//g, "~1")).join("");
}
