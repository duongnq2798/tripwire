/**
 * Tripwire as a Solana Action (spec 2.4), read-only.
 *  GET  → the card: one input for a token mint.
 *  POST → type "post" with an inline next action summarising the removals Tripwire recorded for that mint in the
 *         last 24 hours, and an external link to the evidence. It never returns a transaction.
 * The POST body's `account` (the reader's public key, sent by every Blink client) is not read or stored.
 */
import { actionCard, actionError, actionJson, actionOptions, actionPostResponse, originOf } from "@/lib/actions";
import { checkMint, MINT_PROBLEM_TEXT, mintProblem } from "@/lib/check";

export function GET(req: Request) {
  return actionJson(actionCard(originOf(req)), 200, "public, max-age=300");
}

export async function POST(req: Request) {
  const mint = (new URL(req.url).searchParams.get("mint") ?? "").trim();
  const problem = mintProblem(mint);
  if (problem) return actionError(MINT_PROBLEM_TEXT[problem]);
  try {
    const d = await checkMint(mint, Date.now());
    return actionJson(
      actionPostResponse(originOf(req), {
        mint,
        watched: d.watched,
        poolsWatched: d.pools.filter((p) => p.watchedNow).length,
        removals: d.removals.map((r) => ({ sig: r.sig, sharePct: r.sharePct, quoteSymbol: r.quoteSymbol, status: r.status })),
        openCases: d.openCases.length,
        asOfSlot: d.asOfSlot,
      }),
    );
  } catch {
    return actionError("Tripwire's data branch could not be read. Try again in a minute.", 502);
  }
}

export const OPTIONS = actionOptions;
