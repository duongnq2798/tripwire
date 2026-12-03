/**
 * Serves data-branch files verbatim (so the browser Verify hashes the same bytes the agent committed).
 * Used when the site reads the local DATA_DIR; with DATA_BRANCH_RAW_BASE set, receipts and Verify link straight
 * to raw GitHub instead and this route proxies the same files. Read-only, JSON/XML only, no listing.
 */
import { isValidRef, readImmutableText, readLiveText } from "@/lib/data";
import { ATTRIBUTION } from "@/lib/site";

const IMMUTABLE = /^(alerts|evidence|aftermath)\/|^runs\/\d{4}-\d{2}-\d{2}\/\d{4}\.(r\d+|a\d+\.observations|a\d+\.prev-state)\.json$/;

export async function GET(_req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const ref = path.join("/");
  if (!isValidRef(ref)) return new Response("Not found\n", { status: 404 });
  let text: string | null;
  try {
    text = IMMUTABLE.test(ref) ? await readImmutableText(ref) : await readLiveText(ref);
  } catch {
    return new Response("Data source unreachable\n", { status: 502, headers: { "x-data-attribution": ATTRIBUTION } });
  }
  if (text === null) return new Response("Not found\n", { status: 404, headers: { "x-data-attribution": ATTRIBUTION } });
  return new Response(text, {
    headers: {
      "content-type": ref.endsWith(".xml") ? "application/rss+xml; charset=utf-8" : "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": IMMUTABLE.test(ref) ? "public, max-age=31536000, immutable" : "public, max-age=60",
      "x-data-attribution": ATTRIBUTION,
      "x-content-type-options": "nosniff",
    },
  });
}
