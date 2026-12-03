"use client";

/** Last-resort boundary (the root layout itself failed). Plain HTML; the stylesheet may not be available. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, padding: "48px 16px", fontFamily: "system-ui, sans-serif", background: "#f2f1ec", color: "#16181b" }}>
        <main style={{ maxWidth: 560, margin: "0 auto" }}>
          <p style={{ fontSize: 12, letterSpacing: "0.08em", textTransform: "uppercase", color: "#a1202f", fontWeight: 600 }}>Error</p>
          <h1 style={{ fontSize: 32, lineHeight: 1.1, margin: "8px 0 12px" }}>Tripwire could not be drawn.</h1>
          <p style={{ lineHeight: 1.6, color: "#565a60" }}>
            The site shell failed to render. Try again, or read the raw records on the data branch on GitHub.
          </p>
          <p style={{ display: "flex", gap: 16, alignItems: "center", marginTop: 20 }}>
            <button type="button" onClick={() => reset()} style={{ padding: "10px 18px", borderRadius: 999, border: 0, background: "#16181b", color: "#fbfaf7", fontWeight: 600 }}>
              Try again
            </button>
            <a href="https://github.com/duongnq2798/tripwire/tree/data" style={{ color: "#16181b" }}>
              Data branch
            </a>
          </p>
          {error.digest ? <p style={{ fontFamily: "ui-monospace, monospace", fontSize: 12, color: "#565a60" }}>code {error.digest}</p> : null}
          <p style={{ fontSize: 14, marginTop: 32 }}>
            <a href="https://www.coingecko.com/en/api" style={{ color: "#16181b" }}>
              Data by CoinGecko API
            </a>
          </p>
        </main>
      </body>
    </html>
  );
}
