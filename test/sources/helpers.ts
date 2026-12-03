/** Shared test helpers: load recorded fixtures (no network). */
import path from "node:path";
import { FixtureStore } from "../../agent/sources/fixtures";
import { eventsFromStoredBody } from "../../agent/sources/coingecko";
import type { ParsedTransaction } from "../../agent/sources/rpc";
import type { RemovalEvent } from "../../agent/types";

export const FIXTURES_DIR = path.join(__dirname, "..", "fixtures");
export const store = FixtureStore.load(FIXTURES_DIR);

export const POOLS = {
  buffet: "7ubHeKYycMAPennvz9HQwjrNxzcQr8Khz3SxHdih5G1X",
  zoth: "4aTpQ9jmsMSD26gaenDTy43F4CDZVJExEHi9bAWgyfjV",
  tit: "FHP4A65TT2yWPAYgbAyYEtaew1GSrDGKtrSNTqxH1U1Y",
  groklet: "5xN6mym4FMskUc9direQwiUjf5jULWxbHtRwwDq83evU",
  ansem: "FnzKY6x7entQ1eR3D225dQyT7ybfka4PskBMQhb8L3CC",
} as const;

export function removals(file: string, pool: string): RemovalEvent[] {
  return eventsFromStoredBody(store.byName(file), pool).filter((e): e is RemovalEvent => e.kind === "remove");
}

export function removal(file: string, pool: string, sigPrefix: string): RemovalEvent {
  const e = removals(file, pool).find((x) => x.txSig.startsWith(sigPrefix));
  if (!e) throw new Error(`no event ${sigPrefix} in ${file}`);
  return e;
}

export function tx(file: string): ParsedTransaction {
  return (store.byName(file).body as { result: ParsedTransaction }).result;
}

export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
