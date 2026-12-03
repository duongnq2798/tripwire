import { RULE_NAME } from "../../agent/policy/severity";
import type { RuleId } from "../../agent/types";

/**
 * The one set of rule names the site uses, on /policy and on every alert (rule cards, "did not fire", receipts).
 * Plain-language names in the published vocabulary (docs/DESIGN.md section 8): "checked on Solana" for the agent's
 * gate ("verified" is reserved for the in-browser Verify), no accusation words. The R-ids stay for cross-reference.
 * agent/policy/severity.ts RULE_NAME is the agent's internal upper-case label and is not shown.
 */
export const RULE_TITLE: Readonly<Record<RuleId, string>> = {
  V: "Confirmed on Solana",
  D0: "Two sources disagree",
  R1: "A large share removed",
  R2: "Most of the pool withdrawn",
  R3: "The same address again",
  R4: "The remover later sold",
  R5: "Liquidity came back",
};

/** The title in running text ("did not fire: R1 a large share removed"). */
export const ruleTitleInline = (id: RuleId): string => {
  const t = RULE_TITLE[id];
  return t.charAt(0).toLowerCase() + t.slice(1);
};

const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const AGENT_NAME_RE = new RegExp(`\\b(${Object.keys(RULE_NAME).join("|")}) (${Object.values(RULE_NAME).map(escapeRe).join("|")})(?![A-Z])`, "g");

/**
 * Agent text that lists rules with the agent's internal names ("R1 PULL, R2 DRAIN"), shown with the site's names
 * ("R1 a large share removed, R2 most of the pool withdrawn"). Display only: the stored row and its receipt keep
 * the text as written.
 */
export function ruleListText(text: string): string {
  return text.replace(AGENT_NAME_RE, (m, id: string, name: string) => (RULE_NAME[id as RuleId] === name ? `${id} ${ruleTitleInline(id as RuleId)}` : m));
}
