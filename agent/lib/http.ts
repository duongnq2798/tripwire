/**
 * HTTP helpers for the agent (copied from apps/thin-ice/src/lib/http.ts and adapted).
 *
 * Changes from Thin Ice:
 *  - `fetchRaw` returns the exact body text plus its sha256, so every response can become an evidence row.
 *  - `pacer` enforces a minimum spacing between calls (spec: <4 req/s CoinGecko, <5 req/s RPC).
 *  - Retries use backoff with jitter on 429/5xx and network errors (2 retries by default).
 *  - URLs are always redacted before they reach an error message.
 */
import { createHash } from "node:crypto";

export class HttpError extends Error {
  constructor(
    public status: number,
    /** URL with any key query param redacted. */
    public url: string,
    /** First 500 chars of the response body. */
    public body: string,
  ) {
    super(`HTTP ${status} from ${url}`);
    this.name = "HttpError";
  }
}

export interface RawResponse {
  status: number;
  /** Exact response body text (before any trimming). */
  bodyText: string;
  /** sha256 hex of `bodyText` encoded as UTF-8. */
  bodySha256: string;
  /** ISO-8601 UTC time the response finished arriving. */
  fetchedAt: string;
  /** Number of attempts made (1 = no retry). */
  attempts: number;
}

export interface FetchOpts extends RequestInit {
  timeoutMs?: number;
  retries?: number;
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Fetches a URL and returns the raw body with provenance. Throws HttpError on non-2xx after retries. */
export async function fetchRaw(url: string, init: FetchOpts = {}): Promise<RawResponse> {
  const { timeoutMs = 15_000, retries = 2, ...rest } = init;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...rest, signal: ctrl.signal, cache: "no-store" });
      const bodyText = await res.text();
      if (res.status === 429 || res.status >= 500) {
        lastErr = new HttpError(res.status, redact(url), bodyText.slice(0, 500));
        if (attempt < retries) await sleep(backoff(attempt, res.status === 429));
        continue;
      }
      if (!res.ok) throw new HttpError(res.status, redact(url), bodyText.slice(0, 500));
      return {
        status: res.status,
        bodyText,
        bodySha256: sha256Hex(bodyText),
        fetchedAt: new Date().toISOString(),
        attempts: attempt + 1,
      };
    } catch (e) {
      lastErr = e;
      if (e instanceof HttpError && e.status < 500 && e.status !== 429) throw e;
      if (attempt < retries) await sleep(backoff(attempt, false));
    } finally {
      clearTimeout(t);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** Convenience wrapper: parsed JSON only (no provenance). */
export async function getJson<T>(url: string, init: FetchOpts = {}): Promise<T> {
  const raw = await fetchRaw(url, init);
  return JSON.parse(raw.bodyText) as T;
}

/** Concurrency limiter (unchanged from Thin Ice). */
export function limiter(concurrency: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  const next = () => {
    if (active >= concurrency) return;
    const run = queue.shift();
    if (run) {
      active++;
      run();
    }
  };
  return function limit<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      queue.push(() => {
        fn()
          .then(resolve, reject)
          .finally(() => {
            active--;
            next();
          });
      });
      next();
    });
  };
}

/**
 * Serialises call starts so that at most `perSecond` calls begin per second.
 * Usage: `await pace();` before each request.
 */
export function pacer(perSecond: number) {
  const gap = Math.ceil(1000 / perSecond);
  let nextAt = 0;
  return async function pace(): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, nextAt);
    nextAt = at + gap;
    if (at > now) await sleep(at - now);
  };
}

export function redact(url: string): string {
  return url.replace(/(x_cg_(pro|demo)_api_key|api-key|apikey|api_key)=[^&]+/gi, "$1=REDACTED");
}

function backoff(attempt: number, rateLimited: boolean): number {
  const base = rateLimited ? 1000 : 400;
  return base * 2 ** attempt + Math.random() * 300;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
