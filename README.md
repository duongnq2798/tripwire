# Tripwire

The liquidity under a young Solana token can leave in one transaction. Tripwire is an unattended agent that
watches the busiest PumpSwap and Meteora DAMM v2 pools every 15 minutes. It reads each pool's liquidity
removals from the CoinGecko API, checks every removal against the Solana transaction itself, decides with a
published, versioned rule set, and posts an alert in which every number opens a receipt (where it came from,
the stored response, its sha256). Each run is hash-chained to the one before. A removal of liquidity is not
proof of wrongdoing; Tripwire reports what happened and how it checked it.

AI Agents track, Long Tail (CoinGecko API x Superteam). Built from 3 Dec 2026. Data by CoinGecko API.

## Live

| What | Link |
|---|---|
| Site | https://tripwire-sol.vercel.app |
| A real alert (EPEPE / SOL, >99.9% of the SOL side removed in one tx) | [/alert/3ERLjBb9...](https://tripwire-sol.vercel.app/alert/3ERLjBb9gSutBYShb81k3gm7RvrgPXBa6rHwtZXj6Fej9124FCpM7i1E9CA3rUoJswLH6vxd8fsHGb63qzs12WL5) |
| Every scheduled slot, missed ones included | https://tripwire-sol.vercel.app/runs |
| The agent's output (runs, alerts, evidence, state) | [`data` branch](https://github.com/duongnq2798/tripwire/tree/data) |
| Agent wallet (signs the Memo anchors) | [9XgK...MEK on Solscan](https://solscan.io/account/9XgKnggGTLT6hySFdJk9ZW9aHdbaQd9PNWevL75nBMEK) |
| Feeds | [/feed.json](https://tripwire-sol.vercel.app/feed.json) (JSON Feed), [/feed.xml](https://tripwire-sol.vercel.app/feed.xml) (RSS) |

Status on 3 Dec 2026, 08:10 UTC: the data branch holds 3 runs. 04:52 and 07:37 UTC were started by hand;
08:07 was the first run dispatched by the ticker that keeps the 15-minute schedule. There are 61 alerts, 55 of
them backfilled from the 24 hours before a pool was first scanned. The agent wallet is not funded yet, so each
run's Memo anchor is "pending" (the send fails simulation and is retried next run); the run files and the hash
chain can be checked without it.

| Home | Alert, receipt open |
|---|---|
| ![Home page: the newest removal, its tripline and the Verify button](docs/readme/home.png) | ![Alert page with the receipt for the share removed: formula and the two Solana token balances it uses](docs/readme/alert-receipt.png) |
| **Run record after Verify** | **Check a token** |
| ![Run page after Verify: hash recomputed in the browser, chain walked back, anchor pending](docs/readme/run-verify.png) | ![Check page answer for one mint: removals in the last 24 hours, largest share, open cases](docs/readme/check-answer.png) |

## How it works

One cycle (`agent/run.ts`), run by GitHub Actions at :07, :22, :37 and :52 UTC:

1. **Universe.** Hourly, CoinGecko's megafilter lists Solana pools on `pumpswap` and `meteora-damm-v2` with at
   least $25,000 reserve and $50,000 24h volume, by volume, up to 5 pages (107 pools in the last run). Only SOL
   and USDC quote sides are in scope.
2. **Observe.** For each pool, `liquidity_events` (kind remove) back to the stored cursor. A pool seen for the
   first time is backfilled 24 hours; those alerts are labelled "backfilled".
3. **Verify.** Every new removal is checked against `getTransaction` (see "How Solana is used"). Only VERIFIED
   removals go on.
4. **Evidence.** The pool now (CoinGecko), vault balances and LP supply now (Solana), 5-minute OHLCV, and
   whether the remover sold the base token within 60 minutes. Every value becomes an evidence row with a receipt.
5. **Decide.** The pure `decide()` applies [policy v1](https://tripwire-sol.vercel.app/policy)
   (`agent/policy/policy.v1.json`): R1 PULL (at least $5,000 and 25% of the quote vault), R2 DRAIN (90% in one tx,
   or 75% compounded within 24 h), R3 repeat removals, R4 remover sold, R5 refill, D0 dispute flag. One case
   per (pool, remover).
6. **Aftermath.** 1 h and 24 h after an alert: vaults, reported reserve and price change, as a separate
   write-once record.
7. **Act.** Write evidence packs, alert files, the run file (hash-chained) and state, then commit to the
   `data` branch. A second phase writes the feeds, flushes the outbox (feed always; Discord and Telegram when
   configured, which the live deployment is not) and sends the Memo anchor.

**Schedule.** `.github/workflows/agent.yml` runs one cycle. GitHub's own cron did not fire for this repo, so
`.github/workflows/ticker.yml` keeps the schedule: it waits for each slot, dispatches `agent.yml`, dispatches the
watchdog hourly, and after about 5h20m starts a fresh copy of itself. A cron every 3 hours restarts the ticker if
the chain ever breaks. `watchdog.yml` opens a GitHub issue when the last good run is older than 45 minutes or
8 runs in a row are DEGRADED.

**Budget.** At most 150 CoinGecko calls per run, paced under 4 per second; work that does not fit rolls over to
the next run and the run file says so. The 07:37 and 08:07 runs each used all 150.

## Why you can trust its answers

- **Two sources for the core fact.** A removal must appear in CoinGecko's `liquidity_events` and be confirmed
  by its Solana transaction. Rules decide on the chain values. When CoinGecko's `volume_in_usd` differs from
  twice the chain quote-side USD by more than 3x either way, the alert is flagged DISPUTED and both are shown.
- **Receipts.** Every number on the site, in the feeds, the API and the MCP server links to its evidence row:
  the request (never with a key), the JSON pointer, `fetchedAt`, the sha256 of the stored response body, or for
  a Tripwire computation, the formula and its input rows.
- **Number lock for the narrator.** DeepSeek (`deepseek-flash`) only phrases the alert. It sees placeholders,
  never numbers; code fills the slots, and any digit, %, currency, address or intent word the model writes
  itself discards its text in favour of the template (`agent/render/numberlock.ts`). Decisions never depend on
  the model. CI renders every template against every fixture through the lock.
- **Replay.** Each run stores its decide() inputs with their hashes. `pnpm replay <slot>` re-runs the rules on
  them and diffs the findings; CI replays the last 24 runs of the data branch.
- **Hash chain and Memo.** Each run file carries `prevHash` and its own sha256 over canonical JSON. Each run's
  hash is written to Solana as `tripwire v1|{slot}|{hash}|alerts:{n}` once the wallet is funded.
  "Verify" on the site recomputes the hashes in your browser against the raw files on GitHub.
- **Honest states.** PENDING (RPC error, retried), UNVERIFIED (never alerts), n/a with the reason (never
  counted as "not sold"), DEGRADED runs, missed slots, "backfilled", and "anchor pending" are all shown as such.

## How CoinGecko API is used

All calls are made by the agent with the Pro API key in a header (`agent/lib/coingecko.ts`,
`agent/sources/coingecko.ts`). The site, the API route and the MCP server never call CoinGecko; they read the
committed data.

| Endpoint | Purpose | Where it shows |
|---|---|---|
| `GET /onchain/pools/megafilter` | Hourly universe: PumpSwap and DAMM v2 pools by reserve and 24h volume | Home ("107 busy pools"), the 24 h field, `/sources` |
| `GET /onchain/networks/solana/pools/{pool}/liquidity_events` | The removal events (and adds for open cases, rule R5), paged with `next_cursor` | Every alert; "CoinGecko and the chain, side by side" |
| `GET /onchain/networks/solana/pools/{pool}` | Reported reserve and price now | Alert brief ("CoinGecko's pool endpoint reports a reserve of ...") |
| `GET /onchain/networks/solana/pools/multi/{pools}` | Up to 30 pools per call: pinned or open-case pools missing from the megafilter pages, and reserve now for aftermath | "After the removal" |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute` | 5-minute candles: price before and after the removal | Alert evidence, "After the removal" |
| `GET /onchain/networks/solana/pools/{pool}/trades` | Did the remover sell the base token within 60 minutes (R4)? | "Why it alerted", evidence rows |

## How Solana is used

- **Verification of every removal** (`agent/sources/rpc.ts`, `getTransaction` jsonParsed): the transaction
  exists and `meta.err` is null; a signer equals the event's `tx_from_address`; the PumpSwap or DAMM v2 program
  is invoked; two token accounts not owned by the remover, holding the event's base and quote mints, decreased by
  the event's amounts within 0.5%; `blockTime` is within 120 s of the event. The share removed is computed from
  that transaction's own pre and post token balances.
- **Context reads:** `getTokenAccountBalance` for the vaults now, `getTokenSupply` for the PumpSwap LP mint,
  `getAccountInfo` for the pool's creator, and `getSignaturesForAddress` plus up to 20 of the remover's later
  transactions when CoinGecko trades do not cover the 60-minute window.
- **Memo anchor every run** (`agent/act/anchor.ts`): one transaction with the run hash. The only signing path
  refuses any transaction that invokes a program other than Memo or ComputeBudget, or whose fee payer is not the
  agent key. Before sending, the wallet's recent memos are checked so a run is never anchored twice.
- **Read-only Solana Action** (`/actions.json`, `/api/actions/tripwire`): a Blink that takes a mint and answers
  with the last 24 hours of removals. It never returns a transaction.
- **Browser Verify:** on `/run/[slot]` and alert pages, when a run has a memo signature, the page reads that
  transaction from public Solana RPC and compares the memo text, the signer and `meta.err`.

## For other agents

**HTTP**, CORS open, no key, answered from committed data only:

```console
$ curl https://tripwire-sol.vercel.app/api/check/BvtSU3qn8SGDbNF2Wtiz2PAwWZWrHWCRJTmcTMD7BYaC
{"mint":"BvtSU3qn8SGDbNF2Wtiz2PAwWZWrHWCRJTmcTMD7BYaC","watched":true,
 "window":{"hours":24,"from":"2026-12-02T07:58:07.446Z","to":"2026-12-03T07:58:07.446Z","on":"CoinGecko block_timestamp"},
 "pools":["4SAGmnYC2HZqGM69akSVWmhT2FU4RU1HjRCy6JXLArXb"],
 "removals24h":[{"sig":"3ERLjBb9...2WL5","sharePct":99.99999970821611,"quoteRemoved":333.123254582,
   "quoteSymbol":"SOL","verified":true,"severity":"CRITICAL","at":"2026-12-02T09:49:35Z",
   "quoteRemovedUsd":24112.05297608161,"backfilled":true,"disputed":false,
   "evidence":{"pack":"https://raw.githubusercontent.com/duongnq2798/tripwire/data/evidence/3ERLjBb9.../pack.json",
     "rows":{"sharePct":"e22","quoteRemoved":"e21","quoteRemovedUsd":"e31"}}, ...}],
 "openCases":[{"id":"d330bc69e1f1329f","state":"open","severity":"CRITICAL", ...}],
 "policyVersion":"v1","asOfSlot":"2026-12-03T07:37","attribution":"Data by CoinGecko API", ...}
```

**MCP server** (stdio, read-only, no key; tools `tripwire_feed`, `tripwire_check`, `tripwire_alert`,
`tripwire_verify`). Clone and `pnpm i` first. Details: [`mcp/README.md`](mcp/README.md).

```bash
# Claude Code (on Windows: -- cmd /c pnpm --silent --dir C:\path\to\tripwire mcp)
claude mcp add tripwire -- pnpm --silent --dir /absolute/path/to/tripwire mcp
```

Cursor (`~/.cursor/mcp.json`):

```json
{ "mcpServers": { "tripwire": {
  "command": "pnpm", "args": ["--silent", "--dir", "/absolute/path/to/tripwire", "mcp"],
  "env": { "DATA_BRANCH_RAW_BASE": "https://raw.githubusercontent.com/duongnq2798/tripwire/data" } } } }
```

**Solana Action:** `GET https://tripwire-sol.vercel.app/api/actions/tripwire` returns the card;
`POST .../api/actions/tripwire?mint=<mint>` returns the answer as an inline next action.

## Run it yourself

Prerequisites: Node 22 (what CI uses), pnpm 10, git.

```bash
git clone https://github.com/duongnq2798/tripwire && cd tripwire
pnpm i

# 1. Offline, no keys: one full cycle from recorded responses in test/fixtures
pnpm agent:once --fixtures       # writes .data/fixtures-run; 5 pools, 6 removals verified, 5 alerts
pnpm verify-chain --fixtures     # re-checks the hash chain and stored inputs
pnpm replay 2026-12-03T03:37 --fixtures   # re-runs decide(); "6/6 findings reproduced, 0 diffs"

# 2. Replay the live record
git clone --depth 1 --branch data https://github.com/duongnq2798/tripwire ../tripwire-data
DATA_DIR=../tripwire-data pnpm replay 2026-12-03T07:37   # "12/12 findings reproduced, 0 diffs"
DATA_DIR=../tripwire-data pnpm verify-chain              # also re-hashes every stored response body

# 3. The site, on live data or on your offline run
DATA_BRANCH_RAW_BASE=https://raw.githubusercontent.com/duongnq2798/tripwire/data pnpm dev
DATA_DIR=.data/fixtures-run pnpm dev

# 4. Live, with keys: copy .env.example to .env.local and set at least COINGECKO_API_KEY (Pro;
#    set COINGECKO_API_TIER=demo for a Demo key). Writes to .data.
pnpm agent:once
```

Also: `pnpm test`, `pnpm typecheck`, `pnpm build`, `pnpm watchdog`, `pnpm --silent mcp`.

**GitHub Actions** (to run your own copy):

1. Repository secrets: `COINGECKO_API_KEY` (required); optional `DEEPSEEK_API_KEY`, `SOLANA_RPC_URL`,
   `AGENT_KEYPAIR` (a fresh keypair holding only fee SOL), `DISCORD_WEBHOOK_URL`, `TELEGRAM_BOT_TOKEN`,
   `TELEGRAM_CHAT_ID`. Repository variable: `SITE_URL`.
2. Start the schedule once: `gh workflow run ticker.yml`. The first `agent` run creates the `data` branch.
3. Deploy the site (Vercel or any Next.js host) with `DATA_BRANCH_RAW_BASE` and `SITE_URL` set. The site holds
   no keys.

## Limits

Full list: [/limits](https://tripwire-sol.vercel.app/limits).

- Two DEXes only (PumpSwap and Meteora DAMM v2), and only pools that pass the megafilter thresholds or are
  pinned in `config/pinned.json`. Other pools of a token are not watched, so an empty answer is not a clean bill.
- Scheduled every 15 minutes, not real-time. In the 08:07 run, alerts were committed 77 to 968 seconds after
  the removal's block time.
- Public Solana RPC rate limits: the 07:37 run got six 429s on `getTransaction`; those removals stay PENDING and
  are retried next run.
- 150 CoinGecko calls per run. When the budget runs out, adds, context rows and aftermath records are deferred,
  and the run file lists what was skipped.
- A removal of liquidity is not proof of wrongdoing. Creators remove liquidity for ordinary reasons too.

## Built during Long Tail

Everything here was written from 3 Dec 2026, starting with the first commit. The only reused code is three
small client helpers (`agent/lib/http.ts`, `coingecko.ts`, `solana-rpc.ts`) copied from the author's other
entry and adapted: provenance, sha256 of every response body, pacing and call counting were added.

## Attribution

Data by CoinGecko API (https://www.coingecko.com/en/api). Severity, rules, shares and DISPUTED are Tripwire
computations, not CoinGecko fields.
