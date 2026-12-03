/**
 * Smoke test: starts the stdio server as a child process, connects a real MCP client, lists the tools and
 * calls each one, then checks the invariants every result must hold (attribution, evidence ids, receipts).
 *
 *   pnpm exec tsx mcp/smoke.ts            # live data branch (DATA_BRANCH_RAW_BASE or the GitHub default)
 *   pnpm exec tsx mcp/smoke.ts --local    # the agent's local output (.data, or TRIPWIRE_DATA_DIR)
 *   add --print to print every result in full
 */
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = path.resolve(import.meta.dirname, "..");
const local = process.argv.includes("--local");
const printAll = process.argv.includes("--print");

const env: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "DATA_DIR" && k !== "TRIPWIRE_DATA_DIR") env[k] = v;
if (local) {
  delete env.DATA_BRANCH_RAW_BASE;
  env.TRIPWIRE_DATA_DIR = process.env.TRIPWIRE_DATA_DIR || path.join(root, ".data");
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), path.join(root, "mcp", "server.ts")],
  env,
  cwd: root,
  stderr: "inherit",
});
const client = new Client({ name: "tripwire-smoke", version: "0.1.0" });

type Out = { ok?: boolean; summary?: string; attribution?: string; evidenceIds?: string[]; files?: unknown[]; [k: string]: unknown };
let failures = 0;

function expect(cond: unknown, what: string) {
  if (!cond) {
    failures++;
    console.log(`  FAIL ${what}`);
  }
}

async function call(name: string, args: Record<string, unknown>): Promise<Out> {
  const t0 = Date.now();
  const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ type: string; text?: string }> };
  const texts = res.content.filter((c) => c.type === "text").map((c) => c.text ?? "");
  const out = JSON.parse(texts[texts.length - 1]) as Out;
  console.log(`\n=== ${name} ${JSON.stringify(args)} (${Date.now() - t0} ms)${res.isError ? " [isError]" : ""}`);
  console.log(`  summary: ${texts.length > 1 ? texts[0] : out.error}`);
  if (!res.isError) {
    expect(out.attribution === "Data by CoinGecko API", "attribution present");
    expect(Array.isArray(out.evidenceIds), "evidenceIds present");
    expect(Array.isArray(out.files), "files (receipt links) present");
    console.log(`  evidenceIds: ${out.evidenceIds!.length} (${out.evidenceIds!.slice(0, 4).join(", ")}${out.evidenceIds!.length > 4 ? ", ..." : ""}); files: ${out.files!.length}`);
  }
  if (printAll) console.log(JSON.stringify(out, null, 1));
  return out;
}

async function main() {
  await client.connect(transport);
  const tools = await client.listTools();
  console.log(`tools: ${tools.tools.map((t) => t.name).join(", ")}`);
  expect(tools.tools.length === 4, "four tools");

  const feed = await call("tripwire_feed", { limit: 3 });
  const items = (feed.items ?? []) as Array<{ id: string; pool: { baseMint: string; nameUntrusted: string }; facts: Record<string, { evidenceId: string; display: string; receipt: { kind: string; bodyUrl?: string; formula?: string } }> }>;
  expect(items.length > 0, "feed has items");
  for (const it of items) {
    const f = it.facts;
    console.log(
      `  - ${f["finding.severity"]?.display} | ${it.pool.nameUntrusted} | ${f.sharePct?.display} [${f.sharePct?.evidenceId}: ${f.sharePct?.receipt.formula}] | ${f.quoteRemoved?.display} [${f.quoteRemoved?.evidenceId}] | ${f.quoteRemovedUsd?.display} | event ${f["event.blockTimestamp"]?.display} [${f["event.blockTimestamp"]?.evidenceId} ${f["event.blockTimestamp"]?.receipt.bodyUrl}]`,
    );
  }
  const first = items[0];

  if (first) {
    const alert = await call("tripwire_alert", { sig: first.id });
    const integ = alert.integrity as { hashMatches: boolean; recomputedHash: string };
    expect(integ?.hashMatches === true, "alert hash recomputes");
    const ev = alert.evidence as { rowsReturned: number; rowsTotal: number; rows: Array<{ evidenceId: string; label: string; display: string; receipt: { kind: string; request?: string; jsonPointer?: string; bodySha256?: string } }> };
    console.log(`  hash recomputes: ${integ?.hashMatches} (${integ?.recomputedHash}); rows ${ev.rowsReturned}/${ev.rowsTotal}`);
    const obs = ev.rows.find((r) => r.receipt.kind === "observed");
    if (obs) console.log(`  sample receipt ${obs.evidenceId} ${obs.label} = ${obs.display}: ${obs.receipt.request} ${obs.receipt.jsonPointer} sha256 ${obs.receipt.bodySha256?.slice(0, 16)}...`);
    expect(!JSON.stringify(alert).match(/x[-_]cg[-_](pro|demo)[-_]api[-_]key/i), "no API key in result");

    await call("tripwire_check", { mint: first.pool.baseMint });
  }
  await call("tripwire_check", { mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" });
  await call("tripwire_alert", { sig: "1111111111111111111111111111111111111111111111111111111111111111" });

  const verify = await call("tripwire_verify", { slot: "latest", depth: 8 });
  const checks = (verify.checks ?? []) as Array<{ id: string; ok: boolean | null; detail: string }>;
  for (const c of checks) console.log(`  [${c.ok === true ? "ok" : c.ok === false ? "MISMATCH" : "n/a"}] ${c.id}: ${c.detail}`);
  console.log(`  outcome: ${verify.outcome}; chain: ${JSON.stringify((verify.chain as { end: string }).end)}`);
  expect(verify.outcome !== "mismatch", "latest run verifies (no mismatch)");

  const bad = await call("tripwire_verify", { slot: "not-a-slot" });
  expect(bad.ok === false, "invalid slot is an error");

  await client.close();
  console.log(failures ? `\n${failures} check(s) FAILED` : "\nall smoke checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch(async (e) => {
  console.error(e);
  await client.close().catch(() => {});
  process.exit(1);
});
