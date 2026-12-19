"use client";

import { DeadEnd } from "@/components/line-end";

/** Route-level error boundary: says what happened, what to do, and the error digest (never the raw message). */
export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <DeadEnd
      eyebrow="Error"
      tone="fault"
      title="This page could not be drawn."
      actions={
        <>
          <button
            type="button"
            onClick={() => reset()}
            className="press face inline-flex h-11 items-center rounded-pill bg-ink px-5 text-small font-semibold text-on-ink"
          >
            Try again
          </button>
          {error.digest ? <span className="ledger text-caption text-muted">code {error.digest}</span> : null}
        </>
      }
    >
      <p>
        Something failed while reading the data branch or rendering the record. Nothing is shown rather than something
        partial. Try again; this archive&rsquo;s pages do not change, so a reload usually fixes it.
      </p>
    </DeadEnd>
  );
}
