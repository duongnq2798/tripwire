/**
 * GET /api/check/{mint}: a pre-trade liquidity guard for people and bots.
 * Answers from Tripwire's committed data only (never calls CoinGecko or Solana). CORS open, read-only.
 */
import { absolute, API_HEADERS, apiOptions, originOf } from "@/lib/actions";
import { checkMint, MINT_PROBLEM_TEXT, mintProblem, toApiResponse } from "@/lib/check";
import { ATTRIBUTION, ATTRIBUTION_URL } from "@/lib/site";
import { cleanUntrusted } from "@/lib/text";

function json(body: unknown, status: number, cache: string): Response {
  return Response.json(body, { status, headers: { ...API_HEADERS, "cache-control": cache } });
}

export async function GET(req: Request, ctx: RouteContext<"/api/check/[mint]">) {
  const { mint: raw } = await ctx.params;
  const mint = decodeURIComponent(raw).trim();
  const origin = originOf(req);
  const problem = mintProblem(mint);
  if (problem) {
    return json({ error: problem, message: MINT_PROBLEM_TEXT[problem], attribution: ATTRIBUTION, attributionUrl: ATTRIBUTION_URL }, 400, "no-store");
  }
  try {
    const d = await checkMint(mint, Date.now());
    const body = toApiResponse(d, (u) => absolute(origin, u), (s) => (s ? cleanUntrusted(s, 80) || null : null));
    return json(body, 200, "public, max-age=60, s-maxage=60");
  } catch {
    return json(
      { error: "data-unreachable", message: "Tripwire's data branch could not be read. Nothing is answered rather than something stale; retry in a minute.", attribution: ATTRIBUTION, attributionUrl: ATTRIBUTION_URL },
      502,
      "no-store",
    );
  }
}

export const OPTIONS = apiOptions;
