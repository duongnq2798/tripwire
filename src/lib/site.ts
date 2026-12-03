/**
 * Site constants and public URLs. Safe for client and server (no secrets exist on the site: it never calls
 * CoinGecko and holds no key).
 */

export const ATTRIBUTION = "Data by CoinGecko API";
export const ATTRIBUTION_URL = "https://www.coingecko.com/en/api";

export const REPO_URL = "https://github.com/duongnq2798/tripwire";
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
