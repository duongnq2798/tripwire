import type { Metadata } from "next";
import { DeadEnd } from "@/components/line-end";
import { DATA_BRANCH, REPO_URL } from "@/lib/site";

export const metadata: Metadata = { title: "Nothing recorded here", robots: { index: false } };

export default function NotFound() {
  return (
    <DeadEnd eyebrow="Not found · 404" title="Nothing is recorded at this address.">
      <p>
        Tripwire stopped checking on 19 December 2026 and this site is now an archive. It keeps the pages of the newest
        30 alerts, the pools they name and the last six hours of runs; older alerts, runs and pools are not pages here.
      </p>
      <p>
        Every record is still public, unchanged, in the{" "}
        <a className="link" href={`${REPO_URL}/tree/${DATA_BRANCH}`}>
          data branch on GitHub
        </a>
        : alerts in <span className="ledger">alerts/</span> by transaction signature, runs in{" "}
        <span className="ledger">runs/</span> by day and slot. Or look a coin up on <a className="link" href="/check">the check page</a>.
      </p>
    </DeadEnd>
  );
}
