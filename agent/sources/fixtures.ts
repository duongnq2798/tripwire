/**
 * Offline transports backed by recorded StoredBody files (test/fixtures by default). Used by the tests and by
 * `pnpm agent:once --fixtures` (no network, no key).
 *
 * A recorded body is served with its RECORDED provenance (request, fetchedAt, bodySha256). `bodyText` is the
 * stored (possibly trimmed) body re-serialised, so its hash differs from `bodySha256` when the body was trimmed:
 * `bodySha256` stays the hash of what the API actually returned.
 *
 * Matching:
 *  - CoinGecko: same path and the same query params (order-insensitive).
 *  - RPC: same method and the same first param (signature / address / mint); the config object is ignored.
 * No match → FixtureMissingError (status 404), which the sources turn into an ERROR outcome.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { APP_ROOT } from "../config";
import type { Fetched, StoredBody } from "../types";
import type { CgTransport } from "./coingecko";
import type { RpcTransport } from "./rpc";

export const DEFAULT_FIXTURES_DIR = path.join(APP_ROOT, "test", "fixtures");

export class FixtureMissingError extends Error {
  readonly status = 404;
  constructor(what: string) {
    super(`no recorded fixture for ${what}`);
    this.name = "FixtureMissingError";
  }
}

export class FixtureStore {
  readonly bodies: StoredBody[];

  constructor(bodies: StoredBody[]) {
    this.bodies = bodies;
  }

  /** Loads every StoredBody (*.json with schema tripwire.body.v1) in `dir`. */
  static load(dir = DEFAULT_FIXTURES_DIR): FixtureStore {
    const bodies: StoredBody[] = [];
    for (const f of readdirSync(dir).sort()) {
      if (!f.endsWith(".json")) continue;
      const parsed = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as Partial<StoredBody>;
      if (parsed?.schema === "tripwire.body.v1") bodies.push(parsed as StoredBody);
    }
    return new FixtureStore(bodies);
  }

  /** The body whose `ref` ends with `name` (e.g. "buffet-tx.json"). Throws when absent. */
  byName(name: string): StoredBody {
    const sb = this.bodies.find((b) => b.ref === name || b.ref.endsWith("/" + name));
    if (!sb) throw new FixtureMissingError(name);
    return sb;
  }

  findCg(p: string, query: Record<string, string>): StoredBody | undefined {
    const want = queryKey(query);
    return this.bodies.find((b) => b.request.source === "coingecko" && b.request.path === p && queryKey(b.request.query ?? {}) === want);
  }

  findRpc(method: string, params: unknown[]): StoredBody | undefined {
    const first = JSON.stringify(params?.[0] ?? null);
    return this.bodies.find((b) => b.request.source === "solana-rpc" && b.request.method === method && JSON.stringify(b.request.rpcParams?.[0] ?? null) === first);
  }
}

function queryKey(q: Record<string, string>): string {
  return JSON.stringify(Object.entries(q).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Rebuilds a Fetched<T> from a StoredBody. For RPC, `data` is the envelope's `result` (as the live client returns). */
export function fetchedFromStored<T>(sb: StoredBody): Fetched<T> {
  const body = sb.body as { result?: unknown };
  const data = (sb.request.source === "solana-rpc" ? body?.result : sb.body) as T;
  return {
    data,
    provenance: { request: sb.request, fetchedAt: sb.fetchedAt, bodySha256: sb.bodySha256 },
    bodyText: JSON.stringify(sb.body),
  };
}

export function fixtureCgTransport(store: FixtureStore): CgTransport {
  return {
    async get<T>(p: string, query: Record<string, string>): Promise<Fetched<T>> {
      const sb = store.findCg(p, query);
      if (!sb) throw new FixtureMissingError(`GET ${p}`);
      return fetchedFromStored<T>(sb);
    },
  };
}

export function fixtureRpcTransport(store: FixtureStore): RpcTransport {
  return {
    host: "fixtures",
    async call<T>(method: string, params: unknown[]): Promise<Fetched<T>> {
      const sb = store.findRpc(method, params);
      if (!sb) throw new FixtureMissingError(`${method}(${typeof params?.[0] === "string" ? params[0] : "…"})`);
      return fetchedFromStored<T>(sb);
    },
  };
}
