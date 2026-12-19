/**
 * Site constants and public URLs. Safe for client and server (no secrets exist on the site: it never calls
 * CoinGecko and holds no key).
 */

export const ATTRIBUTION = "Data by CoinGecko API";
export const ATTRIBUTION_URL = "https://www.coingecko.com/en/api";

export const REPO_URL = "https://github.com/duongnq2798/tripwire";

/** The canonical public site. Vercel also serves the project's default *.vercel.app domain; links never use it. */
export const CANONICAL_SITE_URL = "https://tripwire-sol.vercel.app";

/**
 * The public origin for absolute URLs (OG images, canonical links, Blink icons, feeds): SITE_URL when set (it is,
 * on Vercel), then the canonical domain on any Vercel deployment, then Vercel's production URL, else null (the
 * caller falls back to the request's own origin or localhost). Server only in practice (reads the environment).
 */
export function publicOrigin(env: Record<string, string | undefined> = process.env): string | null {
  const site = env.SITE_URL?.trim();
  if (site && /^https?:\/\//.test(site)) {
    try {
      return new URL(site).origin;
    } catch {
      /* malformed: fall through */
    }
  }
  if (env.VERCEL === "1" || env.VERCEL_ENV) return CANONICAL_SITE_URL;
  const prod = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  return prod ? `https://${prod.replace(/^https?:\/\//, "").replace(/\/+$/, "")}` : null;
}
/**
 * The archive. The agent's last scheduled run was 07:52 UTC on 19 Dec 2026; that day the 15-minute schedule was
 * switched off (the owner's decision, to end the hosting bill) and the site became static files built once from
 * the data branch: no server, no cache that refreshes. Every page reads "now" as ARCHIVED_AT_MS, so no slot after
 * the stop is counted as missed and nothing is drawn as live.
 */
export const ARCHIVED_AT_MS = Date.parse("2026-12-19T08:00:00Z");
export const LAST_RUN_SLOT = "2026-12-19T07:52";
export const ARCHIVE_NOTE = "Tripwire stopped checking after its 07:52 UTC run on 19 December 2026. This is its record up to then.";

/** The data branch the agent commits to. */
export const DATA_BRANCH = "data";

/** Public address of the fee-only wallet that signs one Memo per run (not funded yet on 3 Dec). */
export const AGENT_WALLET = "9XgKnggGTLT6hySFdJk9ZW9aHdbaQd9PNWevL75nBMEK";

/** The 15-minute schedule: ticker.yml dispatches agent.yml at these minutes past the hour (UTC). */
export const SCHEDULE_LABEL = "every 15 minutes (:07, :22, :37, :52 UTC)";

export const solscanTx = (sig: string) => `https://solscan.io/tx/${encodeURIComponent(sig)}`;
export const solscanAccount = (addr: string) => `https://solscan.io/account/${encodeURIComponent(addr)}`;

/** Data-branch path → GitHub page for humans ("view on GitHub"). */
export const githubBlobUrl = (ref: string) => `${REPO_URL}/blob/${DATA_BRANCH}/${ref}`;
