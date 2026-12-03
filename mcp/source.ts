/**
 * Read-only access to Tripwire's public data branch for the MCP server.
 *
 * Source, decided once from the environment:
 *  - DATA_BRANCH_RAW_BASE set: files come from that URL (any raw mirror of the data branch);
 *  - else TRIPWIRE_DATA_DIR (or DATA_DIR) set: files come from that local directory (the agent's output);
 *  - else the public data branch on GitHub raw (DEFAULT_RAW_BASE). No key is needed or accepted.
 *
 * Nothing here calls CoinGecko. The only other network call in the server is an optional Solana RPC
 * getTransaction for a run's memo signature (tools.ts), made only when a memo exists.
 */
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

export const DEFAULT_RAW_BASE = "https://raw.githubusercontent.com/duongnq2798/tripwire/data";
export const REPO_URL = "https://github.com/duongnq2798/tripwire";
export const DATA_BRANCH = "data";

export type DataSource = { kind: "remote"; base: string } | { kind: "local"; dir: string };

export function resolveSource(env: NodeJS.ProcessEnv = process.env): DataSource {
  const raw = env.DATA_BRANCH_RAW_BASE?.trim();
  if (raw) return { kind: "remote", base: raw.replace(/\/+$/, "") };
  const dir = env.TRIPWIRE_DATA_DIR?.trim() || env.DATA_DIR?.trim();
  if (dir) return { kind: "local", dir: path.resolve(dir) };
  return { kind: "remote", base: DEFAULT_RAW_BASE };
}

const REF_RE = /^[A-Za-z0-9_-][A-Za-z0-9_./-]*\.(json|xml)$/;

/** Data-branch refs are relative, forward-slash, no "." or ".." segments, .json or .xml. */
export function isValidRef(ref: string): boolean {
  return REF_RE.test(ref) && !ref.split("/").some((p) => p === ".." || p === "." || p === "");
}

export class DataUnreachableError extends Error {
  constructor(
    public ref: string,
    detail: string,
  ) {
    super(`data source unreachable for ${ref}: ${detail}`);
    this.name = "DataUnreachableError";
  }
}

/** Write-once files: alerts, evidence, aftermath, digests and archived run attempts never change once written. */
function isImmutable(ref: string): boolean {
  return /^(alerts|evidence|aftermath|digests)\//.test(ref) || /^runs\/.+\.r\d+\.json$/.test(ref);
}

const LIVE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 15_000;

export class DataReader {
  private cache = new Map<string, { at: number; text: string | null }>();

  constructor(public readonly source: DataSource = resolveSource()) {}

  /** Where a reader (human or agent) can open the stored file. Remote: the raw URL. Local: a file:// URL. */
  url(ref: string): string {
    if (!isValidRef(ref)) throw new Error(`invalid data ref "${ref.slice(0, 120)}"`);
    if (this.source.kind === "remote") return `${this.source.base}/${ref}`;
    return "file:///" + path.join(this.source.dir, ...ref.split("/")).replace(/\\/g, "/").replace(/^\/+/, "");
  }

  /** GitHub page of the file on the data branch (only meaningful when reading the public branch). */
  githubUrl(ref: string): string | null {
    if (this.source.kind !== "remote") return null;
    return `${REPO_URL}/blob/${DATA_BRANCH}/${ref}`;
  }

  describe(): { kind: "remote" | "local"; base: string } {
    return this.source.kind === "remote" ? { kind: "remote", base: this.source.base } : { kind: "local", base: this.source.dir };
  }

  /** Raw text of a file, or null when it does not exist. Throws DataUnreachableError on network/IO failure. */
  async text(ref: string): Promise<string | null> {
    if (!isValidRef(ref)) throw new Error(`invalid data ref "${ref.slice(0, 120)}"`);
    const hit = this.cache.get(ref);
    const now = Date.now();
    if (hit) {
      const fresh = isImmutable(ref) && hit.text !== null ? true : now - hit.at < LIVE_TTL_MS;
      if (fresh) return hit.text;
    }
    const text = await this.load(ref);
    this.cache.set(ref, { at: now, text });
    return text;
  }

  async json<T>(ref: string): Promise<T | null> {
    const t = await this.text(ref);
    if (t === null) return null;
    try {
      return JSON.parse(t) as T;
    } catch (e) {
      throw new Error(`corrupt JSON in ${ref}: ${(e as Error).message}`);
    }
  }

  /** Local mode only: file names in a data directory (null in remote mode: raw GitHub has no listing). */
  async list(dirRef: string): Promise<string[] | null> {
    if (this.source.kind !== "local") return null;
    try {
      return (await readdir(path.join(this.source.dir, ...dirRef.split("/")))).sort();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new DataUnreachableError(dirRef, (e as Error).message);
    }
  }

  private async load(ref: string): Promise<string | null> {
    if (this.source.kind === "local") {
      try {
        return await readFile(path.join(this.source.dir, ...ref.split("/")), "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw new DataUnreachableError(ref, (e as Error).message);
      }
    }
    let res: Response;
    try {
      res = await fetch(`${this.source.base}/${ref}`, {
        headers: { accept: "application/json, text/plain", "user-agent": "tripwire-mcp" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (e) {
      throw new DataUnreachableError(ref, (e as Error).message);
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new DataUnreachableError(ref, `HTTP ${res.status}`);
    return await res.text();
  }
}
