/**
 * Number lock: no number, percent, currency amount or address may appear in published text unless it was
 * filled into an evidence slot by code.
 *
 *  1. The SOURCE (text with {{eN}} placeholders) is checked with every placeholder removed: what is left must
 *     contain no digit (any script), no %, no currency symbol, no spelled-out number, nothing base58-looking,
 *     no link or markup, and no intent words ("fixed vocabulary": no rug/scam/...).
 *  2. Every placeholder must name a row that exists in the pack.
 *  3. The FILLED text must equal the source with each {{eN}} replaced by exactly formatValue(row). So the
 *     only digits, %, $ and addresses in the output are slot values.
 *
 * Templates and the DeepSeek narrator go through the same check; a narrator text that fails it is discarded.
 */

export type LockViolationKind =
  | "digit"
  | "percent"
  | "currency"
  | "number-word"
  | "base58"
  | "intent-word"
  | "link"
  | "markup"
  | "placeholder"
  | "unknown-slot"
  | "mismatch";

export interface LockViolation {
  kind: LockViolationKind;
  match: string;
  index: number;
}

export interface LockResult {
  ok: boolean;
  violations: LockViolation[];
  /** Slot ids used in the source, in first-use order. */
  slotIds: string[];
}

/** A slot: {{e12}} (also d-prefixed rows appended from decide()). Whitespace inside braces is tolerated. */
export const SLOT_RE = /\{\{\s*([a-z]\d+)\s*\}\}/g;

const NUMBER_WORDS =
  "zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|hundreds|thousand|thousands|million|millions|billion|billions|trillion|half|halves|halved|quarter|quarters|dozen|dozens|twice|thrice|double|doubled|triple|tripled|tenfold|hundredfold|thousandfold|percent|per cent|pct|bps|basis points?";

const INTENT_WORDS =
  "rug|rugs|rugged|rugging|rugpull|rug-pull|rug pull|rug pulled|pulled the rug|scam|scams|scammed|scammer|scammers|fraud|frauds|fraudulent|fraudster|honeypot|steal|steals|stealing|stole|stolen|theft|thief|thieves|malicious|criminal|crime|exploit|exploited|exploiter|hack|hacked|hacker|dump|dumped|dumping|dumper|ponzi|crook|crooked|abscond|absconded|exit scam|bad actor|attacker|victim|victims|suspicious|shady|insider|manipulation|manipulated|manipulate|cash out|cashed out";

const PATTERNS: Array<{ kind: LockViolationKind; re: RegExp }> = [
  { kind: "digit", re: /\p{N}/gu },
  { kind: "percent", re: /[%‰‱٪﹪％]/gu },
  { kind: "currency", re: /\p{Sc}/gu },
  { kind: "number-word", re: new RegExp(`\\b(?:${NUMBER_WORDS})\\b`, "giu") },
  // Long base58 runs (addresses, signatures) and truncated forms like "7ubH…5G1X" / "7ubH...5G1X".
  { kind: "base58", re: /[1-9A-HJ-NP-Za-km-z]{20,}/g },
  { kind: "base58", re: /[1-9A-HJ-NP-Za-km-z]{2,}(?:…|\.\.\.)[1-9A-HJ-NP-Za-km-z]{2,}/g },
  { kind: "intent-word", re: new RegExp(`\\b(?:${INTENT_WORDS})\\b`, "giu") },
  { kind: "link", re: /https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|io|xyz|fun|net|org|app)\b/giu },
  { kind: "markup", re: /<\/?[a-z][^>]*>|```/giu },
];

/** Scans static text (no placeholders in it) for anything that must come from a slot. */
export function scanStatic(text: string): LockViolation[] {
  const out: LockViolation[] = [];
  for (const { kind, re } of PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) out.push({ kind, match: m[0], index: m.index ?? 0 });
  }
  return out.sort((a, b) => a.index - b.index);
}

/** Slot ids in first-use order. */
export function slotIds(source: string): string[] {
  const ids: string[] = [];
  for (const m of source.matchAll(SLOT_RE)) if (!ids.includes(m[1])) ids.push(m[1]);
  return ids;
}

/** Normalises slot spelling ("{{ e3 }}" → "{{e3}}"). */
export function normaliseSlots(source: string): string {
  return source.replace(SLOT_RE, (_, id: string) => `{{${id}}}`);
}

/** Checks a source text. `knownIds`: ids that exist in the pack (unknown slots are violations). */
export function checkSource(source: string, knownIds?: Iterable<string>): LockResult {
  const ids = slotIds(source);
  const stripped = source.replace(SLOT_RE, " ");
  const violations = scanStatic(stripped);
  // Leftover braces mean a malformed placeholder (e.g. "{{price}}", "{{e3}" or "{e3}").
  for (const m of stripped.matchAll(/\{|\}/g)) violations.push({ kind: "placeholder", match: m[0], index: m.index ?? 0 });
  if (knownIds) {
    const known = new Set(knownIds);
    for (const id of ids) if (!known.has(id)) violations.push({ kind: "unknown-slot", match: `{{${id}}}`, index: source.indexOf(id) });
  }
  return { ok: violations.length === 0, violations, slotIds: ids };
}

/** Replaces every {{eN}} with values[eN]. Throws on a slot with no value. */
export function fillSlots(source: string, values: Record<string, string>): string {
  return source.replace(SLOT_RE, (_, id: string) => {
    const v = values[id];
    if (v === undefined) throw new Error(`number-lock: no value for slot ${id}`);
    return v;
  });
}

/** Full check: the source is clean AND `text` is exactly the source filled with `values`. */
export function checkFilled(source: string, text: string, values: Record<string, string>): LockResult {
  const r = checkSource(source, Object.keys(values));
  if (!r.ok) return r;
  const expected = fillSlots(source, values);
  if (expected !== text) {
    let i = 0;
    while (i < expected.length && expected[i] === text[i]) i++;
    r.violations.push({ kind: "mismatch", match: text.slice(i, i + 20), index: i });
    r.ok = false;
  }
  return r;
}

/**
 * Checks an already-filled text when only the allowed slot values are known (e.g. a feed item): removes
 * every allowed value (longest first) and scans what is left.
 */
export function checkAgainstValues(text: string, allowedValues: Iterable<string>): LockResult {
  let rest = text;
  for (const v of [...new Set(allowedValues)].filter(Boolean).sort((a, b) => b.length - a.length)) rest = rest.split(v).join(" ");
  const violations = scanStatic(rest);
  return { ok: violations.length === 0, violations, slotIds: [] };
}

/** One-line reason for logs and RenderedText.narratorRejected (never includes more than a short match). */
export function describeViolations(v: LockViolation[]): string {
  if (!v.length) return "ok";
  const firstOfKind = new Map<LockViolationKind, LockViolation>();
  for (const x of v) if (!firstOfKind.has(x.kind)) firstOfKind.set(x.kind, x);
  const parts = [...firstOfKind.values()].map((x) => `${x.kind} "${x.match.slice(0, 24)}"`);
  return `number-lock: ${parts.join(", ")} (${v.length} violation${v.length === 1 ? "" : "s"})`;
}

export class NumberLockError extends Error {
  constructor(
    public templateId: string,
    public violations: LockViolation[],
  ) {
    super(`template ${templateId} failed the number lock: ${describeViolations(violations)}`);
    this.name = "NumberLockError";
  }
}
