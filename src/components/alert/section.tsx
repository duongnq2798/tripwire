import type { ReactNode } from "react";

/**
 * One section of a record page: a numbered instrument heading (product voice), an optional one-sentence
 * explainer (human voice), then the content. The number is a position on the page, not data.
 */
export function Section({
  id,
  index,
  title,
  lede,
  aside,
  children,
  className = "",
}: {
  id: string;
  index?: string;
  title: ReactNode;
  lede?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className={`scroll-mt-20 border-t border-line pt-8 ${className}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={`${id}-title`} className="face flex items-baseline gap-3 text-h2 font-bold">
          {index ? (
            <span aria-hidden="true" className="ledger text-small font-medium text-muted">
              {index}
            </span>
          ) : null}
          <span>{title}</span>
        </h2>
        {aside ? <div className="text-small text-muted">{aside}</div> : null}
      </div>
      {lede ? <p className="human mt-2 max-w-measure text-muted">{lede}</p> : null}
      <div className="mt-6">{children}</div>
    </section>
  );
}

/** Small uppercase label in the product voice. */
export function Eyebrow({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <span className={`face text-caption font-semibold uppercase tracking-[0.08em] text-muted ${className}`}>{children}</span>;
}

/** A pill tag (backfilled, disputed, ...). Words carry the meaning; colour is secondary. */
export function Tag({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "warning" | "verified" | "fault" }) {
  const cls =
    tone === "warning"
      ? "border-warning text-warning"
      : tone === "verified"
        ? "border-verified text-verified"
        : tone === "fault"
          ? "border-fault text-fault"
          : "border-line-strong text-muted";
  return (
    <span className={`face inline-flex items-center gap-1 rounded-pill border px-2 py-px text-[0.6875rem] font-semibold uppercase tracking-[0.06em] ${cls}`}>
      {children}
    </span>
  );
}

/** Pass / fail / not checked glyph + hidden word (never colour alone). */
export function CheckGlyph({ ok, className = "" }: { ok: boolean | null; className?: string }) {
  return (
    <span className={`inline-flex shrink-0 ${ok === true ? "text-verified" : ok === false ? "text-fault" : "text-muted"} ${className}`}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        {ok === true ? (
          <path d="M2.5 7.5 L5.6 10.5 L11.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        ) : ok === false ? (
          <path d="M3.5 3.5 L10.5 10.5 M10.5 3.5 L3.5 10.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        ) : (
          <path d="M3.5 7 H10.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        )}
      </svg>
      <span className="sr-only-text">{ok === true ? "passed" : ok === false ? "failed" : "not checked"}</span>
    </span>
  );
}
