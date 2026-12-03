# Tripwire

An unattended agent that watches busy PumpSwap and Meteora DAMM v2 pools on Solana every 15 minutes, catches
liquidity being removed, checks each removal against the Solana transaction itself, and decides with a published,
versioned rule set. Every number carries a receipt; every run is hash-chained and anchored on Solana.

Data by CoinGecko API.

Status: agent integrated (universe, observe, verify, evidence, decide, act, aftermath, replay, watchdog, workflows).
The site and the full README (CoinGecko endpoint table, Solana usage, MCP, limits) come later.

## Layout

```
agent/
  types.ts        shared contracts (evidence, events, verification, policy, findings, cases, run/alert files, state)
  config.ts       env → AgentConfig (DATA_DIR defaults to ./.data); loadLocalEnv() reads .env.local
  constants.ts    program ids, mints, pool account layouts
  lib/            http.ts, coingecko.ts, solana-rpc.ts (copied from Thin Ice and adapted: provenance + sha256)
  run.ts          one cycle (UNIVERSE → OBSERVE → VERIFY → EVIDENCE → DECIDE → AFTERMATH → ACT) + publish phase
  cli.ts          once | publish | replay | replay-last | verify-chain | watchdog
  universe.ts  sources/  evidence.ts  policy/  render/  act/  aftermath.ts  digest.ts  replay.ts  watchdog.ts
.github/workflows/  agent.yml (cron 7,22,37,52) · watchdog.yml (hourly) · ci.yml (tests, number lock, replay-24)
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
pnpm agent:once              # one live cycle (needs COINGECKO_API_KEY), then publish (feeds, outbox, anchor)
pnpm agent:once --fixtures   # fully offline from test/fixtures, no keys; writes DATA_DIR/fixtures-run
pnpm agent:once --no-publish # phase 1 only (Actions commits, then runs `pnpm agent:publish`)
pnpm replay <slot>           # re-run decide() on a run's stored inputs; diff with the logged findings
pnpm replay-last 24          # the same for the last 24 runs (CI)
pnpm verify-chain            # check the run hash chain and stored inputs
pnpm watchdog                # is the last successful run older than 45 min?
```

Add `--fixtures` to replay / replay-last / verify-chain to target the offline run.

## Data layout (DATA_DIR = the `data` branch in Actions)

```
state/{universe,cursors,cases,seen,outbox,pending,anchor-pending}.json
runs/YYYY-MM-DD/HHMM.json (+ .observations.json, .prev-state.json; re-runs: HHMM.r1.json archive, HHMM.a2.* inputs)
alerts/{sig}.json  evidence/{sig}/*.json  aftermath/{sig}-{1h|24h}.json  digests/YYYY-MM-DD.json
chain/head.json  feed.json  feed.xml
```

Copy `.env.example` to `.env.local` for local runs. Never commit `.env.local`.
