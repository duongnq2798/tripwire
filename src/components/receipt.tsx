import { useId, type ReactNode } from "react";
import { publicDataUrl, storedBodyRawKind } from "@/lib/data";
import { plainSource } from "@/lib/receipt-plain";
import { display, ORIGIN_LABEL, RECORD_LABEL, requestLine, type Receipt } from "@/lib/receipts";
import { ATTRIBUTION, ATTRIBUTION_URL, githubBlobUrl, solscanAccount, solscanTx } from "@/lib/site";
import { utcDateTime } from "@/lib/time";

/*
 * Receipts are server-rendered native popovers (`popover="auto"`): no client JS, light dismiss, Escape to close.
 * Their content uses phrasing elements only (span/a/code/button) so a <Num> can sit inside a paragraph.
 * Server components only (they read the data source to build stored-body links).
 */

const B = "block";

function Field({ name, children }: { name: string; children: ReactNode }) {
  return (
    <span className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-0.5 border-t border-line py-2 max-[420px]:grid-cols-1">
      <span className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">{name}</span>
      <span className="ledger min-w-0 text-small [overflow-wrap:anywhere]">{children}</span>
    </span>
  );
}

function rawValue(r: Receipt): string {
  if (r.value === null) return "null";
  return typeof r.value === "string" ? r.value : JSON.stringify(r.value);
}

function InputLine({ r }: { r: Receipt }) {
  return (
    <span className={`${B} py-1`}>
      <span className="ledger text-muted">{r.id}</span> <span className="face text-small">{r.label}</span>{" "}
      <span className="ledger text-small font-medium">= {display(r)}</span>{" "}
      <span className="face text-caption text-muted">
        ({ORIGIN_LABEL[r.origin]}
        {r.jsonPointer ? <>, <span className="ledger">{r.jsonPointer}</span></> : null})
      </span>
    </span>
  );
}

/**
 * Under "Body sha256": which field of the stored file that hash is over, so a reader who opens the stored body
 * knows what to hash. The stored `body` is re-serialised with sorted keys and never hashes to it.
 */
async function BodyHashNote({ bodyRef }: { bodyRef: string | null }) {
  if (!bodyRef?.startsWith("evidence/")) return null;
  const kind = await storedBodyRawKind(bodyRef).catch(() => null);
  if (!kind) return null;
  return (
    <span className={`${B} face mt-1 text-caption text-muted`}>
      {kind === "text"
        ? "The sha256 of the stored file's bodyText field (the exact response). Its body field is re-serialised with sorted keys and does not hash to it."
        : kind === "gzip"
          ? "The sha256 of the stored file's bodyTextGzipBase64 field, gunzipped (the full response; body is trimmed and re-serialised)."
          : "Stored before the 3 Dec storage fix without the raw response: this hash cannot be recomputed from the stored file, whose body field is re-serialised with sorted keys."}
    </span>
  );
}

/** The receipt content: what the value is, where it came from, how to check it. */
export function ReceiptBody({ r, popoverId }: { r: Receipt; popoverId?: string }) {
  const req = requestLine(r.request);
  const solscan = typeof r.value === "string" ? (r.unit === "signature" ? solscanTx(r.value) : r.unit === "address" ? solscanAccount(r.value) : null) : null;
  return (
    <span className={`${B} p-4 sm:p-5`}>
      <span className="flex items-start justify-between gap-3">
        <span className="face inline-flex items-center gap-2 rounded-pill border border-line-strong px-2.5 py-0.5 text-caption font-semibold uppercase tracking-[0.08em]">
          {r.origin === "record" && r.recordKind ? RECORD_LABEL[r.recordKind].origin : ORIGIN_LABEL[r.origin]}
        </span>
        {popoverId ? (
          <button type="button" popoverTarget={popoverId} popoverTargetAction="hide" className="press face rounded-pill px-2 py-0.5 text-small font-semibold text-muted hover:text-ink">
            Close
          </button>
        ) : null}
      </span>
      {/* Plain words first, for a reader who knows nothing about APIs; the technical fields follow unchanged. */}
      <span className={`${B} face mt-3 text-body [text-wrap:pretty]`}>{plainSource(r)}</span>
      <span className={`${B} face mt-3 text-small text-muted`}>{r.label}</span>
      <span className={`${B} ledger mt-1 text-title font-medium [overflow-wrap:anywhere]`}>{display(r)}</span>
      {display(r) !== rawValue(r) ? <span className={`${B} ledger mt-1 text-caption text-muted [overflow-wrap:anywhere]`}>raw value {rawValue(r)}</span> : null}

      <span className={`${B} mt-3`}>
        {r.origin === "computation" ? (
          <>
            <Field name="Formula">{r.formula ?? "n/a"}</Field>
            {r.inputs.length ? (
              <Field name="Inputs">
                {r.inputs.map((i) => (
                  <InputLine key={i.id} r={i} />
                ))}
              </Field>
            ) : null}
            {r.missingInputs.length ? <Field name="Earlier rows">{r.missingInputs.join(", ")}</Field> : null}
          </>
        ) : null}
        {r.origin === "coingecko" || r.origin === "solana-rpc" ? (
          <>
            <Field name="Request">{req ?? "n/a"}</Field>
            <Field name="JSON pointer">{r.jsonPointer ?? "n/a"}</Field>
            <Field name="Fetched">
              {r.fetchedAt ? (
                <>
                  {utcDateTime(r.fetchedAt)} <span className="text-muted">({r.fetchedAt})</span>
                </>
              ) : (
                "n/a"
              )}
            </Field>
            <Field name="Body sha256">
              {r.bodySha256 ?? "n/a"}
              <BodyHashNote bodyRef={r.bodyRef} />
            </Field>
          </>
        ) : null}
        {r.origin === "record" ? (
          <>
            <Field name="Record">{r.bodyRef}</Field>
            <Field name="JSON pointer">{r.jsonPointer ?? "n/a"}</Field>
            {r.recordHash ? <Field name={RECORD_LABEL[r.recordKind ?? "run"].hash}>{r.recordHash}</Field> : null}
          </>
        ) : null}
        {r.packId ? <Field name="Row">{`${r.id} in evidence/${r.packId.slice(0, 8)}…/pack.json`}</Field> : null}
      </span>

      <span className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-small">
        {r.bodyRef ? (
          <>
            <a className="link face font-semibold" href={publicDataUrl(r.bodyRef)} target="_blank" rel="noopener noreferrer">
              {r.origin === "record" ? (r.recordKind && r.recordKind !== "run" ? "Open the record" : "Open the run record") : "Open the stored body"}
            </a>
            <a className="link face text-muted" href={githubBlobUrl(r.bodyRef)} target="_blank" rel="noopener noreferrer">
              on GitHub
            </a>
          </>
        ) : null}
        {solscan ? (
          <a className="link face font-semibold" href={solscan} target="_blank" rel="noopener noreferrer">
            Solscan
          </a>
        ) : null}
      </span>

      <span className={`${B} face mt-4 border-t border-line pt-3 text-caption text-muted`}>
        {r.origin === "computation"
          ? "Tripwire computation, not a CoinGecko field. "
          : r.origin === "record"
            ? RECORD_LABEL[r.recordKind ?? "run"].note
            : r.origin === "coingecko"
              ? "As returned by CoinGecko; the API key is a header and is never stored. "
              : "As returned by the Solana RPC. "}
        <a className="link" href={ATTRIBUTION_URL} target="_blank" rel="noopener noreferrer">
          {ATTRIBUTION}
        </a>
      </span>
    </span>
  );
}

/**
 * A number (or any value) with its receipt. Renders the formatted value as a button that opens the receipt.
 * `r === null` renders "n/a" with no receipt: missing data is never shown as a value.
 */
export function Num({
  r,
  children,
  className = "",
  label,
  voice = "ledger",
}: {
  r: Receipt | null | undefined;
  children?: ReactNode;
  className?: string;
  label?: string;
  /** "ledger" (mono, default) for values in running text and tables; "readout" for one big headline figure. */
  voice?: "ledger" | "readout";
}) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  if (!r) return <span className={`${voice} text-muted ${className}`}>n/a</span>;
  const pid = `rc-${id}`;
  const shown = children ?? display(r);
  return (
    <>
      <button
        type="button"
        popoverTarget={pid}
        className={`${voice} cursor-pointer rounded-sm underline decoration-line-strong decoration-dotted decoration-1 underline-offset-[3px] hover:decoration-solid hover:decoration-current ${className}`}
        aria-label={`${label ?? r.label}: ${display(r)}. Show receipt`}
      >
        {shown}
      </button>
      <span popover="auto" id={pid} className="receipt" role="dialog" aria-label={`Receipt: ${r.label}`}>
        <ReceiptBody r={r} popoverId={pid} />
      </span>
    </>
  );
}
