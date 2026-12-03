import { GlossaryTerm } from "@/components/glossary-term";

/**
 * The one anchor sentence (src/lib/anchor-copy.ts), with its words wired to the glossary. Use it for the first
 * mention on a page; later mentions can use the plain strings. The words match ANCHOR_NOT_YET / ANCHOR_DONE.
 */
export function AnchorSentence({ done = false }: { done?: boolean }) {
  return done ? (
    <>
      Tripwire&rsquo;s own log is <GlossaryTerm id="anchor">stamped</GlossaryTerm> on Solana&rsquo;s public ledger: this run&rsquo;s fingerprint is in a memo from the agent&rsquo;s{" "}
      <GlossaryTerm id="wallet">wallet</GlossaryTerm>.
    </>
  ) : (
    <>
      Tripwire&rsquo;s own log is not yet <GlossaryTerm id="anchor">stamped</GlossaryTerm> on Solana&rsquo;s public ledger: the agent&rsquo;s <GlossaryTerm id="wallet">wallet</GlossaryTerm> needs a few
      cents of <GlossaryTerm id="sol">SOL</GlossaryTerm> for the fee.
    </>
  );
}
