import type { Metadata } from "next";
import Link from "next/link";
import { ArchiveCheck } from "@/components/archive-check";
import { GlossaryTerm } from "@/components/glossary-term";
import { ARCHIVE_NOTE } from "@/lib/site";

export const metadata: Metadata = {
  title: "Was my coin affected?",
  description:
    "Look a coin up in Tripwire's archive: liquidity removals it recorded and confirmed on Solana until it stopped checking on 19 December 2026. Read-only, nothing to sign. Data by CoinGecko API.",
};

/*
 * The archived check. Tripwire no longer runs, so this page cannot answer "in the last 24 hours". It looks the coin
 * up in the archive in the browser (src/components/archive-check.tsx) and says plainly that the answer stops on
 * 19 December 2026.
 */
export default function CheckPage() {
  return (
    <main className="mx-auto w-full max-w-frame px-4 pb-16 sm:px-6">
      <section aria-labelledby="check-title" className="flex max-w-[48rem] flex-col gap-4 pt-8 pb-10 sm:pt-12 lg:pt-14">
        <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">Archive · read-only · nothing to sign</p>
        <h1 id="check-title" className="face text-h1 font-bold">
          Was money pulled out of this <GlossaryTerm id="coin">coin</GlossaryTerm>&rsquo;s&nbsp;<GlossaryTerm id="pool">pots</GlossaryTerm>?
        </h1>
        <p className="max-w-measure text-lead">
          {ARCHIVE_NOTE} Paste the <GlossaryTerm id="mint">coin&rsquo;s ID</GlossaryTerm> to see every removal Tripwire recorded on it, each one confirmed on Solana&rsquo;s public ledger.
        </p>
        <ArchiveCheck />
        <p className="max-w-measure text-small text-muted">
          <span className="face font-semibold text-ink">Where to find the ID:</span> in Phantom, tap the coin, then copy its address. On CoinGecko or an exchange page it is the &ldquo;token address&rdquo; or &ldquo;contract&rdquo;. Or browse <Link href="/" className="link">the latest alerts</Link>.
        </p>
      </section>
    </main>
  );
}
