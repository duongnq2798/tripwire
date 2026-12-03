/**
 * Optional DeepSeek narrator (OpenAI-compatible chat completions). It only PHRASES: the prompt gives the
 * evidence as {{eN}} placeholders with descriptions (never the numbers), the model answers with placeholders,
 * the number lock checks its text, and code fills the slots. On a missing key, timeout, HTTP/API error,
 * malformed answer or ANY number-lock violation, the template text is returned instead. Decisions never
 * depend on the model; every text records `narrator: template|deepseek` and the model.
 *
 * Beyond the number lock, the model's own words are gated (checkWording: no quantifier/summary words, no unit
 * repeated after a slot, no number slot used twice), and it only rewrites the template's narratable lines:
 * labels, n/a statements, the disputed comparison and the disclaimer are `kept` lines appended by code.
 *
 * The API key is read from the options or DEEPSEEK_API_KEY, sent only in the Authorization header to the
 * DeepSeek endpoint, and never logged or put in an error message.
 */
import { ATTRIBUTION_TEXT, type EvidencePack, type EvidenceRow, type RenderedText } from "../types";
import { checkFilled, checkSource, describeViolations, fillSlots, normaliseSlots, scanStatic } from "./numberlock";
import { slotValues, withAttribution } from "./templates";

export const DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com";
export const DEFAULT_DEEPSEEK_MODEL = "deepseek-flash";
/** Appended by code (not the model) to alert and case texts. */
export const DISCLAIMER = "A removal of liquidity is not proof of wrongdoing.";

export interface NarratorOptions {
  apiKey?: string | null;
  baseUrl?: string;
  model?: string;
  /** Default 20 s. */
  timeoutMs?: number;
  /** Default 0.2. */
  temperature?: number;
  /** Injected for tests. */
  fetchImpl?: typeof fetch;
  /** What the text is for (shapes the instruction). */
  purpose?: "alert" | "case" | "digest";
  /** Row ids the model may use. Default: the template's own ids (fallback.evidenceIds). */
  allowedIds?: string[];
  /** Diagnostics: receives the model's raw answer (never the key). */
  onRawAnswer?: (content: string) => void;
  /**
   * The template's narration split (templates.narrationParts): the model rewrites only `draft`; code appends the
   * `kept` lines verbatim after the narration (labels, n/a statements, the disputed comparison, the
   * disclaimer). Default: the whole template text is the draft and code appends the disclaimer.
   */
  parts?: { draft: string; kept: string[] };
}

/**
 * Semantic gates on the model's own words (the number lock only checks that numbers are slots).
 * Quantifier and summary words can turn true counts into false claims ("All {{e3}} alerts were critical"), so
 * any of them rejects the narration.
 */
const QUANTIFIER_RE = /\b(?:all|every|everything|everyone|none|nothing|each|only|entire|entirely|whole|wholly|always|completely|totally|fully|both|majority|most|mostly)\b/i;

/** Last word of a filled slot value when it is a unit ("757.5 SOL" → "SOL", "12 s" → "s"). */
function trailingUnit(value: string): string | null {
  const m = /\s([A-Za-z]+)$/.exec(value.trim());
  return m ? m[1] : null;
}

/**
 * Checks the narration's wording around its slots. Returns a rejection reason or null.
 *  - no quantifier / summary words;
 *  - no unit repeated right after a slot whose value already ends in it ("{{e41}} SOL" when e41 = "757.5 SOL");
 *  - a number slot (anything but text, addresses, signatures) is used once: the template uses each number
 *    once, and a repeated count is where a model restates it as a different claim.
 */
export function checkWording(body: string, pack: EvidencePack, values: Record<string, string>): string | null {
  const q = QUANTIFIER_RE.exec(body);
  if (q) return `narrator: quantifier word "${q[0]}"`;
  const used = new Map<string, number>();
  for (const m of body.matchAll(/\{\{\s*([a-z]\d+)\s*\}\}/g)) {
    const id = m[1];
    used.set(id, (used.get(id) ?? 0) + 1);
    const unit = trailingUnit(values[id] ?? "");
    if (unit) {
      const after = body.slice((m.index ?? 0) + m[0].length);
      if (new RegExp(`^\\s*${unit}\\b`, "i").test(after)) return `narrator: unit "${unit}" repeated after slot ${id}`;
    }
  }
  for (const [id, n] of used) {
    if (n < 2) continue;
    const row = pack.rows.find((r) => r.id === id);
    if (row && !["text", "address", "signature", "bool"].includes(row.unit)) return `narrator: number slot ${id} used ${n} times`;
  }
  return null;
}

const SYSTEM_PROMPT = [
  "You write short, plain, factual English for Tripwire, an agent that reports liquidity removals from Solana pools.",
  "Rules you must follow exactly:",
  "1. Every number, amount, price, percentage, time, address, signature, count or ratio MUST be written as its placeholder, exactly like {{e7}}. Never write a digit, a number word (one, two, half, twice, hundred...), %, $ or any address yourself.",
  "2. Use only the placeholders listed in the facts. Do not invent facts that are not listed.",
  "3. Neutral wording only: say \"liquidity removed\", \"the remover later sold\", \"added back\". Never use intent words such as rug, scam, fraud, theft, dump, exploit, malicious or suspicious. A removal is not proof of wrongdoing.",
  "4. Write 2 to 4 sentences of plain text. No lists, no markdown, no links, no headings. Do not add an attribution line, rule labels or a disclaimer: code adds them.",
  "5. Values marked as Tripwire computation are Tripwire's numbers, not CoinGecko fields.",
  "6. Use each number placeholder once, exactly where the draft uses it, and with the same meaning. Never summarise or generalise: do not use words such as all, every, each, none, only, both, entire or most.",
  "7. Placeholder values already include their unit (SOL, USDC, tokens, UTC, %). Never write a unit or currency next to a placeholder.",
].join("\n");

function describeRow(r: EvidenceRow): Record<string, string> {
  const d: Record<string, string> = {
    placeholder: `{{${r.id}}}`,
    what: r.label,
    source: r.source === "tripwire" ? "Tripwire computation" : r.source === "coingecko" ? "CoinGecko API" : "Solana RPC",
  };
  // Only non-numeric, non-address Tripwire words are shown as values (e.g. severity "CRITICAL"); the model
  // never sees a number, an address or untrusted display text.
  if (r.source === "tripwire" && (r.unit === "text" || r.unit === "bool") && r.value !== null) {
    const v = String(r.value);
    if (v.length <= 40 && scanStatic(v).length === 0) d.value = v;
  }
  return d;
}

export function buildPrompt(pack: EvidencePack, fallback: RenderedText, ids: string[], purpose: NarratorOptions["purpose"], draftSource?: string): { system: string; user: string } {
  const rows = ids.map((id) => pack.rows.find((r) => r.id === id)).filter((r): r is EvidenceRow => !!r && r.value !== null);
  const draft = draftSource ?? fallback.source.replace(new RegExp(`\\s*(·|\\n\\n)\\s*${ATTRIBUTION_TEXT}$`), "");
  const task =
    purpose === "digest"
      ? "Rewrite this daily digest of liquidity removals as a short readable summary."
      : purpose === "case"
        ? "Rewrite this case update about repeated liquidity removals as a short readable note."
        : "Rewrite this alert about a liquidity removal as a short readable brief for token holders.";
  const user = [
    task,
    "Facts (placeholders only; their values are filled in by code after you answer):",
    JSON.stringify(rows.map(describeRow), null, 1),
    "Draft with the same placeholders:",
    draft,
    "Answer with the 2 to 4 sentences only.",
  ].join("\n\n");
  return { system: SYSTEM_PROMPT, user };
}

function templateResult(fallback: RenderedText, model: string | null, rejected: string | null): RenderedText {
  return { ...fallback, narrator: "template", narratorRejected: rejected, model };
}

/** Cleans the model's answer: trims, normalises slots, drops an attribution line the model added anyway. */
function cleanAnswer(content: string): string {
  let t = content.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
  t = t.replace(new RegExp(`\\s*${ATTRIBUTION_TEXT}\\.?$`, "i"), "").trim();
  return normaliseSlots(t);
}

/**
 * Asks DeepSeek to phrase `fallback` (a template RenderedText over `pack`). Returns the narrated text when it
 * passes the number lock, else the template text with `narratorRejected` set. Never throws.
 */
export async function narrate(pack: EvidencePack, fallback: RenderedText, opts: NarratorOptions = {}): Promise<RenderedText> {
  const apiKey = (opts.apiKey === undefined ? process.env.DEEPSEEK_API_KEY : opts.apiKey)?.trim() || null;
  const model = opts.model || process.env.DEEPSEEK_MODEL?.trim() || DEFAULT_DEEPSEEK_MODEL;
  if (!apiKey) return templateResult(fallback, null, null);

  const draftIds = opts.parts ? [...new Set([...opts.parts.draft.matchAll(/\{\{\s*([a-z]\d+)\s*\}\}/g)].map((m) => m[1]))] : null;
  const ids = (opts.allowedIds ?? draftIds ?? fallback.evidenceIds ?? []).filter((id) => pack.rows.some((r) => r.id === id && r.value !== null));
  if (!ids.length) return templateResult(fallback, model, "no evidence ids to narrate");
  const { system, user } = buildPrompt(pack, fallback, ids, opts.purpose ?? "alert", opts.parts?.draft);
  const baseUrl = (opts.baseUrl || process.env.DEEPSEEK_BASE_URL?.trim() || DEFAULT_DEEPSEEK_BASE_URL).replace(/\/+$/, "");
  const doFetch = opts.fetchImpl ?? fetch;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 20_000);
  let content: string;
  try {
    const res = await doFetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        temperature: opts.temperature ?? 0.2,
        max_tokens: 600,
        // deepseek-flash reasons by default and reasoning tokens count against max_tokens; phrasing needs none.
        thinking: { type: "disabled" },
        stream: false,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) return templateResult(fallback, model, `deepseek http ${res.status}`);
    const json = (await res.json()) as { choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }> };
    const c = json?.choices?.[0]?.message?.content;
    if (typeof c !== "string" || !c.trim()) {
      const fr = json?.choices?.[0]?.finish_reason;
      return templateResult(fallback, model, `deepseek: empty answer${fr ? ` (finish_reason ${fr})` : ""}`);
    }
    content = c;
    opts.onRawAnswer?.(c);
  } catch (e) {
    const name = (e as { name?: string })?.name;
    return templateResult(fallback, model, name === "AbortError" ? "deepseek: timeout" : "deepseek: request failed");
  } finally {
    clearTimeout(timer);
  }

  const body = cleanAnswer(content);
  if (body.length > 900) return templateResult(fallback, model, "narrator: answer too long");
  const sentences = body.split(/[.!?](?:\s|$)/).filter((x) => x.trim()).length;
  if (sentences < 1 || sentences > 6) return templateResult(fallback, model, `narrator: ${sentences > 6 ? "too many" : "no"} sentences`);

  const lock = checkSource(body, ids);
  if (!lock.ok) return templateResult(fallback, model, describeViolations(lock.violations));
  if (!lock.slotIds.length) return templateResult(fallback, model, "narrator: no evidence slot used");

  const values = slotValues(pack);
  const wording = checkWording(body, pack, values);
  if (wording) return templateResult(fallback, model, wording);

  const purpose = opts.purpose ?? "alert";
  const keptLines = opts.parts?.kept ?? [];
  const tail = [...keptLines];
  if (purpose !== "digest" && !body.includes(DISCLAIMER) && !keptLines.some((l) => l.includes(DISCLAIMER))) tail.push(DISCLAIMER);
  const source = withAttribution([body, ...tail].join("\n"), "paragraph");
  const text = fillSlots(source, values);
  const final = checkFilled(source, text, values);
  if (!final.ok) return templateResult(fallback, model, describeViolations(final.violations));
  return {
    templateId: fallback.templateId,
    source,
    text,
    narrator: "deepseek",
    narratorRejected: null,
    evidenceIds: final.slotIds,
    packId: pack.id,
    model,
  };
}
