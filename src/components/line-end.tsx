import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowRight } from "./icons";

/**
 * A line that stops: the drawing for "nothing recorded here" (not found) and "could not be read" (error).
 * The hairline runs taut, then stops at a post; a fault cross marks an error. Static, no motion.
 */
export function LineEnd({ tone = "muted" }: { tone?: "muted" | "fault" }) {
  const stroke = tone === "fault" ? "var(--c-fault)" : "var(--c-muted)";
  return (
    <svg viewBox="0 0 320 40" preserveAspectRatio="none" className="block h-10 w-full max-w-sm" aria-hidden="true">
      <path d="M2 20 H210" fill="none" stroke="var(--c-ink)" strokeWidth="2" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      <path d="M214 20 H262" fill="none" stroke={stroke} strokeWidth="2" strokeDasharray="1 6" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      <path d="M268 8 V32" fill="none" stroke={stroke} strokeWidth="2" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      {tone === "fault" ? (
        <path d="M282 13 L296 27 M296 13 L282 27" fill="none" stroke={stroke} strokeWidth="2" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      ) : null}
    </svg>
  );
}

/** Page-level dead end: drawing, eyebrow, title, one sentence, ways out. Used by not-found and error. */
export function DeadEnd({
  eyebrow,
  title,
  tone = "muted",
  children,
  actions,
  links = DEFAULT_LINKS,
}: {
  eyebrow: string;
  title: string;
  tone?: "muted" | "fault";
  children: ReactNode;
  actions?: ReactNode;
  links?: ReadonlyArray<{ href: string; label: string }>;
}) {
  return (
    <main className="mx-auto w-full max-w-frame px-4 pb-16 sm:px-6">
      <section aria-labelledby="dead-end-title" className="flex max-w-2xl flex-col gap-4 pt-12 sm:pt-16 lg:pt-20">
        <LineEnd tone={tone} />
        <p className={`face text-caption font-semibold uppercase tracking-[0.08em] ${tone === "fault" ? "text-fault" : "text-muted"}`}>{eyebrow}</p>
        <h1 id="dead-end-title" className="face text-h1 font-bold">
          {title}
        </h1>
        <div className="max-w-measure text-lead text-muted">{children}</div>
        {actions ? <div className="mt-2 flex flex-wrap items-center gap-3">{actions}</div> : null}
        <ul className="face mt-4 flex flex-wrap gap-x-6 gap-y-2 border-t border-line pt-5 text-small font-semibold">
          {links.map((l) => (
            <li key={l.href}>
              <Link href={l.href} className="link inline-flex items-center gap-1">
                {l.label} <ArrowRight size={12} />
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

const DEFAULT_LINKS = [
  { href: "/", label: "Newest removals" },
  { href: "/runs", label: "Every run" },
  { href: "/check", label: "Check a token" },
  { href: "/limits", label: "What it cannot see" },
] as const;
