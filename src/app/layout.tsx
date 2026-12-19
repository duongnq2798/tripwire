import type { Metadata, Viewport } from "next";
import { Archivo, Martian_Mono, Source_Serif_4 } from "next/font/google";
import { ReceiptFocusGuard } from "@/components/receipt-focus";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { ARCHIVE_NOTE, publicOrigin } from "@/lib/site";
import "./globals.css";

/*
 * Type voices (docs/DESIGN.md section 4). next/font downloads the files at build time and serves them from this
 * site (no request to Google at runtime), with metric-adjusted fallbacks. All three are preloaded. The ledger mono
 * and the serif use font-display: optional (a late mono swap re-wraps receipts and cards: CLS 0.18 measured on a
 * throttled phone with "swap"); Archivo, the product voice, keeps "swap" (worst measured CLS 0.027 on the same
 * throttle, 0 on a normal connection) so the headline face is never dropped for a whole view.
 */
const archivo = Archivo({ variable: "--font-archivo", subsets: ["latin"], axes: ["wdth"], display: "swap" });
const sourceSerif = Source_Serif_4({ variable: "--font-source-serif", subsets: ["latin"], style: ["normal", "italic"], display: "optional" });
// The mono's fallback is a real monospace (not the metric-adjusted Arial next/font generates): when the optional
// face is not used (a cold visit, or a page such as the global 404 that gets no font preload), the ledger and every
// value still read as mono.
const martian = Martian_Mono({
  variable: "--font-martian",
  subsets: ["latin"],
  axes: ["wdth"],
  display: "optional",
  adjustFontFallback: false,
  fallback: ["ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "Liberation Mono", "Courier New", "monospace"],
});

/** Absolute base for OG images and canonical links: SITE_URL, then the canonical domain on Vercel, then localhost. */
function siteBase(): URL {
  return new URL(publicOrigin() ?? `http://localhost:${process.env.PORT ?? 3000}`);
}

export const metadata: Metadata = {
  metadataBase: siteBase(),
  title: { default: "Tripwire: money pulled out of new Solana coins, with receipts", template: "%s · Tripwire" },
  description:
    "A program that runs on its own every 15 minutes (not real-time). It catches money taken out of new coins' trading pots on Solana (PumpSwap and Meteora DAMM v2), confirms each removal on Solana's public ledger and shows where every number comes from. Data by CoinGecko API.",
  // The share images come from the file convention (app/opengraph-image.tsx, app/twitter-image.tsx); no images here.
  twitter: { card: "summary_large_image" },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f2f1ec" },
    { media: "(prefers-color-scheme: dark)", color: "#111214" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${archivo.variable} ${sourceSerif.variable} ${martian.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        <p className="face border-b border-line bg-surface-2 px-4 py-1.5 text-center text-caption text-muted sm:px-6">{ARCHIVE_NOTE}</p>
        <SiteHeader />
        {/* At least one viewport tall: the footer starts below the fold, so content streaming into a Suspense
            fallback never pushes a visible footer (CLS 0). */}
        <div id="main" className="flex min-h-[100svh] flex-1 flex-col">
          {children}
        </div>
        <SiteFooter />
        <ReceiptFocusGuard />
      </body>
    </html>
  );
}
