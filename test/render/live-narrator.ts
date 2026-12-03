/**
 * ONE live DeepSeek narrator call on the BUFFET fixture pack (manual check, not part of `pnpm test`):
 *   pnpm exec tsx test/render/live-narrator.ts
 * Prints the narrated (or fallback) text and which narrator produced it. Prints only the key's length.
 */
import { loadLocalEnv } from "../../agent/config";
import { rowByKey, withFindingRows } from "../../agent/evidence";
import { narrate } from "../../agent/render/narrator";
import { renderAlert } from "../../agent/render/templates";
import type { Finding } from "../../agent/types";
import { buffetPack } from "./fixture-packs";

loadLocalEnv();
const key = process.env.DEEPSEEK_API_KEY?.trim() ?? "";
console.log(`DEEPSEEK_API_KEY: ${key ? `set (len ${key.length})` : "not set"}`);

const raw = buffetPack();
// synthetic finding for the text (decide() not run here): R2 on the real ~100% BUFFET share
const finding: Finding = {
  id: raw.id, type: "removal", slot: "2026-12-03T03:22", pool: "7ubHeKYycMAPennvz9HQwjrNxzcQr8Khz3SxHdih5G1X", remover: String(rowByKey(raw, "event.txFrom")!.value),
  caseId: "synthetic", txSig: raw.id, rulesFired: ["V", "R2"], hits: [], severity: "CRITICAL", disputed: false, backfilled: true, alert: true,
  suppressedReason: null, caseTransition: { from: null, to: "open" }, evidenceIds: [rowByKey(raw, "sharePct")!.id], policyVersion: "v1",
};
const pack = withFindingRows(raw, finding);
const { body } = renderAlert(pack, { disputed: false, backfilled: true, removerStatus: null });

async function main() {
  const t0 = Date.now();
  const out = await narrate(pack, body, { purpose: "alert", onRawAnswer: (c) => console.log("--- raw answer ---\n" + c) });
  console.log(JSON.stringify({ narrator: out.narrator, model: out.model, rejected: out.narratorRejected ?? null, ms: Date.now() - t0, evidenceIds: out.evidenceIds }, null, 1));
  console.log("--- source ---\n" + out.source);
  console.log("--- text ---\n" + out.text);
}

void main();
