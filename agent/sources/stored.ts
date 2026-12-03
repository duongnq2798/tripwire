/**
 * Turning a fetched response into a StoredBody (the format of evidence bodies and fixtures), plus the
 * trimming rules and an RFC 6901 pointer resolver.
 *
 * Trimming only deletes subtrees or per-row fields, never reorders, so a JSON pointer computed against the
 * full body stays valid for every value that was kept. `bodySha256` is always the hash of the FULL body text
 * as received (it cannot be recomputed from a trimmed body).
 */
import type { Fetched, RequestDescriptor, StoredBody } from "../types";

/** Mutates `body` in place; returns a note describing what was removed, or null when nothing was. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Trimmer = (body: any) => string | null;

/** getTransaction: drop log messages (large, not used for verification). Same rule as the fixture recorder. */
export const trimTx: Trimmer = (b) => {
  if (b?.result?.meta?.logMessages) {
    delete b.result.meta.logMessages;
    return "result.meta.logMessages deleted";
  }
  return null;
};

/** trades: delete per-row fields Tripwire does not read (all rows kept, so indices are unchanged). */
export const trimTrades: Trimmer = (b) => {
  if (!Array.isArray(b?.data)) return null;
  for (const t of b.data) {
    delete t.id;
    delete t.type;
    for (const k of ["price_from_in_currency_token", "price_to_in_currency_token", "is_anomalous", "block_number"]) delete t.attributes?.[k];
  }
  return "per row: id, type, attributes.{block_number,price_from_in_currency_token,price_to_in_currency_token,is_anomalous} deleted";
};

/** The default trimmer for a request (null = store the body as received). */
export function trimmerFor(request: RequestDescriptor): Trimmer | null {
  if (request.source === "solana-rpc" && request.method === "getTransaction") return trimTx;
  if (request.source === "coingecko" && request.path?.endsWith("/trades")) return trimTrades;
  return null;
}

/**
 * Builds the StoredBody for a fetched response. `ref` is where it will be stored
 * (e.g. "evidence/<sig>/tx.json"); evidence rows put it in `bodyRef`.
 * Pass `trim: null` to keep the full body; omit it to use `trimmerFor(request)`.
 */
export function toStoredBody<T>(f: Fetched<T>, ref: string, trim?: Trimmer | null): StoredBody {
  const body = JSON.parse(f.bodyText) as unknown;
  const t = trim === undefined ? trimmerFor(f.provenance.request) : trim;
  const note = t ? t(body) : null;
  return {
    schema: "tripwire.body.v1",
    ref,
    request: f.provenance.request,
    fetchedAt: f.provenance.fetchedAt,
    bodySha256: f.provenance.bodySha256,
    bodyBytes: Buffer.byteLength(f.bodyText, "utf8"),
    trimmed: note !== null,
    trimNote: note,
    body,
  };
}

/** Escapes one RFC 6901 reference token. */
export function pointerToken(s: string | number): string {
  return String(s).replace(/~/g, "~0").replace(/\//g, "~1");
}

/** Builds a pointer from tokens: ptr("result", "meta", "preTokenBalances", 2) → "/result/meta/preTokenBalances/2". */
export function ptr(...tokens: Array<string | number>): string {
  return tokens.map((t) => "/" + pointerToken(t)).join("");
}

/** Resolves an RFC 6901 pointer; returns undefined when any step is missing. "" is the whole document. */
export function resolvePointer(doc: unknown, pointer: string): unknown {
  if (pointer === "") return doc;
  if (!pointer.startsWith("/")) return undefined;
  let cur: unknown = doc;
  for (const raw of pointer.slice(1).split("/")) {
    const tok = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (cur === null || typeof cur !== "object") return undefined;
    if (Array.isArray(cur)) {
      if (!/^(0|[1-9]\d*)$/.test(tok)) return undefined;
      cur = cur[Number(tok)];
    } else {
      if (!Object.prototype.hasOwnProperty.call(cur, tok)) return undefined;
      cur = (cur as Record<string, unknown>)[tok];
    }
  }
  return cur;
}
