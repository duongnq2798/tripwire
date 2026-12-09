/**
 * The remover's trading record, from CoinGecko wallet PnL (GET /onchain/wallets/{address}/pnl?networks=solana,
 * Analyst+), read once for the 1 h aftermath record (alerts are never edited).
 *
 * Recorded as evidence rows with pointers into the stored response:
 *  - wallet: tokens CoinGecko has swap stats for, and the all-time realized PnL;
 *  - this token: swap buys and sells by the remover, USD bought and sold, realized PnL.
 * These are CoinGecko's figures about past swaps; they say nothing about intent and decide nothing (policy v1
 * never reads them).
 *
 * Storage: the body is trimmed to the summary and the row for the alert's token (other rows keep their place as
 * empty objects, so pointers stay valid); the full response text is kept gzip+base64 for re-hashing.
 */
import type { PackBuilder } from "./evidence";
import { pointer } from "./evidence";
import type { Trimmer } from "./sources/stored";
import type { Base58, StoredBody } from "./types";

/** Rows per page requested. A remover with more tokens than this may have its token row on a later page. */
export const PNL_PER_PAGE = 300;

export interface RemoverPnlValues {
  tokens: string | null;
  realizedUsd: string | null;
  tokenBuys: string | null;
  tokenSells: string | null;
  tokenBoughtUsd: string | null;
  tokenSoldUsd: string | null;
  tokenRealizedUsd: string | null;
}

interface PnlBody {
  data?: { attributes?: { total_tokens?: unknown; token_stats?: Array<{ network?: string; address?: string } | null> } };
}

const statsOf = (body: unknown) => {
  const s = (body as PnlBody | null)?.data?.attributes?.token_stats;
  return Array.isArray(s) ? s : null;
};

/** Keeps the summary and the alert token's row; every other row becomes {} (indices unchanged). */
export function trimPnlExcept(mint: Base58): Trimmer {
  return (body) => {
    const rows = statsOf(body);
    if (!rows) return null;
    let cleared = 0;
    rows.forEach((r, i) => {
      if (r && r.address !== mint && Object.keys(r).length) {
        rows[i] = {};
        cleared++;
      }
    });
    return cleared ? `data.attributes.token_stats: ${cleared} row(s) for other tokens emptied (index kept)` : null;
  };
}

/** Adds the evidence rows; returns their ids and the reasons for anything absent. */
export function observeRemoverPnl(b: PackBuilder, sb: StoredBody, mint: Base58): { values: RemoverPnlValues; reasons: string[] } {
  const reasons: string[] = [];
  const attrs = pointer("data", "attributes");
  const tokens = b.observe(sb, `${attrs}/total_tokens`, { key: "remover.pnl.tokens", label: "Tokens the remover swapped, all time (CoinGecko wallet PnL)", unit: "count" });
  const realized = b.observe(sb, `${attrs}/total_realized_pnl_usd`, { key: "remover.pnl.realizedUsd", label: "Remover's realized PnL from swaps, all tokens, all time (CoinGecko)", unit: "USD" });
  const values: RemoverPnlValues = {
    tokens: tokens?.id ?? null,
    realizedUsd: realized?.id ?? null,
    tokenBuys: null,
    tokenSells: null,
    tokenBoughtUsd: null,
    tokenSoldUsd: null,
    tokenRealizedUsd: null,
  };
  if (!tokens) reasons.push("remover.pnl: n/a, the response has no total_tokens");

  const rows = statsOf(sb.body) ?? [];
  const i = rows.findIndex((r) => r?.address === mint && (r.network === undefined || r.network === "solana"));
  if (i < 0) {
    const total = typeof tokens?.value === "number" ? tokens.value : null;
    reasons.push(
      total !== null && total > rows.length
        ? `remover.pnl.token: n/a, this token is not in the first ${rows.length} of ${total} rows CoinGecko returned`
        : "remover.pnl.token: CoinGecko recorded no swap of this token by the remover",
    );
    return { values, reasons };
  }
  const row = pointer("data", "attributes", "token_stats", i);
  const at = (field: string) => `${row}/${field}`;
  values.tokenBuys = b.observe(sb, at("total_buy_count"), { key: "remover.pnl.token.buys", label: "Remover's swap buys of this token (CoinGecko)", unit: "count" })?.id ?? null;
  values.tokenSells = b.observe(sb, at("total_sell_count"), { key: "remover.pnl.token.sells", label: "Remover's swap sells of this token (CoinGecko)", unit: "count" })?.id ?? null;
  values.tokenBoughtUsd = b.observe(sb, at("total_buy_usd"), { key: "remover.pnl.token.boughtUsd", label: "USD the remover spent buying this token in swaps (CoinGecko)", unit: "USD" })?.id ?? null;
  values.tokenSoldUsd = b.observe(sb, at("total_sell_usd"), { key: "remover.pnl.token.soldUsd", label: "USD the remover got selling this token in swaps (CoinGecko)", unit: "USD" })?.id ?? null;
  values.tokenRealizedUsd = b.observe(sb, at("realized_pnl_usd"), { key: "remover.pnl.token.realizedUsd", label: "Remover's realized PnL on this token from swaps (CoinGecko)", unit: "USD" })?.id ?? null;
  return { values, reasons };
}
