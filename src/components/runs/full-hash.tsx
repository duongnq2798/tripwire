/**
 * A sha256 shown in full (the chain is compared by eye): mono, groups of 8 on a fixed grid so two hashes stacked
 * above each other compare group by group. The drawn groups are aria-hidden; screen readers get one full copy.
 * Pure: server and client.
 */
export function FullHash({
  value,
  label,
  className = "",
  tone = "ink",
  cols = 8,
}: {
  value: string;
  label: string;
  className?: string;
  tone?: "ink" | "muted" | "verified" | "fault";
  /** Groups per row from `lg` (4 below `lg` always). Use 4 inside narrow cards. */
  cols?: 4 | 8;
}) {
  const groups = value.match(/.{1,8}/g) ?? [value];
  const toneCls = tone === "muted" ? "text-muted" : tone === "verified" ? "text-verified" : tone === "fault" ? "text-fault" : "text-ink";
  return (
    <span className={`ledger block text-caption sm:text-small ${toneCls} ${className}`} translate="no">
      <span className="sr-only-text">
        {label}: {value}
      </span>
      <span aria-hidden="true" className={`grid w-fit grid-cols-4 gap-x-[1ch] ${cols === 8 ? "lg:grid-cols-8" : ""}`} title={value}>
        {groups.map((g, i) => (
          <span key={i}>{g}</span>
        ))}
      </span>
    </span>
  );
}
