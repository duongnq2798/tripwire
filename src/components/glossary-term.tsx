import { useId, type ReactNode } from "react";
import { glossaryEntry, type GlossaryEntry } from "@/lib/glossary";

/*
 * A word a newcomer may not know, with its plain meaning one tap away. The word keeps the surrounding voice and
 * gets a dotted underline; tapping it opens a native popover (no client JS, Escape and light dismiss for free)
 * that reads in this order: plain definition, everyday comparison, technical name, link to /glossary.
 *
 * Receipts (numbers) and terms (words) share the popover surface but not the trigger: receipts are mono values,
 * terms are words in running text with a wider-spaced dotted line and a "?" cursor.
 * Works in server and client components (phrasing elements only, so it can sit inside a paragraph).
 */

const B = "block";

export function GlossaryCard({ e, popoverId }: { e: GlossaryEntry; popoverId?: string }) {
  return (
    <span className={`${B} p-4 sm:p-5`}>
      <span className="flex items-start justify-between gap-3">
        <span className="face inline-flex items-center rounded-pill border border-line-strong px-2.5 py-0.5 text-caption font-semibold uppercase tracking-[0.08em]">
          Glossary
        </span>
        {popoverId ? (
          <button type="button" popoverTarget={popoverId} popoverTargetAction="hide" className="press face rounded-pill px-2 py-0.5 text-small font-semibold text-muted hover:text-ink">
            Close
          </button>
        ) : null}
      </span>
      <span className={`${B} face mt-3 text-title font-semibold`}>{e.term}</span>
      <span className={`${B} face mt-2 text-body`}>{e.plain}</span>
      <span className={`${B} human mt-2 text-body italic text-muted`}>{e.analogy}</span>
      <span className={`${B} mt-3 border-t border-line pt-3`}>
        <span className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">Technical term</span>
        <span className={`${B} face mt-1 text-small`}>{e.technical}</span>
      </span>
      <a className="link face mt-3 inline-block text-small font-semibold" href={`/glossary#${e.id}`}>
        All terms
      </a>
    </span>
  );
}

/**
 * `<GlossaryTerm id="pool">pots</GlossaryTerm>`: the children are the word as written on the page (default: the
 * entry's term). An unknown id renders the children as plain text (never a broken trigger).
 */
export function GlossaryTerm({ id, children, className = "" }: { id: string; children?: ReactNode; className?: string }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const e = glossaryEntry(id);
  if (!e) return <>{children}</>;
  const pid = `gl-${uid}`;
  return (
    <>
      <button
        type="button"
        popoverTarget={pid}
        aria-haspopup="dialog"
        className={`term cursor-help rounded-sm ${className}`}
        aria-label={`${typeof children === "string" ? children : e.term}: what it means`}
      >
        {children ?? e.term}
      </button>
      <span popover="auto" id={pid} className="receipt" role="dialog" aria-label={`Glossary: ${e.term}`}>
        <GlossaryCard e={e} popoverId={pid} />
      </span>
    </>
  );
}
