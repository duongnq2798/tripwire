"use client";

/**
 * Narrated vs template brief. Both versions are server-rendered (with their receipts); this only chooses which
 * one is visible. No motion: it is a reading toggle, used back and forth.
 */
import { useId, useState, type ReactNode } from "react";

export function BriefToggle({
  narrated,
  template,
  narratedLabel,
}: {
  /** The published body (narrated by DeepSeek). */
  narrated: ReactNode;
  /** The template body for the same evidence. */
  template: ReactNode;
  narratedLabel: string;
}) {
  const [view, setView] = useState<"narrated" | "template">("narrated");
  const id = useId();
  const btn = (v: "narrated" | "template", label: string) => (
    <button
      type="button"
      aria-pressed={view === v}
      aria-controls={`${id}-${v}`}
      onClick={() => setView(v)}
      className={`press face min-h-9 rounded-pill px-3.5 text-small font-semibold ${view === v ? "bg-ink text-on-ink" : "text-muted hover:text-ink"}`}
    >
      {label}
    </button>
  );
  return (
    <div>
      <div role="group" aria-label="Which version of the brief" className="inline-flex flex-wrap gap-1 rounded-pill border border-line-strong p-1">
        {btn("narrated", narratedLabel)}
        {btn("template", "Template")}
      </div>
      <div id={`${id}-narrated`} hidden={view !== "narrated"} className="mt-5">
        {narrated}
      </div>
      <div id={`${id}-template`} hidden={view !== "template"} className="mt-5">
        {template}
      </div>
    </div>
  );
}
