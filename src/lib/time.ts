/** Deterministic UTC time formatting (server and client render the same string). */

const pad = (n: number) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "04:37 UTC" */
export function utcTime(iso: string | number | Date): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "n/a";
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

/** "3 Dec, 04:37 UTC" */
export function utcDateTime(iso: string | number | Date): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "n/a";
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

/** "3 Dec" */
export function utcDay(iso: string | number | Date): string {
  const d = new Date(iso);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** Slot id "2026-12-03T04:37" → epoch ms of its scheduled time. */
export function slotMs(slot: string): number {
  return Date.parse(`${slot}:00.000Z`);
}

/** "12 min ago", "3 h ago", "2 d ago" relative to `now` (ms). */
export function ago(thenMs: number, nowMs: number): string {
  const s = Math.max(0, Math.round((nowMs - thenMs) / 1000));
  if (s < 90) return "just now";
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

const ISO_IN_TEXT = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})\b/g;

/** Agent text with ISO timestamps in it ("window still open until 2026-12-03T05:31:09.000Z"), shown as "3 Dec, 05:31 UTC". */
export function humanizeIsoInText(text: string): string {
  return text.replace(ISO_IN_TEXT, (m) => utcDateTime(m));
}

/** The latest ISO timestamp in a text, as epoch ms (null when none). */
export function lastIsoInText(text: string): number | null {
  let out: number | null = null;
  for (const m of text.matchAll(ISO_IN_TEXT)) {
    const t = Date.parse(m[0]);
    if (Number.isFinite(t)) out = out === null ? t : Math.max(out, t);
  }
  return out;
}
