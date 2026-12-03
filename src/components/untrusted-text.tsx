import { cleanUntrusted } from "@/lib/text";

/**
 * Text that came from outside Tripwire (pool names, token symbols). Cleaned, truncated, direction-isolated,
 * rendered in the ledger voice as a plain text node: never HTML, never a link.
 */
export function UntrustedText({ value, max = 48, className = "" }: { value: string | null | undefined; max?: number; className?: string }) {
  const clean = cleanUntrusted(value, max);
  if (!clean) return <span className={`ledger text-muted ${className}`}>(no name)</span>;
  return (
    <bdi className={`ledger ${className}`} translate="no">
      {clean}
    </bdi>
  );
}
