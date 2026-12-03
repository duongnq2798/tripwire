import type { Metadata } from "next";
import { DeadEnd } from "@/components/line-end";

export const metadata: Metadata = { title: "Nothing recorded here", robots: { index: false } };

export default function NotFound() {
  return (
    <DeadEnd eyebrow="Not found · 404" title="Nothing is recorded at this address.">
      <p>
        Tripwire only publishes what its scheduled runs recorded: alerts by transaction signature, runs by slot, pools by
        address. This address matches none of them. If a link from Tripwire led here, please report it from the footer.
      </p>
    </DeadEnd>
  );
}
