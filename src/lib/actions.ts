/**
 * Solana Actions plumbing (Actions spec 2.4: https://solana.com/docs/advanced/actions).
 *
 * Tripwire's Action is read-only. It never returns a transaction and never asks anyone to sign: GET returns a
 * card with one input (a token mint), POST answers with type "post" and an inline next action that summarises the
 * removals Tripwire recorded for that mint in the last 24 hours, plus an external link to the evidence.
 *
 * Pure apart from `originOf` reading the environment: safe to import from route handlers and pages.
 */
import { formatPct } from "../../agent/render/format";
import { ATTRIBUTION, ATTRIBUTION_URL } from "./site";
import { truncateMiddle } from "./text";

export const ACTION_VERSION = "2.4";
export const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";

/** Path of the Action (GET card, POST answer). `/actions.json` maps `/check` to it. */
export const ACTION_PATH = "/api/actions/tripwire";
export const ACTION_OPEN_PATH = "/api/actions/tripwire/open";
export const ACTION_ICON_PATH = "/api/actions/tripwire/icon";

export const ACTION_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Action-Version, X-Blockchain-Ids",
  "Access-Control-Expose-Headers": "X-Action-Version, X-Blockchain-Ids",
  "X-Action-Version": ACTION_VERSION,
  "X-Blockchain-Ids": SOLANA_MAINNET,
  "X-Data-Attribution": ATTRIBUTION,
};

/** CORS for the plain JSON API (/api/check): open, read-only. */
export const API_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
  "X-Data-Attribution": ATTRIBUTION,
  "X-Content-Type-Options": "nosniff",
};

export function actionJson(body: unknown, status = 200, cache = "no-store"): Response {
  return Response.json(body, { status, headers: { ...ACTION_HEADERS, "cache-control": cache } });
}

/** Actions spec error shape: `{ message }` with a 4xx/5xx status. The attribution travels in the header. */
export function actionError(message: string, status = 400): Response {
  return actionJson({ message }, status);
}

export function actionOptions(): Response {
  return new Response(null, { status: 204, headers: ACTION_HEADERS });
}

export function apiOptions(): Response {
  return new Response(null, { status: 204, headers: API_HEADERS });
}

/**
 * The public origin for absolute URLs (Blink clients need absolute icon and link URLs).
 * SITE_URL wins, then Vercel's production URL, then the request's own origin.
 */
export function originOf(req: Request): string {
  const site = process.env.SITE_URL?.trim();
  if (site && /^https?:\/\//.test(site)) return site.replace(/\/+$/, "");
  const prod = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (prod) return `https://${prod}`;
  return new URL(req.url).origin;
}

/** Makes a site-relative path ("/data/…", "/alert/…") absolute; leaves absolute URLs alone. */
export function absolute(origin: string, pathOrUrl: string): string {
  return /^https?:\/\//.test(pathOrUrl) ? pathOrUrl : `${origin}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
}

/* ======================================================================
 * Action bodies (spec 2.4 shapes, typed loosely on purpose: no SDK)
 * ==================================================================== */

export const MINT_PATTERN = "^[1-9A-HJ-NP-Za-km-z]{32,44}$";

const MINT_PARAM = [
  {
    type: "text",
    name: "mint",
    label: "Token mint address",
    required: true,
    pattern: MINT_PATTERN,
    patternDescription: "A Solana token mint address (base58, 32 to 44 characters)",
  },
];

export interface ActionLink {
  type: "post" | "external-link";
  label: string;
  href: string;
  parameters?: typeof MINT_PARAM;
}

export interface ActionCard {
  type: "action";
  icon: string;
  title: string;
  description: string;
  label: string;
  links: { actions: ActionLink[] };
}

const READ_ONLY = "Read-only: nothing to sign, no transaction is ever returned.";
const NOT_PROOF = "A removal of liquidity is not proof of wrongdoing.";

/** GET /api/actions/tripwire: the card a Blink client shows. */
export function actionCard(origin: string): ActionCard {
  return {
    type: "action",
    icon: `${origin}${ACTION_ICON_PATH}`,
    title: "Tripwire: has liquidity left this token's pools?",
    description:
      "Paste a token mint. Tripwire answers from what its agent already recorded: liquidity removals in the last 24 hours on the PumpSwap and Meteora DAMM v2 pools it watches, each checked on Solana. " +
      `Scheduled every 15 minutes, not real-time. ${READ_ONLY} ${NOT_PROOF} ${ATTRIBUTION}.`,
    label: "Check",
    links: {
      actions: [{ type: "post", label: "Check", href: `${ACTION_PATH}?mint={mint}`, parameters: MINT_PARAM }],
    },
  };
}

/** The facts the POST summary needs (built by src/lib/check.ts from committed data only). */
export interface ActionSummaryInput {
  mint: string;
  watched: boolean;
  poolsWatched: number;
  removals: Array<{ sig: string; sharePct: number | null; quoteSymbol: string; status: "verified" | "pending" | "unverified" }>;
  openCases: number;
  asOfSlot: string | null;
}

/** Title and description of the inline answer. Counts and shares only; no untrusted text (no pool names). */
export function summaryText(s: ActionSummaryInput): { title: string; description: string; message: string } {
  const tail = `Scheduled every 15 minutes, not real-time${s.asOfSlot ? `; last run ${s.asOfSlot.slice(11)} UTC` : ""}. ${NOT_PROOF} ${ATTRIBUTION}.`;
  if (!s.watched) {
    const title = "Tripwire does not watch this token's pools";
    const description = `Mint ${truncateMiddle(s.mint)} has no PumpSwap or Meteora DAMM v2 pool among the busy pools Tripwire watches, so it has no record either way. No record is not a clean bill: see the limits. ${tail}`;
    return { title, description, message: title };
  }
  const n = s.removals.length;
  const verified = s.removals.filter((r) => r.status === "verified");
  if (n === 0) {
    const title = "No liquidity removals recorded in the last 24 hours";
    const description = `${plural(s.poolsWatched, "watched pool")} for mint ${truncateMiddle(s.mint)}. ${plural(s.openCases, "open case")}. ${tail}`;
    return { title, description, message: title };
  }
  const largest = verified.reduce<(typeof verified)[number] | null>((m, r) => (r.sharePct !== null && (m === null || (m.sharePct ?? -1) < r.sharePct) ? r : m), null);
  const title = `${plural(n, "liquidity removal")} in the last 24 hours`;
  const parts: string[] = [];
  if (largest && largest.sharePct !== null) {
    parts.push(`Largest: ${formatPct(largest.sharePct)} of a pool's ${largest.quoteSymbol} side in one transaction (${truncateMiddle(largest.sig)}).`);
  }
  const pending = s.removals.filter((r) => r.status === "pending").length;
  const unverified = s.removals.filter((r) => r.status === "unverified").length;
  if (pending || unverified) {
    parts.push(
      [`${verified.length} checked on Solana`, pending ? `${pending} waiting for the Solana RPC` : null, unverified ? `${unverified} not confirmed on Solana (not alerted)` : null]
        .filter(Boolean)
        .join(", ") + ".",
    );
  } else parts.push(n === 1 ? "Checked on Solana." : `All ${n} checked on Solana.`);
  parts.push(`${plural(s.openCases, "open case")}. Shares are Tripwire computations from each transaction's vault balances.`);
  return { title, description: `${parts.join(" ")} ${tail}`, message: title };
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** POST /api/actions/tripwire: type "post", an inline next action with the answer, never a transaction. */
export function actionPostResponse(origin: string, s: ActionSummaryInput) {
  const t = summaryText(s);
  return {
    type: "post" as const,
    message: t.message,
    links: {
      next: {
        type: "inline" as const,
        action: {
          type: "action" as const,
          icon: `${origin}${ACTION_ICON_PATH}?mint=${encodeURIComponent(s.mint)}`,
          title: t.title,
          description: t.description,
          label: "Open the evidence",
          links: {
            actions: [
              { type: "external-link", label: "Open the evidence", href: `${ACTION_OPEN_PATH}?mint=${encodeURIComponent(s.mint)}` },
              { type: "post", label: "Check another", href: `${ACTION_PATH}?mint={mint}`, parameters: MINT_PARAM },
            ] satisfies ActionLink[],
          },
        },
      },
    },
  };
}

/** The evidence page for a mint (the /check page renders every number there with its receipt). */
export function evidencePath(mint: string): string {
  return `/check?mint=${encodeURIComponent(mint)}#answer`;
}

export const ATTRIBUTION_FIELDS = { attribution: ATTRIBUTION, attributionUrl: ATTRIBUTION_URL } as const;
