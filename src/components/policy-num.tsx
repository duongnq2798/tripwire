import { useId } from "react";
import { ATTRIBUTION, ATTRIBUTION_URL } from "@/lib/site";
import { policy, POLICY_BLOB_URL, POLICY_HISTORY_URL, POLICY_PATH, POLICY_SHA256, type PolicyValue } from "@/lib/policy-receipt";
import { utcDateTime } from "@/lib/time";

/*
 * A value from the published policy file, with its receipt (same native-popover pattern as <Num>, server
 * rendered, no client JS). The receipt names the file, the JSON pointer, the version, the canonical sha256 and
 * links to the file and its git history. Server component only.
 */

function Field({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <span className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-0.5 border-t border-line py-2 max-[420px]:grid-cols-1">
      <span className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">{name}</span>
      <span className="ledger min-w-0 text-small [overflow-wrap:anywhere]">{children}</span>
    </span>
  );
}

export function PolicyNum({ v, className = "" }: { v: PolicyValue; className?: string }) {
  const pid = `pv-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <>
      <button
        type="button"
        popoverTarget={pid}
        className={`ledger cursor-pointer rounded-sm underline decoration-line-strong decoration-dotted decoration-1 underline-offset-[3px] hover:decoration-solid hover:decoration-current ${className}`}
        aria-label={`${v.label}: ${v.shown}. Show receipt`}
      >
        {v.shown}
      </button>
      <span popover="auto" id={pid} className="receipt" role="dialog" aria-label={`Receipt: ${v.label}`}>
        <span className="block p-4 sm:p-5">
          <span className="flex items-start justify-between gap-3">
            <span className="face inline-flex items-center gap-2 rounded-pill border border-line-strong px-2.5 py-0.5 text-caption font-semibold uppercase tracking-[0.08em]">
              Policy {policy.version}
            </span>
            <button type="button" popoverTarget={pid} popoverTargetAction="hide" className="press face rounded-pill px-2 py-0.5 text-small font-semibold text-muted hover:text-ink">
              Close
            </button>
          </span>
          <span className="face mt-3 block text-body [text-wrap:pretty]">Where this comes from: Tripwire&rsquo;s published rule book, fixed in advance and the same for every run.</span>
          <span className="face mt-3 block text-small text-muted">{v.label}</span>
          <span className="ledger mt-1 block text-title font-medium">{v.shown}</span>
          {String(v.value) !== v.shown ? <span className="ledger mt-1 block text-caption text-muted">raw value {String(v.value)}</span> : null}
          <span className="mt-3 block">
            <Field name="File">{POLICY_PATH}</Field>
            <Field name="JSON pointer">{v.pointer}</Field>
            <Field name="Published">{utcDateTime(policy.publishedAt)}</Field>
            <Field name="sha256">
              {POLICY_SHA256} <span className="text-muted">(canonical JSON)</span>
            </Field>
          </span>
          <span className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-small">
            <a className="link face font-semibold" href={POLICY_BLOB_URL} target="_blank" rel="noopener noreferrer">
              Open the file on GitHub
            </a>
            <a className="link face text-muted" href={POLICY_HISTORY_URL} target="_blank" rel="noopener noreferrer">
              its history
            </a>
          </span>
          <span className="face mt-4 block border-t border-line pt-3 text-caption text-muted">
            A rule Tripwire set and published, not a CoinGecko field. Changing it changes the version.{" "}
            <a className="link" href={ATTRIBUTION_URL} target="_blank" rel="noopener noreferrer">
              {ATTRIBUTION}
            </a>
          </span>
        </span>
      </span>
    </>
  );
}
