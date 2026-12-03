/**
 * Agent configuration from the environment.
 *
 * Secrets are read from process.env only; `loadLocalEnv()` loads `.env.local` (gitignored) for local runs.
 * Nothing here ever logs a secret value: `describeConfig()` reports presence and length only.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** apps/tripwire (the repo root), resolved from this file's location. */
export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Loads `.env.local` then `.env` from the app root into process.env (existing vars win). Safe to call twice. */
export function loadLocalEnv(root = APP_ROOT): void {
  for (const name of [".env.local", ".env"]) {
    const p = path.join(root, name);
    if (!existsSync(p)) continue;
    // Node >= 20.12 / 21.7: does not override variables that are already set.
    process.loadEnvFile(p);
  }
}

export interface AgentConfig {
  /** Root for runs/, state/, alerts/, evidence/, aftermath/, chain/ (the `data` branch checkout in Actions). */
  dataDir: string;
  coingecko: { apiKey: string | null; tier: "pro" | "demo" };
  solanaRpcUrl: string;
  deepseek: { apiKey: string | null; baseUrl: string; model: string; digestModel: string };
  /** Base58 secret key or JSON byte array of the fee-only Memo key. Null = anchoring "not configured". */
  agentKeypair: string | null;
  discordWebhookUrl: string | null;
  telegram: { botToken: string | null; chatId: string | null };
  /** Public raw base URL of the data branch, read by the site (e.g. https://raw.githubusercontent.com/o/r/data). */
  dataBranchRawBase: string | null;
  /** Hard cap on CoinGecko calls per run (spec section 6). */
  maxCoinGeckoCallsPerRun: number;
  /** Offline mode: read test/fixtures instead of the network (`pnpm agent:once --fixtures`). */
  fixtures: boolean;
}

const str = (v: string | undefined): string | null => {
  const t = v?.trim();
  return t ? t : null;
};

export function readConfig(env: NodeJS.ProcessEnv = process.env, opts: { fixtures?: boolean } = {}): AgentConfig {
  const dataDir = str(env.DATA_DIR) ?? path.join(APP_ROOT, ".data");
  return {
    dataDir: path.resolve(APP_ROOT, dataDir),
    coingecko: {
      apiKey: str(env.COINGECKO_API_KEY),
      tier: env.COINGECKO_API_TIER?.trim().toLowerCase() === "demo" ? "demo" : "pro",
    },
    solanaRpcUrl: str(env.SOLANA_RPC_URL) ?? "https://api.mainnet-beta.solana.com",
    deepseek: {
      apiKey: str(env.DEEPSEEK_API_KEY),
      baseUrl: str(env.DEEPSEEK_BASE_URL) ?? "https://api.deepseek.com",
      model: str(env.DEEPSEEK_MODEL) ?? "deepseek-flash",
      digestModel: str(env.DEEPSEEK_DIGEST_MODEL) ?? "deepseek-v4-pro",
    },
    agentKeypair: str(env.AGENT_KEYPAIR),
    discordWebhookUrl: str(env.DISCORD_WEBHOOK_URL),
    telegram: { botToken: str(env.TELEGRAM_BOT_TOKEN), chatId: str(env.TELEGRAM_CHAT_ID) },
    dataBranchRawBase: str(env.DATA_BRANCH_RAW_BASE),
    maxCoinGeckoCallsPerRun: Number(env.MAX_CG_CALLS_PER_RUN) > 0 ? Number(env.MAX_CG_CALLS_PER_RUN) : 150,
    fixtures: opts.fixtures ?? env.TRIPWIRE_FIXTURES === "1",
  };
}

/** Safe summary for logs: which secrets are present (with lengths), never their values. */
export function describeConfig(c: AgentConfig): Record<string, string> {
  const len = (v: string | null) => (v ? `set (len ${v.length})` : "not set");
  return {
    dataDir: c.dataDir,
    coingeckoKey: len(c.coingecko.apiKey),
    coingeckoTier: c.coingecko.tier,
    solanaRpc: (() => {
      try {
        return new URL(c.solanaRpcUrl).host;
      } catch {
        return "invalid";
      }
    })(),
    deepseekKey: len(c.deepseek.apiKey),
    agentKeypair: len(c.agentKeypair),
    discordWebhook: c.discordWebhookUrl ? "set" : "not set",
    telegram: c.telegram.botToken && c.telegram.chatId ? "set" : "not set",
    fixtures: String(c.fixtures),
  };
}
