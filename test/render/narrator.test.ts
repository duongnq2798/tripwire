/**
 * DeepSeek narrator with a mocked fetch (no network): it falls back to the template on any number-lock
 * violation, error, timeout or missing key, and never sends a number or the key anywhere but the header.
 * The fake model answers below are synthetic.
 */
import { describe, expect, it, vi } from "vitest";
import { rowByKey, withFindingRows } from "../../agent/evidence";
import { buildPrompt, narrate } from "../../agent/render/narrator";
import { renderAlert, slotValues } from "../../agent/render/templates";
import { checkFilled } from "../../agent/render/numberlock";
import { ATTRIBUTION_TEXT, type EvidencePack, type Finding } from "../../agent/types";
import { buffetPack } from "./fixture-packs";

const FAKE_KEY = "synthetic-test-key-not-real";

const raw = buffetPack();
const finding: Finding = {
  id: raw.id, type: "removal", slot: "2026-12-03T03:22", pool: "7ubHeKYycMAPennvz9HQwjrNxzcQr8Khz3SxHdih5G1X", remover: String(rowByKey(raw, "event.txFrom")!.value),
  caseId: "synthetic0000000", txSig: raw.id, rulesFired: ["V", "R2"], hits: [], severity: "CRITICAL", disputed: false, backfilled: false, alert: true,
  suppressedReason: null, caseTransition: { from: null, to: "open" }, evidenceIds: [rowByKey(raw, "sharePct")!.id], policyVersion: "v1",
}; // synthetic finding
const pack: EvidencePack = withFindingRows(raw, finding);
const { body: fallback } = renderAlert(pack, { disputed: false, backfilled: false, removerStatus: null });
const id = (key: string) => rowByKey(pack, key)!.id;

function mockFetch(content: string | null, status = 200) {
  return vi.fn(async (...args: [string | URL | Request, RequestInit?]) => (void args,
    new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status, headers: { "content-type": "application/json" } })),
  );
}

describe("narrator", () => {
  it("falls back to the template when the answer contains a raw number", async () => {
    const f = mockFetch(`Liquidity removed from {{${id("pool.name")}}}: 99.9% of the quote vault was withdrawn. The remover was {{${id("event.txFrom")}}}.`);
    const out = await narrate(pack, fallback, { apiKey: FAKE_KEY, fetchImpl: f as unknown as typeof fetch });
    expect(f).toHaveBeenCalledOnce();
    expect(out.narrator).toBe("template");
    expect(out.text).toBe(fallback.text);
    expect(out.narratorRejected).toMatch(/number-lock: digit/);
    expect(out.model).toBe("deepseek-flash");
  });

  it.each([
    ["dollar amount", `About $ {{e1}} left the pool {{e2}}.`, /currency/],
    ["number word", `Roughly half of the vault in {{e1}} was removed by {{e2}}.`, /number-word/],
    ["intent word", `This rug removed {{e1}} from {{e2}}.`, /intent-word/],
    ["invented address", `Remover 28o6bRSrhTeXz1oHBw1bUfgm4YC1tukmxv6PYmYsu5tR removed {{e1}} from {{e2}}.`, /base58/],
    ["unknown slot", `Liquidity removed: {{e999}} from {{e1}}.`, /unknown-slot/],
    ["no slots", `Liquidity was removed from the pool.`, /no evidence slot/],
  ])("falls back on %s", async (_, content, why) => {
    const ids = [id("quoteRemoved"), id("pool.name")];
    const answer = content.replace("{{e1}}", `{{${ids[0]}}}`).replace("{{e2}}", `{{${ids[1]}}}`);
    const out = await narrate(pack, fallback, { apiKey: FAKE_KEY, fetchImpl: mockFetch(answer) as unknown as typeof fetch });
    expect(out.narrator).toBe("template");
    expect(out.narratorRejected).toMatch(why);
  });

  it("accepts a clean placeholder answer and fills it by code", async () => {
    const answer = `Liquidity removed from {{ ${id("pool.name")} }}: the remover {{${id("event.txFrom")}}} withdrew {{${id("quoteRemoved")}}}, which was {{${id("sharePct")}}} of the quote vault. The quote vault now holds {{${id("quoteVault.now")}}} onchain.`;
    const out = await narrate(pack, fallback, { apiKey: FAKE_KEY, fetchImpl: mockFetch(answer) as unknown as typeof fetch });
    expect(out.narrator).toBe("deepseek");
    expect(out.narratorRejected).toBeNull();
    expect(out.text).toContain("BUFFET / SOL");
    expect(out.text).toContain(">99.9%");
    expect(out.text.endsWith(ATTRIBUTION_TEXT)).toBe(true);
    expect(out.text).toContain("not proof of wrongdoing");
    expect(checkFilled(out.source, out.text, slotValues(pack)).ok).toBe(true);
    expect(out.evidenceIds).toEqual([id("pool.name"), id("event.txFrom"), id("quoteRemoved"), id("sharePct"), id("quoteVault.now")]);
  });

  it("falls back on HTTP error, empty answer, thrown fetch and timeout", async () => {
    const http = await narrate(pack, fallback, { apiKey: FAKE_KEY, fetchImpl: mockFetch("x", 500) as unknown as typeof fetch });
    expect(http.narratorRejected).toBe("deepseek http 500");
    const empty = await narrate(pack, fallback, { apiKey: FAKE_KEY, fetchImpl: mockFetch(null) as unknown as typeof fetch });
    expect(empty.narratorRejected).toBe("deepseek: empty answer");
    const thrown = await narrate(pack, fallback, { apiKey: FAKE_KEY, fetchImpl: (async () => { throw new Error("boom"); }) as unknown as typeof fetch });
    expect(thrown.narratorRejected).toBe("deepseek: request failed");
    const hang = (async (_u: unknown, init?: RequestInit) =>
      new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))))) as unknown as typeof fetch;
    const slow = await narrate(pack, fallback, { apiKey: FAKE_KEY, fetchImpl: hang, timeoutMs: 30 });
    expect(slow.narratorRejected).toBe("deepseek: timeout");
    for (const r of [http, empty, thrown, slow]) {
      expect(r.narrator).toBe("template");
      expect(r.text).toBe(fallback.text);
    }
  });

  it("without a key it does not call out and returns the template", async () => {
    const f = mockFetch("unused");
    const out = await narrate(pack, fallback, { apiKey: null, fetchImpl: f as unknown as typeof fetch });
    expect(f).not.toHaveBeenCalled();
    expect(out.narrator).toBe("template");
    expect(out.narratorRejected).toBeNull();
  });

  it("sends the key only in the Authorization header, and no evidence numbers in the prompt", async () => {
    const f = mockFetch("Liquidity was removed.");
    await narrate(pack, fallback, { apiKey: FAKE_KEY, fetchImpl: f as unknown as typeof fetch });
    const [url, init] = f.mock.calls[0];
    expect(String(url)).toBe("https://api.deepseek.com/chat/completions");
    expect(String(url)).not.toContain(FAKE_KEY);
    expect((init!.headers as Record<string, string>).authorization).toBe(`Bearer ${FAKE_KEY}`);
    const body = String(init!.body);
    expect(body).not.toContain(FAKE_KEY);
    const req = JSON.parse(body);
    expect(req.model).toBe("deepseek-flash");
    expect(req.temperature).toBeLessThanOrEqual(0.3);
    const values = slotValues(pack);
    for (const r of pack.rows) {
      if (r.unit === "text" || r.unit === "bool" || r.value === null) continue;
      if (String(r.value).length < 4) continue; // tiny values like 0 also occur in JSON syntax
      expect(body).not.toContain(values[r.id]);
      expect(body).not.toContain(String(r.value));
    }
    const { user } = buildPrompt(pack, fallback, fallback.evidenceIds!, "alert");
    expect(user).toContain(`{{${id("sharePct")}}}`);
  });
});

describe("narrator wording gates and kept lines (F1, F2)", () => {
  // SYNTHETIC context: R4 n/a and backfilled, so the template has lines the model could drop.
  const ctx = { disputed: false, backfilled: true, removerStatus: "n/a" as const };
  const texts = renderAlert(pack, ctx);

  it.each([
    ["a quantifier word", `All of {{${id("quoteRemoved")}}} left the pool {{${id("pool.name")}}}.`, /quantifier word "All"/],
    ["a unit repeated after a slot", `The remover withdrew {{${id("quoteRemoved")}}} SOL from {{${id("pool.name")}}}.`, /unit "SOL" repeated/],
    ["a number slot used twice", `The remover withdrew {{${id("quoteRemoved")}}} from {{${id("pool.name")}}}. That is {{${id("quoteRemoved")}}} in total.`, /used 2 times/],
  ])("rejects %s", async (_, content, why) => {
    const out = await narrate(pack, texts.body, { apiKey: FAKE_KEY, fetchImpl: mockFetch(content) as unknown as typeof fetch, parts: texts.bodyParts });
    expect(out.narrator).toBe("template");
    expect(out.narratorRejected).toMatch(why);
  });

  it("appends the kept lines (rules, R4 n/a, backfill, disclaimer) verbatim, whatever the model wrote", async () => {
    const answer = `Liquidity was removed from {{${id("pool.name")}}}: the remover withdrew {{${id("quoteRemoved")}}}, {{${id("sharePct")}}} of the quote vault.`;
    const out = await narrate(pack, texts.body, { apiKey: FAKE_KEY, fetchImpl: mockFetch(answer) as unknown as typeof fetch, parts: texts.bodyParts });
    expect(out.narrator).toBe("deepseek");
    expect(out.text).toContain("n/a, not counted");
    expect(out.text).toContain("Rules fired: R2 DRAIN. Severity CRITICAL (Tripwire computation, not a CoinGecko field).");
    expect(out.text).toContain("Found by the backfill on the pool's initial scan.");
    expect(out.text.match(/not proof of wrongdoing/g)).toHaveLength(1);
    expect(out.text.endsWith(ATTRIBUTION_TEXT)).toBe(true);
    expect(checkFilled(out.source, out.text, slotValues(pack)).ok).toBe(true);
    for (const line of texts.bodyParts.kept) expect(out.source).toContain(line);
  });

  it("the model may not use a slot that only a kept line uses", async () => {
    const answer = `Liquidity was removed from {{${id("pool.name")}}} with rules {{${id("finding.rules")}}}.`;
    const out = await narrate(pack, texts.body, { apiKey: FAKE_KEY, fetchImpl: mockFetch(answer) as unknown as typeof fetch, parts: texts.bodyParts });
    expect(out.narrator).toBe("template");
    expect(out.narratorRejected).toMatch(/unknown-slot/);
  });
});
