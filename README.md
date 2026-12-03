# Tripwire

An unattended agent that watches busy PumpSwap and Meteora DAMM v2 pools on Solana every 15 minutes, catches
liquidity being removed, checks each removal against the Solana transaction itself, and decides with a published,
versioned rule set. Every number carries a receipt; every run is hash-chained and anchored on Solana.

Data by CoinGecko API.

Status: foundation stage (scaffold, shared contracts, API clients, Day 1 findings, recorded fixtures).
The full README (CoinGecko endpoint table, Solana usage, MCP, limits) comes later.

## Layout

```
agent/
  types.ts        shared contracts (evidence, events, verification, policy, findings, cases, run/alert files, state)
  config.ts       env → AgentConfig (DATA_DIR defaults to ./.data); loadLocalEnv() reads .env.local
  constants.ts    program ids, mints, pool account layouts
  lib/            http.ts, coingecko.ts, solana-rpc.ts (copied from Thin Ice and adapted: provenance + sha256)
scripts/
  probe-day1.ts       Day 1 probes (writes .data/probes, gitignored)
  record-fixtures.ts  records test/fixtures from live responses
docs/DAY1_FINDINGS.md
test/fixtures/        real recorded responses (see its README)
src/app/              site (Next.js 16)
```

## Scripts

```
pnpm test        # vitest
pnpm typecheck   # tsc --noEmit
pnpm build       # next build
pnpm agent:once  # one agent cycle (agent/cli.ts)
pnpm replay      # replay decide() for a stored run
```

Copy `.env.example` to `.env.local` for local runs. Never commit `.env.local`.
