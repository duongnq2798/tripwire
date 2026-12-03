/** The Action's "Open the evidence" button: an external link to /check?mint=…, where every number has a receipt. */
import { actionError, actionJson, actionOptions, evidencePath, originOf } from "@/lib/actions";
import { MINT_PROBLEM_TEXT, mintProblem } from "@/lib/check";

export function POST(req: Request) {
  const mint = (new URL(req.url).searchParams.get("mint") ?? "").trim();
  const problem = mintProblem(mint);
  if (problem) return actionError(MINT_PROBLEM_TEXT[problem]);
  return actionJson({ type: "external-link", externalLink: `${originOf(req)}${evidencePath(mint)}` });
}

export const OPTIONS = actionOptions;
