/**
 * Untrusted display text (pool names and token symbols come from CoinGecko and, upstream, from whoever created
 * the token). One line, no control / bidi / zero-width characters, bounded length. Rendered by <UntrustedText>
 * as a text node only: never HTML, never a link. Mirrors agent/act/feeds.ts safeText (kept separate so client
 * bundles never pull node:fs through the agent store).
 */
const INVISIBLE_RE = new RegExp(
  "[\\u00ad\\u034f\\u061c\\u115f\\u1160\\u17b4\\u17b5\\u180e\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u206f\\u3164\\ufe00-\\ufe0f\\ufeff\\uffa0]",
  "g",
);
const CONTROL_RE = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]+", "g");

export function cleanUntrusted(s: string | null | undefined, max = 48): string {
  const t = (s ?? "").replace(INVISIBLE_RE, "").replace(CONTROL_RE, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

/** Address / signature: first 4 and last 4 characters (same as the agent's alert text). */
export function truncateMiddle(s: string, head = 4, tail = 4): string {
  return s.length > head + tail + 2 ? `${s.slice(0, head)}…${s.slice(-tail)}` : s;
}

/** The noun for a count: plural(1, "removal") → "removal", plural(2, "removal") → "removals". */
export function plural(n: number | null | undefined, one: string, many = `${one}s`): string {
  return n === 1 ? one : many;
}

/** The count's value when a receipt holds a number (for choosing a noun), else null. */
export function countOf(r: { value: unknown } | null | undefined): number | null {
  return r && typeof r.value === "number" ? r.value : null;
}
