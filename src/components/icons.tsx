/** Small stroke icons (1.6 px, round caps): drawn, so no glyph depends on the font subset. */
type P = { className?: string; size?: number };

export function ArrowRight({ className = "", size = 14 }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" className={`inline-block shrink-0 align-[-0.125em] ${className}`}>
      <path d="M2 7 H12 M8 3 L12 7 L8 11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function CheckMark({ className = "", size = 14 }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" className={`inline-block shrink-0 align-[-0.125em] ${className}`}>
      <path d="M2.5 7.5 L5.6 10.5 L11.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function CrossMark({ className = "", size = 14 }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" className={`inline-block shrink-0 align-[-0.125em] ${className}`}>
      <path d="M3.5 3.5 L10.5 10.5 M10.5 3.5 L3.5 10.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function DashMark({ className = "", size = 14 }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" className={`inline-block shrink-0 align-[-0.125em] ${className}`}>
      <path d="M3.5 7 H10.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}
