/** Wordmark: a taut line with one trip in it, then the name. */
export function Wordmark({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <svg width="30" height="14" viewBox="0 0 30 14" aria-hidden="true" className="shrink-0">
        <path d="M1 4 H15 L17.5 11 H29" fill="none" stroke="var(--c-ink)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M20.5 1 L23.6 6.4 L17.4 6.4 Z" fill="var(--c-signal)" />
      </svg>
      <span className="face text-[1.125rem] font-bold leading-none tracking-[-0.01em]">Tripwire</span>
    </span>
  );
}
