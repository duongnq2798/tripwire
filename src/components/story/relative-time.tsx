import { Num } from "@/components/receipt";
import type { Receipt } from "@/lib/receipts";
import { RelativeTimeText } from "./relative-time-text";

/**
 * A time shown as "14 min ago" (local time on hover). With a receipt `r` (an iso evidence row or record field) the
 * words open that receipt, which keeps the exact UTC value. Without one it is plain text: use that only for times
 * that are not data (e.g. "page built").
 * `nowMs` is the page's own clock (the cached render time), so server and client agree on the first paint.
 */
export function RelativeTime({ r, iso, nowMs, label, className = "" }: { r?: Receipt | null; iso?: string | null; nowMs: number; label?: string; className?: string }) {
  const value = iso ?? (r && typeof r.value === "string" ? r.value : r && r.unit === "unix-s" && typeof r.value === "number" ? new Date(r.value * 1000).toISOString() : null);
  if (!value) return <span className={`text-muted ${className}`}>n/a</span>;
  const text = <RelativeTimeText iso={value} nowMs={nowMs} />;
  if (!r) return <span className={className}>{text}</span>;
  return (
    <Num r={r} label={label} voice="ledger" className={`face ${className}`}>
      {text}
    </Num>
  );
}
