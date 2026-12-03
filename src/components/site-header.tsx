import Link from "next/link";
import { Suspense } from "react";
import { Wordmark } from "./wordmark";
import { ArrowRight } from "./icons";
import { NavLinks, NavLinksStatic } from "./nav-links";
import policy from "../../agent/policy/policy.v1.json";

/**
 * Proof line (where the guarantee lives, linking to where it stops) + header. Not dismissible.
 * Phones: wordmark on one row, the five sections spread across the next (no hidden menu). From sm: one row.
 */
export function SiteHeader() {
  return (
    <header className="border-b border-line bg-bg">
      <div className="border-b border-line bg-surface-2">
        <p className="ledger mx-auto flex h-7 max-w-frame items-center px-4 text-[0.6875rem] text-muted sm:px-6">
          <span className="proof-wide" title={`Rules frozen in policy ${policy.version} · every number opens its receipt · each run is hash-chained to the one before (not yet stamped on Solana)`}>
            Fixed public rules · every number links to its source · any edit to past records is detectable ·{" "}
          </span>
          <span className="proof-narrow" title={`Policy ${policy.version} · receipts · hash-chained`}>
            Fixed rules · sourced numbers ·{" "}
          </span>
          <Link href="/limits" className="link ml-1 inline-flex items-center gap-1 text-ink">
            what it cannot see <ArrowRight size={11} />
          </Link>
        </p>
      </div>
      <nav aria-label="Main" className="mx-auto flex max-w-frame flex-col px-4 sm:h-14 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-6">
        <Link href="/" aria-label="Tripwire home" className="press -ml-1 flex h-12 w-fit items-center rounded-sm px-1 sm:h-auto sm:py-1">
          <Wordmark />
        </Link>
        <div className="border-t border-line sm:border-0">
          <Suspense fallback={<NavLinksStatic />}>
            <NavLinks />
          </Suspense>
        </div>
      </nav>
    </header>
  );
}
