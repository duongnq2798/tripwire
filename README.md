# Tripwire

The liquidity under a young Solana token can leave in one transaction. Tripwire is an unattended agent that
watches the busiest PumpSwap and Meteora DAMM v2 pools every 15 minutes. It reads each pool's liquidity
removals from the CoinGecko API, checks every removal against the Solana transaction itself, decides with a
published, versioned rule set, and posts an alert in which every number opens a receipt (where it came from,
the stored response, its sha256). Each run is hash-chained to the one before. A removal of liquidity is not
proof of wrongdoing; Tripwire reports what happened and how it checked it.

AI Agents track, Long Tail (CoinGecko API x Superteam). Built from 3 Dec 2026. Data by CoinGecko API.

> **Archived 19 Dec 2026.** The 15-minute schedule is off (`ticker.yml` and `watchdog.yml` disabled); the last
> run was 07:52 UTC on 19 Dec. The site is now static files built once from the `data` branch (`output: "export"`,
> no server, no cache that refreshes), so it costs nothing to keep online. To rebuild it: check out the `data`
> branch into a folder, then `DATA_DIR=<folder> PUBLIC_DATA_BASE=https://raw.githubusercontent.com/duongnq2798/tripwire/data SITE_URL=https://tripwire-sol.vercel.app npx next build`,
> wrap `out/` as `.vercel/output/static` (see `scripts/archive-output.mjs`) and run `npx vercel deploy --prebuilt --prod`.
> The coin check (`/check`) now looks a coin up in the archive in the browser; the JSON API and the Blink are gone.

## Live

| What | Link |
|---|---|
| Site | https://tripwire-sol.vercel.app |
| Demo video (2:50, with voice-over, recorded on the live site on 4 Dec 2026) | https://youtu.be/cqVyIscHXlw |
| A live alert (QOOMER / SOL, >99.9% of the SOL side removed in one tx, alert committed 68 s after the block) | [/alert/2qb1nj3g...](https://tripwire-sol.vercel.app/alert/2qb1nj3gtD8qmMA3kA1gZo9KhhJtv1bLYj44NYGoSL9BW1XCnuhZXffA6XMbqdWpqWkA7LwbE5YQ82feBkkMjypJ) |
| Every scheduled slot, missed ones included | https://tripwire-sol.vercel.app/runs |
| The agent's output (runs, alerts, evidence, state) | [`data` branch](https://github.com/duongnq2798/tripwire/tree/data) |
| Agent wallet (signs the Memo anchors) | [9XgK...MEK on Solscan](https://solscan.io/account/9XgKnggGTLT6hySFdJk9ZW9aHdbaQd9PNWevL75nBMEK) |
| Feeds | [/feed.json](https://tripwire-sol.vercel.app/feed.json) (JSON Feed), [/feed.xml](https://tripwire-sol.vercel.app/feed.xml) (RSS) |

Status on 4 Dec 2026, run of 18:22 UTC (a snapshot from the `data` branch's `index/runs.json` and
`index/alerts.json`; `/runs` is current):

- 140 runs since the first at 04:52 UTC on 3 Dec. Two were started by hand (04:52 and 07:37 on 3 Dec); the
  other 138 were dispatched by the ticker workflow that keeps the 15-minute schedule (see Schedule below).
- Of the 151 scheduled slots from 04:52 on 3 Dec to 18:22 on 4 Dec, 11 were missed, all on the morning of
  3 Dec: 05:07 to 07:22, before the ticker existed, and 07:52, the slot that passed while it was starting.
  None has been missed since 08:07 on 3 Dec.
- 106 runs OK and 34 DEGRADED. 33 of the 34 skipped pools at the 150-call CoinGecko cap and rolled them over to
  the next run (31 on 3 Dec, 08:52 to 22:52; 14:37 and 15:52 on 4 Dec, 1 and 3 pools); 07:37 on 3 Dec had 3
  verifications PENDING after Solana RPC 429s. 72 of the 74 runs on 4 Dec are OK.
- 437 alerts (405 CRITICAL, 9 WARNING, 23 NOTICE; 357 on PumpSwap, 80 on Meteora DAMM v2; 7 DISPUTED). 142
  are backfilled (the removal happened in the 24 hours before its pool was first scanned); the other 295 were
  caught on a scheduled check, committed 43 to 1,812 seconds after the removal's block time (median 632 s).
- Every run since 00:22 UTC on 4 Dec, 73 of 73, is anchored: its hash is in a Memo transaction signed by the
  agent wallet (the first: [5rF1FZ41...](https://solscan.io/tx/5rF1FZ41ZfQ4foxJGxRzffshMKWDca9kFLwzw3KRSeaegkPs1gjnd5ivfcu6bgNPmgMEmuj8LeHvKBBd9DhdwMC5)).
  The 66 runs before it read "anchor pending" (the wallet was not funded yet) and 04:52 on 3 Dec reads "not
  configured"; they are covered through the `prevHash` chain of the anchored runs.
- The last run watched 458 pools: it read 110 from CoinGecko, and 348 kept-on-watch pools were skipped because
  their Solana vault balances matched an earlier confirmed reading.

| Home | Alert, receipt open |
|---|---|
| ![Home page: the newest removal, its tripline and the Verify button](docs/readme/home.png) | ![Alert page with the receipt for the share removed: formula and the two Solana token balances it uses](docs/readme/alert-receipt.png) |
| **Run record after Verify** | **Check a token** |
| ![Run page after Verify: hash recomputed in the browser, chain walked back six runs, anchor pending](docs/readme/run-verify.png) | ![Check page answer for one mint: removals in the last 24 hours, largest share, open cases](docs/readme/check-answer.png) |

Screenshots: a production build reading the live data branch, 3 Dec 2026, 09:40 to 10:00 UTC (before the
agent wallet was funded, hence "anchor pending").

## How it works

One cycle (`agent/run.ts`), dispatched at :07, :22, :37 and :52 UTC:

1. **Universe.** Hourly, CoinGecko's megafilter lists Solana pools on `pumpswap` and `meteora-damm-v2` with at
   least $25,000 reserve and $50,000 24h volume, by volume, 5 pages of 20. Only SOL and USDC quote sides are in
   scope (97 of 100 rows at 08:52 UTC). A pool with an open case stays in the universe after it leaves the
   megafilter (21 such pools at 08:52), so the universe has held 118 pools since then.
2. **Observe.** For each pool, `liquidity_events` (kind remove, above $2,000 `volume_in_usd`) back to the
   stored cursor. A pool seen for the first time is backfilled 24 hours; those alerts are labelled "backfilled".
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
   configured, which the live deployment is not) and tries the Memo anchor.

**Schedule.** `.github/workflows/agent.yml` runs one cycle. GitHub's own cron is not dependable for this repo (it
started nothing on 3 Dec, and only four runs on 4 Dec, listed below), so `.github/workflows/ticker.yml` keeps the schedule: one
long-running job waits for each slot, dispatches `agent.yml`, dispatches `watchdog.yml` at :37, and after about
5h20m dispatches a fresh copy of itself (up to 5 attempts). What this does not cover, stated plainly:

- The ticker has handed itself over six times (13:07, 18:22 and 23:37 UTC on 3 Dec; 04:52, 10:07 and 15:22 UTC
  on 4 Dec). The first copy was started by hand at 07:52 UTC on 3 Dec.
- The backups that would restart a broken chain also depend on GitHub cron: `ticker.yml` has a 3-hourly cron
  and `watchdog.yml` an hourly one. Up to 18:30 UTC on 4 Dec, that cron started `ticker.yml` twice (06:57 and
  17:52 UTC on 4 Dec; both found a ticker already running and stood down) and `watchdog.yml` twice (06:19 and
  15:20 UTC on 4 Dec); every other watchdog run was dispatched by the ticker. So if the ticker stops, a restart
  may come hours later or not at all, until someone runs `gh workflow run ticker.yml`. The site still shows every missed slot on `/runs`.
- `watchdog.yml` opens a GitHub issue when the last healthy run is older than 45 minutes or 8 runs in a row are
  DEGRADED, and closes it when runs resume.

**Budget.** At most 150 CoinGecko calls per run, paced at 3.5 per second. The 07:37 and 08:07 runs used all
150; the runs from 08:22 to 09:37 used 130 to 141. When the budget runs out, the run file says what was skipped:

- pools not scanned roll over to the next run and are read first (3 pools at 08:52, all read at 09:07);
- add-event checks for pools with an open case (rule R5, refill) are deferred and checked first next run, but
  that backlog has grown every run, from 34 pools at 07:37 to 68 at 09:37, so R5 lags;
- CoinGecko context rows (pool now, OHLCV, trades) that do not fit are dropped, not deferred: those evidence rows
  are absent (86 calls at 04:52, 5 at 07:37). Decisions use the Solana transaction values, which this budget does
  not limit;
- aftermath records are deferred to the next run.

## Why you can trust its answers

- **Two sources for the core fact.** A removal must appear in CoinGecko's `liquidity_events` and be confirmed
  by its Solana transaction. Rules decide on the chain values. When CoinGecko's `volume_in_usd` differs from
  twice the chain quote-side USD by more than 3x either way, the alert is flagged DISPUTED and both are shown.
- **Receipts.** On the site, every number opens its evidence row: the request (never with a key), the JSON
  pointer, `fetchedAt`, the sha256 of the stored response body, or for a Tripwire computation, the formula and
  its input rows. The MCP server returns each number with the same receipt. `/api/check` names the evidence row
  for the five core fields of each removal (share, amount, USD, event time, verification status). Feed items are
  plain text and link to the alert page, where each number has its receipt.
- **Number lock for the narrator.** DeepSeek (`deepseek-flash`) only phrases the alert. It sees placeholders,
  never numbers; code fills the slots, and any digit, %, currency, address or intent word the model writes
  itself discards its text in favour of the template (`agent/render/numberlock.ts`). Decisions never depend on
  the model. CI renders every template against every fixture through the lock.
- **Replay.** Each run stores its decide() inputs with their hashes. `pnpm replay <slot>` re-runs the rules on
  them and diffs the findings; CI replays the last 24 runs of the data branch.
- **Hash chain and Memo.** Each run file carries `prevHash` and its own sha256 over canonical JSON. Since the
  wallet was funded (first anchor 00:22 UTC, 4 Dec 2026), each run's hash is written to Solana as `tripwire v1|{slot}|{hash}|alerts:{n}`. "Verify" on
  the site recomputes the hashes in your browser against the raw files on GitHub.
- **Honest states.** PENDING (RPC error, retried next run), UNVERIFIED (never alerts), n/a with the reason
  (never counted as "not sold"), DEGRADED runs, missed slots, "backfilled", and "anchor pending" are all shown as
  such.

## How CoinGecko API is used

All calls are made by the agent with the API key in a header (`agent/lib/coingecko.ts`,
`agent/sources/coingecko.ts`). The site, the API route and the MCP server never call CoinGecko; they read the
committed data.

| Endpoint | Purpose | Where it shows |
|---|---|---|
| `GET /onchain/pools/megafilter` | Hourly universe: PumpSwap and DAMM v2 pools by reserve and 24h volume | Home (pool count, which also includes pools kept for open cases), the 24 h field, `/sources` |
| `GET /onchain/networks/solana/pools/{pool}/liquidity_events` | The removal events (and adds for open cases, rule R5), paged with `next_cursor` | Every alert; "CoinGecko and the chain, side by side" |
| `GET /onchain/networks/solana/pools/{pool}` | Reported reserve and price now | Alert brief ("CoinGecko's pool endpoint reports a reserve of ...") |
| `GET /onchain/networks/solana/pools/multi/{pools}` | Up to 30 pools per call: pinned or open-case pools missing from the megafilter pages, and reserve now for aftermath | "After the removal" |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute` | 5-minute candles: price before and after the removal | Alert evidence, "After the removal" |
| `GET /onchain/networks/solana/pools/{pool}/trades` | Did the remover sell the base token within 60 minutes (R4)? | "Why it alerted", evidence rows |
| `GET /onchain/wallets/{address}/pnl?networks=solana` | The remover's swap record, read for the 1 h aftermath (from 9 Dec 2026): its buys and sells of the token, USD in and out, realized PnL on it and across all its tokens. Context only: no rule reads it | "After the removal", "One hour later" |

## How Solana is used

- **Verification of every removal** (`agent/sources/rpc.ts`, `getTransaction` jsonParsed): the transaction
  exists and `meta.err` is null; a signer equals the event's `tx_from_address`; the PumpSwap or DAMM v2 program
  is invoked; two token accounts not owned by the remover, holding the event's base and quote mints, decreased by
  the event's amounts within 0.5%; `blockTime` is within 120 s of the event. The share removed is computed from
  that transaction's own pre and post token balances.
- **Context reads:** `getTokenAccountBalance` for the vaults now, `getTokenSupply` for the PumpSwap LP mint,
  `getAccountInfo` on the pool (its origin and creator), and `getSignaturesForAddress` plus up to 20 of the
  remover's later transactions when CoinGecko trades do not cover the 60-minute window.
- **Memo anchor** (`agent/act/anchor.ts`): one transaction per run with the run hash. The only signing path
  refuses any transaction that invokes a program other than Memo or ComputeBudget, or whose fee payer is not the
  agent key. Before sending, the wallet's recent memos are checked so a run is never anchored twice. A memo that
  does not land is queued: each run tries its own memo plus up to 3 older ones, and the queue keeps the 16 newest
  unanchored runs (about 4 hours). A run that leaves the queue unanchored gets no memo of its own; it is covered
  only through the `prevHash` chain of a later anchored run. Before the wallet was funded
  (runs up to 00:07 UTC on 4 Dec), that is what happened to every run.
- **Read-only Solana Action** (`/actions.json`, `/api/actions/tripwire`): a Blink that takes a mint and answers
  with the last 24 hours of removals. It never returns a transaction.
- **Browser Verify:** on `/run/[slot]` and alert pages, when a run has a memo signature, the page reads that
  transaction from public Solana RPC and compares the memo text, the signer and `meta.err`.

## For other agents

**HTTP**, CORS open, no key, answered from committed data only. Output on 3 Dec 2026 at 09:35 UTC, trimmed.
The window is the 24 hours before the request, so this removal leaves `removals24h` after 4 Dec 09:06:57 UTC;
pick a mint from the newest alert on the home page to see a non-empty answer later.

```console
$ curl https://tripwire-sol.vercel.app/api/check/BXLPGo32629VMMocUNjdEEF3Ui4eVumdMbKiQnvvRdo1
{"mint":"BXLPGo32629VMMocUNjdEEF3Ui4eVumdMbKiQnvvRdo1","watched":true,
 "window":{"hours":24,"from":"2026-12-02T09:35:11.310Z","to":"2026-12-03T09:35:11.310Z","on":"CoinGecko block_timestamp"},
 "pools":["5M7pwK2GYSYzyxvm1Yf46rPPSCbfjbdG4g193cMqvMhQ"], ...
 "removals24h":[{"sig":"2qb1nj3g...jypJ","pool":"5M7pwK2GYSYzyxvm1Yf46rPPSCbfjbdG4g193cMqvMhQ",
   "sharePct":99.99999999755312,"quoteRemoved":163.473489829,"quoteSymbol":"SOL","verified":true,
   "severity":"CRITICAL","status":"verified","at":"2026-12-03T09:06:57Z","atKind":"event",
   "quoteRemovedUsd":10897.642086935535,"alerted":true,"backfilled":false,"disputed":false,
   "evidence":{"pack":"https://raw.githubusercontent.com/duongnq2798/tripwire/data/evidence/2qb1nj3g...jypJ/pack.json",
     "rows":{"sharePct":"e22","quoteRemoved":"e21","quoteRemovedUsd":"e31","event.blockTimestamp":"e6","verification.status":"e30"}}, ...}],
 "openCases":[{"id":"79ed6a839b2da052","pool":"5M7pwK2GYSYzyxvm1Yf46rPPSCbfjbdG4g193cMqvMhQ","state":"open","severity":"CRITICAL"}],
 "policyVersion":"v1","asOfSlot":"2026-12-03T09:22","attribution":"Data by CoinGecko API", ...}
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

Prerequisites: Node 22 or newer (CI uses 22; also tested on 24), pnpm 10, git. The commands below use a POSIX
shell (bash or zsh; on Windows, Git Bash or WSL). In PowerShell, set a variable first instead of the
`VAR=value cmd` prefix, for example `$env:DATA_DIR='../tripwire-data'; pnpm replay 2026-12-03T07:37`.

```bash
git clone https://github.com/duongnq2798/tripwire && cd tripwire
pnpm i                           # about 500 packages; takes a minute or two

# 1. Offline, no keys: one full cycle from recorded responses in test/fixtures
pnpm agent:once --fixtures       # writes .data/fixtures-run; 5 pools, 6 removals verified, 5 alerts
pnpm verify-chain --fixtures     # re-checks the hash chain and stored inputs
pnpm replay 2026-12-03T03:37 --fixtures   # re-runs decide(); "6/6 findings reproduced, 0 diffs"

# 2. Replay the live record
git clone --depth 1 --branch data https://github.com/duongnq2798/tripwire ../tripwire-data
DATA_DIR=../tripwire-data pnpm replay 2026-12-03T07:37   # "12/12 findings reproduced, 0 diffs"
DATA_DIR=../tripwire-data pnpm verify-chain              # also re-hashes every stored response body
DATA_DIR=../tripwire-data pnpm watchdog                  # {"stale":false,...} while the schedule runs

# 3. The site: run ONE of these (Next allows one dev server per directory), then open http://localhost:3000
DATA_BRANCH_RAW_BASE=https://raw.githubusercontent.com/duongnq2798/tripwire/data pnpm dev   # live data
DATA_DIR=.data/fixtures-run pnpm dev                                                        # your offline run

# 4. Live, with keys: copy .env.example to .env.local and set at least COINGECKO_API_KEY (a paid key; see
#    below). Writes to .data.
pnpm agent:once
```

What to expect along the way:

- `pnpm i` skips the install scripts of the packages listed in `pnpm-workspace.yaml` (none is needed), so
  pnpm prints no "Ignored build scripts" warning.
- `agent:once --fixtures` notes "9 requests had no recorded fixture (not counted as errors)": those requests
  were not captured when the fixtures were recorded, so the evidence rows they would fill are absent. Its publish line
  reads "outbox delivered 5 (feed 5) ... not configured: discord, telegram": the feed channel counts as delivered
  once the alert is in `feed.json`; nothing was posted anywhere.
- `verify-chain --fixtures` ends with a "warning - evidence/: 16 stored bodies carry no raw response text" line
  and exits 0. That is expected for fixtures: 16 of the 22 fixture bodies were recorded with their sha256 but
  without the raw text, so those hashes cannot be recomputed (the line before says "re-hashed 6/22").
  On the live clone the same command re-hashes every body (935 of 935 with runs up to 10:07 UTC).
- The first page load in `pnpm dev` compiles the route and can take up to a minute; later loads are fast.
- `/check` and `/api/check` look back 24 hours from now. The fixture removals happened between 2 Dec 06:12 and
  3 Dec 02:17 UTC, so `/check` shows fewer of them as time passes and none after 4 Dec 02:17 UTC (the newest is
  GROKLET / SOL, mint `8MTXq1qY2asMC5zn1UuK5P58Vtb4GHKpCEBLMXJPSimG`). Their alert and run pages keep working. All
  five fixture alerts are labelled "backfilled", because the fixture pools are scanned for the first time.
- Plain `pnpm dev` with no variable reads `./.data`, which only holds `fixtures-run/` after step 1, so the home
  page shows its empty state. Use one of the two lines in step 3.
- The agent needs a paid CoinGecko key (the project runs on an Analyst key). One run makes up to 150 calls at
  3.5 per second, which is above Demo rate limits. `COINGECKO_API_TIER=demo` only switches to the Demo host and
  is untested.

Also: `pnpm test` (30 files, 438 tests), `pnpm typecheck` (runs `next typegen` first), `pnpm build`,
`pnpm --silent mcp`.

**GitHub Actions** (to run your own copy):

1. Repository secrets: `COINGECKO_API_KEY` (required); optional `DEEPSEEK_API_KEY`, `SOLANA_RPC_URL`,
   `AGENT_KEYPAIR` (a fresh keypair holding only fee SOL), `DISCORD_WEBHOOK_URL`, `TELEGRAM_BOT_TOKEN`,
   `TELEGRAM_CHAT_ID`. Repository variable: `SITE_URL`.
2. Start the schedule once: `gh workflow run ticker.yml`. The first `agent` run creates the `data` branch.
3. Deploy the site (Vercel or any Next.js host) with `DATA_BRANCH_RAW_BASE` and `SITE_URL` set. The site holds
   no keys.

## Limits

Full list: [/limits](https://tripwire-sol.vercel.app/limits).

- Two DEXes only (PumpSwap and Meteora DAMM v2), and only pools that pass the megafilter thresholds, have an
  open case, or are pinned in `config/pinned.json`. Other pools of a token are not watched, so an empty answer is
  not a clean bill.
- Removal events under $2,000 `volume_in_usd` (CoinGecko's figure) are never fetched (policy
  `scope.minEventVolumeUsd`), so small removals never become alerts.
- Scheduled every 15 minutes, not real-time. The 295 alerts caught on a scheduled check up to 18:22 UTC on 4 Dec
  were committed 43 to 1,812 seconds after the removal's block time (median 632 s); the 142 backfilled ones
  can be up to a day older.
- The schedule depends on one self-renewing GitHub Actions job (see Schedule): if it stops, GitHub's cron
  backup may restart it hours later or not at all.
- Public Solana RPC rate limits: in the 07:37 run, six 429s on `getTransaction` left 3 removals PENDING; the
  08:07 run retried and verified all 3.
- 150 CoinGecko calls per run: context rows that do not fit are dropped, and pools that do not fit roll over to
  the next run (31 runs on 3 Dec and 2 on 4 Dec did that). The deferred add-event checks (rule R5) grew to 68 pools by 09:37 on
  3 Dec; with the later gates that skip pools whose vaults have not changed, the 13:22 run on 4 Dec deferred 1.
- Memo anchors: a run whose memo does not land within the 16-run retry queue (about 4 hours) never gets its own
  memo. The 67 runs before the wallet was funded have none.
- A removal of liquidity is not proof of wrongdoing. Creators remove liquidity for ordinary reasons too.

## Built during Long Tail

Everything here was written from 3 Dec 2026, starting with the first commit. The only reused code is three
small client helpers (`agent/lib/http.ts`, `coingecko.ts`, `solana-rpc.ts`) copied from the author's other
entry and adapted: provenance, sha256 of every response body, pacing and call counting were added.

## Attribution

Data by CoinGecko API (https://www.coingecko.com/en/api). Severity, rules, shares and DISPUTED are Tripwire
computations, not CoinGecko fields.
