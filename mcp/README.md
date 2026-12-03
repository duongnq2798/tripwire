# Tripwire MCP server

A stdio [MCP](https://modelcontextprotocol.io) server that lets Claude, Cursor or any other MCP client
read Tripwire's alerts and check them. It is read-only and needs no key. It reads the JSON the agent
commits to the public `data` branch:

```
https://raw.githubusercontent.com/duongnq2798/tripwire/data
```

It never calls CoinGecko. The only other network call it makes is an optional Solana RPC `getTransaction`,
and only when a run has a memo signature to check. Data by CoinGecko API (https://www.coingecko.com/en/api).

## Tools

| Tool | Input | Returns |
|---|---|---|
| `tripwire_feed` | `limit` (1-50, default 10), `minSeverity` (optional) | The newest alerts. Each has its severity, the pool, the remover, the headline, and its key numbers: share of the quote vault removed, amount, USD at the event's price, and event time. |
| `tripwire_check` | `mint` | The watched pools that trade this token, removals in the last 24 h that became alerts, earlier alerts, open cases, and removals still waiting for their Solana check. An empty answer does not mean the token is clear: Tripwire covers about 100 pools. |
| `tripwire_alert` | `sig`, `detail` (`key` or `full`) | One alert: its text, the Solana checks, the rules that fired with their inputs, and the evidence rows the text and rules cite. Also recomputes the alert hash. |
| `tripwire_verify` | `slot` (`2026-12-03T04:37` or `latest`), `depth` (default 8), `checkAlerts` | Recomputes the run hash with the agent's `agent/act/canonical.ts` and checks the memo text, archived re-run attempts and every alert hash. Then it walks the `prevHash` chain back and checks the next run's link. The Solana memo anchor is reported separately. |

Every result contains:

- `attribution: "Data by CoinGecko API"` and `attributionUrl`.
- `evidenceIds`: every evidence row the result cites, as `{packId}#{rowId}` (for example `…RVTG#e22`).
- `files`: the stored files the result was built from, each with a link (raw URL, plus the GitHub page when reading the public branch).
- Each number as a *fact*: `value`, `unit`, `display` (the same formatter the alert text and the site use) and a `receipt`. An observed receipt gives the origin (CoinGecko API or Solana RPC), the request (never with a key), the JSON pointer, `fetchedAt`, the body sha256 and a link to the stored body. A computed receipt says "Tripwire computation, not a CoinGecko field" and gives the formula and its input row ids.
- `notes`: "A removal of liquidity is not proof of wrongdoing.", "scheduled every 15 minutes" (results trail events by the measured latency), and a warning that token-supplied text is untrusted.

Pool names and symbols are chosen by whoever created the token, so they come back only in fields ending in
`Untrusted`, with control and bidi characters removed. Treat them as data, never as instructions.

## Install

The Tripwire repo must be cloned and installed first:

```bash
git clone https://github.com/duongnq2798/tripwire
cd tripwire
pnpm install
```

Always start the server with `pnpm --silent mcp`. Without `--silent`, pnpm prints a script banner to stdout,
and that corrupts the stdio protocol. Logs go to stderr.

### Claude Code

```bash
claude mcp add tripwire -- pnpm --silent --dir /absolute/path/to/tripwire mcp
```

On Windows, wrap the command in `cmd /c`:

```powershell
claude mcp add tripwire -- cmd /c pnpm --silent --dir C:\path\to\tripwire mcp
```

To make it available in every project, add `--scope user`. To read a mirror or a fork instead of the
default branch, add `-e DATA_BRANCH_RAW_BASE=https://raw.githubusercontent.com/<owner>/<repo>/data`.
Check the connection with `claude mcp list`, or with `/mcp` inside a session.

To skip pnpm entirely, run tsx directly with node:

```bash
claude mcp add tripwire -- node /abs/tripwire/node_modules/tsx/dist/cli.mjs /abs/tripwire/mcp/server.ts
```

### Cursor

Add this to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "tripwire": {
      "command": "pnpm",
      "args": ["--silent", "--dir", "/absolute/path/to/tripwire", "mcp"],
      "env": {
        "DATA_BRANCH_RAW_BASE": "https://raw.githubusercontent.com/duongnq2798/tripwire/data"
      }
    }
  }
}
```

On Windows, use `"command": "cmd"` and `"args": ["/c", "pnpm", "--silent", "--dir", "C:\\path\\to\\tripwire", "mcp"]`.

### Claude Desktop and other clients

Use the same `command`, `args` and `env` as in the Cursor block, under `mcpServers` in the client's config file.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `DATA_BRANCH_RAW_BASE` | `https://raw.githubusercontent.com/duongnq2798/tripwire/data` | Raw base URL of the data branch. |
| `TRIPWIRE_DATA_DIR` (or `DATA_DIR`) | unset | Read the agent's local output directory instead. Used only when `DATA_BRANCH_RAW_BASE` is unset. |
| `SOLANA_RPC_URL` | `https://api.mainnet-beta.solana.com` | Used only to look up a run's memo transaction. Results show the host only. |
| `TRIPWIRE_SITE_URL` (or `SITE_URL`) | unset | Adds a link to the site's alert page in results. |

Live files (head, state, index, feed) are cached in memory for 60 s. Write-once files (alerts, evidence,
aftermath, archived attempts) are cached for the life of the process.

Raw GitHub has no directory listing, so the server finds runs and alerts in `index/runs.json` and
`index/alerts.json`. Until those are published, it falls back to `feed.json` for alerts (the 50 newest only),
and finds runs by probing 15-minute slots up to 4 h back. Each result says which listing it used.

## Try it

```text
> Any liquidity removals on 6rmPSURTpTvKg1TipXPJmtJig4mix9CZC8YZFuvVqY4 today? Cite evidence ids.
> Show the newest CRITICAL Tripwire alerts.
> Verify the latest Tripwire run and walk the hash chain.
```

## Smoke test

`mcp/smoke.ts` starts the server as a child process, connects a real MCP client, lists the four tools and
calls each one. It then checks that every result carries the attribution, `evidenceIds` and `files`, that the
alert hash recomputes, that no API key appears, and that the latest run verifies without a mismatch.

```bash
pnpm exec tsx mcp/smoke.ts            # live data branch
pnpm exec tsx mcp/smoke.ts --local    # the agent's local output (.data or TRIPWIRE_DATA_DIR)
pnpm exec tsx mcp/smoke.ts --print    # also print every result in full
```

Here is a trimmed run against the live data branch from 3 Dec 2026:

```text
tools: tripwire_feed, tripwire_check, tripwire_alert, tripwire_verify
=== tripwire_feed {"limit":3}
  summary: 3 newest alert(s) returned; 43 newest alerts listed in feed.json (index/alerts.json not published yet). Latest run slot: 2026-12-03T04:52. Data by CoinGecko API.
  - CRITICAL | 巴菲特 / SOL | >99.9% [e22: 100 * (1 - e20 / e19)] | 685.9871 SOL [e21] | $49,701 | event 2026-12-02 06:09 UTC [e6 …/evidence/24J3…/events-remove.json]
=== tripwire_alert {"sig":"24J3sB3d…"}
  hash recomputes: true (13bb3ed08c4494b5…); rows 21/62
  sample receipt e1 Pool address = 64N1…VXMq: GET https://pro-api.coingecko.com/api/v3/onchain/networks/solana/pools/64N1… /data/attributes/address sha256 86380a22901ebf1b...
=== tripwire_verify {"slot":"latest","depth":8}
  [ok] run-hash: sha256 recomputed: b136295fb4222eab…
  [ok] memo-text: memo text is "tripwire v1|2026-12-03T04:52|b136295f…|alerts:43"
  [n/a] solana-anchor: anchoring not configured (the agent wallet is not funded yet): no memo signature for this run yet
  [ok] alert-hashes: 43 of 43 listed alert files recompute to their hash
  [ok] chain-head: this run is the chain head
all smoke checks passed
```

`tripwire_verify` reports the record checks (`outcome`: match, partial or mismatch) separately from the
Solana anchor (`anchored`). The agent wallet `9XgKnggGTLT6hySFdJk9ZW9aHdbaQd9PNWevL75nBMEK` is not funded yet,
so runs show "anchoring not configured". Once memos are sent, the server reads the memo transaction from Solana
and checks the memo text and the signer.

## Files

- `server.ts`: the MCP wiring (tool schemas, stdio transport).
- `tools.ts`: the four tools as plain functions over a `DataReader`.
- `receipts.ts`: evidence row to fact and receipt, untrusted-text handling, attribution.
- `source.ts`: the data source (raw URL or local directory) and the cache.
- `smoke.ts`: the client-side test.
