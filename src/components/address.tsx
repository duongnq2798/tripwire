import { solscanAccount, solscanTx } from "@/lib/site";
import { truncateMiddle } from "@/lib/text";

type Props = { value: string; label?: string; className?: string; head?: number; tail?: number };

function Base58Link({ value, href, label, className = "", head = 4, tail = 4 }: Props & { href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={`ledger link whitespace-nowrap ${className}`}
      title={value}
      aria-label={`${label ? label + ": " : ""}${value} (opens Solscan)`}
      translate="no"
    >
      {truncateMiddle(value, head, tail)}
    </a>
  );
}

/** A Solana account (pool, wallet, mint, vault): truncated, mono, Solscan link; full value in title and label. */
export function Address(props: Props) {
  return <Base58Link {...props} href={solscanAccount(props.value)} />;
}

/** A transaction signature: truncated, mono, Solscan link; full value in title and label. */
export function Sig(props: Props) {
  return <Base58Link {...props} href={solscanTx(props.value)} />;
}

/**
 * A sha256 (hex): first 12 characters shown, full value in the title. Not a link. Screen readers get the label and
 * the full value as text (an aria-label on a plain span is not announced).
 */
export function Hash({ value, label = "sha256", className = "" }: { value: string; label?: string; className?: string }) {
  return (
    <span className={`ledger whitespace-nowrap ${className}`} translate="no">
      <span className="sr-only-text">
        {label}: {value}
      </span>
      <span aria-hidden="true" title={value}>
        {value.slice(0, 12)}…
      </span>
    </span>
  );
}
