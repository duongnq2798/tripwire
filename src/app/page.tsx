// Placeholder until the site stage replaces it. Every surface carries the CoinGecko attribution.
export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-4 py-16">
      <h1 className="text-2xl font-semibold">Tripwire</h1>
      <p>
        An unattended agent that watches PumpSwap and Meteora DAMM v2 pools for liquidity removals, checks each one
        against the Solana transaction, and decides with a published rule set. Scheduled every 15 minutes, not
        real-time.
      </p>
      <p className="text-sm opacity-70">
        <a href="https://www.coingecko.com/en/api" className="underline">
          Data by CoinGecko API
        </a>
      </p>
    </main>
  );
}
