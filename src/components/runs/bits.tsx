/** Layout pieces shared by /runs and /run/[slot]. Pure (server and client). */
import type { ReactNode } from "react";

export function Section({ id, title, aside, lede, children, className = "" }: { id: string; title: string; aside?: ReactNode; lede?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-labelledby={`${id}-title`} id={id} className={`mt-12 border-t border-line pt-8 ${className}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={`${id}-title`} className="face text-h2 font-bold">
          {title}
        </h2>
        {aside ? <div className="text-small text-muted">{aside}</div> : null}
      </div>
      {lede ? <p className="human mt-2 max-w-measure text-muted">{lede}</p> : null}
      <div className="mt-5">{children}</div>
    </section>
  );
}

/** A cell of a stat grid (put inside <dl className="grid gap-px ... bg-line">). */
export function Stat({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="min-w-0 bg-surface p-4 sm:p-5">
      <dt className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">{term}</dt>
      <dd className="mt-2">{children}</dd>
    </div>
  );
}

/** A labelled fact row (put inside <dl>). */
export function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-6 gap-y-1 border-b border-line py-3 sm:grid-cols-[12rem_minmax(0,1fr)]">
      <dt className="face text-small font-semibold text-muted">{term}</dt>
      <dd className="min-w-0 text-small">{children}</dd>
    </div>
  );
}

export function Tag({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "warning" | "fault" }) {
  const cls = tone === "warning" ? "border-warning text-warning" : tone === "fault" ? "border-fault text-fault" : "border-line-strong text-muted";
  return <span className={`face inline-flex items-center gap-1 rounded-pill border px-2 py-px text-[0.6875rem] font-semibold uppercase tracking-[0.06em] ${cls}`}>{children}</span>;
}

export function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-md border border-dashed border-line-strong p-5">
      <p className="face font-semibold">{title}</p>
      <p className="mt-1 text-small text-muted">{children}</p>
    </div>
  );
}
