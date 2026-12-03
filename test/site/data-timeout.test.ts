/**
 * A stalled data branch must reach the designed "unreachable" state: fetchText bounds every remote read with a
 * timeout and reports it as DataUnreachableError (rendered by error.tsx and the API error JSON), instead of
 * leaving pages on their skeleton and API routes without a response.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheLife: () => {} }));

const { fetchText, DataUnreachableError } = await import("../../src/lib/data");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.DATA_BRANCH_RAW_BASE;
});

describe("fetchText (remote)", () => {
  it("turns a stalled response into DataUnreachableError within the timeout", async () => {
    process.env.DATA_BRANCH_RAW_BASE = "https://data.example/tripwire";
    // Accepts the request and never answers; only the abort signal ends it.
    globalThis.fetch = ((_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      })) as typeof fetch;
    const t0 = Date.now();
    await expect(fetchText("feed.json", 60)).rejects.toBeInstanceOf(DataUnreachableError);
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  it("keeps a 404 as null and a 5xx as unreachable", async () => {
    process.env.DATA_BRANCH_RAW_BASE = "https://data.example/tripwire";
    globalThis.fetch = (async (url: RequestInfo | URL) =>
      new Response("x", { status: String(url).endsWith("missing.json") ? 404 : 503 })) as typeof fetch;
    await expect(fetchText("missing.json", 1_000)).resolves.toBeNull();
    await expect(fetchText("feed.json", 1_000)).rejects.toBeInstanceOf(DataUnreachableError);
  });
});
