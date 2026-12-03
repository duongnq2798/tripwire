"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ArrowRight } from "./icons";

/**
 * Renders Tripwire's Solana Action the way a Blink client does: GET the action for its card, POST a button with
 * an account, then show the inline next action the server returns. It calls the same public endpoints any client
 * would, so what you see is what the Action returns. The exchange is shown underneath, including the check that
 * no response carries a transaction.
 *
 * No wallet is involved: the POST body's `account` is a placeholder (the System Program address); Tripwire's
 * Action ignores it. Text in the card comes from Tripwire's own Action responses (no pool names) and is rendered
 * as text only.
 */

interface Param {
  name: string;
  label: string;
  required?: boolean;
  pattern?: string;
  patternDescription?: string;
}
interface Linked {
  type: string;
  label: string;
  href: string;
  parameters?: Param[];
}
interface ActionCard {
  icon: string;
  title: string;
  description: string;
  label: string;
  links?: { actions: Linked[] };
}
interface Exchange {
  method: "GET" | "POST";
  url: string;
  status: number;
  body: unknown;
}

type State = { status: "loading" } | { status: "ready"; card: ActionCard; kind: "start" | "answer" } | { status: "error"; message: string };

const PLACEHOLDER_ACCOUNT = "11111111111111111111111111111111";

export function BlinkPreview({ endpoint, initialMint = "" }: { endpoint: string; initialMint?: string }) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [busy, setBusy] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({ mint: initialMint });
  const [note, setNote] = useState<string | null>(null);
  const [log, setLog] = useState<Exchange[]>([]);
  const [attempt, setAttempt] = useState(0);
  const id = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let live = true;
    fetch(endpoint, { headers: { accept: "application/json" } })
      .then(async (r) => {
        const body = await r.json().catch(() => null);
        if (!live) return;
        setLog([{ method: "GET", url: endpoint, status: r.status, body }]);
        if (!r.ok || !body) throw new Error(String(r.status));
        setState({ status: "ready", card: body as ActionCard, kind: "start" });
      })
      .catch(() => live && setState({ status: "error", message: "The Action did not load. Check your connection and try again." }));
    return () => {
      live = false;
    };
  }, [endpoint, attempt]);

  useEffect(() => {
    if (state.status === "ready" && state.kind === "answer") titleRef.current?.focus();
  }, [state]);

  async function press(a: Linked) {
    setNote(null);
    let href = a.href;
    for (const p of a.parameters ?? []) {
      const v = (values[p.name] ?? "").trim();
      if (!v && p.required !== false) {
        setNote(`Fill in “${p.label}” first.`);
        return;
      }
      if (p.pattern && !new RegExp(p.pattern).test(v)) {
        setNote(p.patternDescription ? `${p.patternDescription}.` : `“${p.label}” is not valid.`);
        return;
      }
      href = href.replace(`{${p.name}}`, encodeURIComponent(v));
    }
    setBusy(a.label);
    try {
      const res = await fetch(href, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ account: PLACEHOLDER_ACCOUNT }),
      });
      const body = await res.json().catch(() => null);
      setLog((l) => [...l.slice(-3), { method: "POST", url: href, status: res.status, body }]);
      if (!res.ok) throw new Error((body as { message?: string } | null)?.message ?? "The Action answered with an error.");
      const b = body as { type?: string; externalLink?: unknown; links?: { next?: { type?: string; action?: ActionCard } } };
      if (b.type === "external-link" && typeof b.externalLink === "string") {
        const u = new URL(b.externalLink, window.location.href);
        if (u.protocol === "https:" || u.protocol === "http:") window.location.assign(u.toString());
        return;
      }
      const next = b.links?.next;
      if (next?.type === "inline" && next.action) setState({ status: "ready", card: next.action, kind: "answer" });
    } catch (e) {
      setNote(e instanceof Error ? e.message : "The Action answered with an error.");
    } finally {
      setBusy(null);
    }
  }

  if (state.status === "loading") return <BlinkSkeleton />;
  if (state.status === "error") {
    return (
      <div className="rounded-md border border-fault bg-surface p-5" role="alert">
        <p className="face font-semibold text-fault">{state.message}</p>
        <button type="button" onClick={() => (setState({ status: "loading" }), setAttempt((n) => n + 1))} className="press face mt-3 h-10 rounded-pill border border-line-strong px-4 text-small font-semibold hover:border-ink">
          Try again
        </button>
      </div>
    );
  }

  const { card, kind } = state;
  const host = hostOf(card.icon);
  const buttons = card.links?.actions ?? [];
  const noteId = `${id}-note`;
  const lastPost = [...log].reverse().find((x) => x.method === "POST");
  const hasTx = log.some((x) => x.body !== null && typeof x.body === "object" && "transaction" in (x.body as object));

  return (
    <div className="flex flex-col gap-3">
      <article
        key={card.title + kind}
        aria-busy={busy !== null}
        aria-labelledby={`${id}-title`}
        className="overflow-hidden rounded-md border border-line-strong bg-surface opacity-100 transition-opacity duration-[160ms] ease-out starting:opacity-0 motion-reduce:duration-[120ms]"
      >
        <p className="ledger flex items-center justify-between gap-2 border-b border-line bg-surface-2 px-4 py-2 text-[0.6875rem] text-muted">
          <span>Blink client preview</span>
          <span>{kind === "answer" ? "inline next action" : "GET card"}</span>
        </p>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={card.icon} alt="" width={600} height={600} className="block aspect-square w-full bg-bg" />
        <div className="p-4 sm:p-5">
          <p className="ledger text-caption text-muted">{host || " "} · Solana Action · read-only</p>
          <h3 id={`${id}-title`} ref={titleRef} tabIndex={-1} className="face mt-1 text-title font-semibold outline-none">
            {card.title}
          </h3>
          <p className="mt-2 text-small text-muted [overflow-wrap:anywhere]">{card.description}</p>
          <div className="mt-4 grid gap-2">
            {buttons.map((a) =>
              a.parameters?.length ? (
                <form
                  key={a.label + a.href}
                  className="flex flex-col gap-2 min-[420px]:flex-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void press(a);
                  }}
                >
                  {a.parameters.map((p) => (
                    <input
                      key={p.name}
                      id={`${id}-${p.name}`}
                      name={p.name}
                      aria-label={p.label}
                      aria-describedby={note ? noteId : undefined}
                      aria-invalid={note ? true : undefined}
                      placeholder={p.label}
                      value={values[p.name] ?? ""}
                      onChange={(e) => setValues((v) => ({ ...v, [p.name]: e.target.value }))}
                      spellCheck={false}
                      autoComplete="off"
                      autoCapitalize="off"
                      className="ledger h-11 w-full min-w-0 shrink-0 rounded-pill min-[420px]:w-auto min-[420px]:flex-1 min-[420px]:shrink border border-line-strong bg-bg px-4 text-small placeholder:text-muted"
                    />
                  ))}
                  <button type="submit" disabled={busy !== null} className="press face h-11 shrink-0 rounded-pill bg-ink px-5 text-small font-semibold text-on-ink disabled:opacity-60">
                    {busy === a.label ? "Reading the records…" : a.label}
                  </button>
                </form>
              ) : (
                <button
                  key={a.label + a.href}
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void press(a)}
                  className={`press face h-11 rounded-pill px-4 text-small font-semibold disabled:opacity-60 ${a.type === "external-link" ? "bg-ink text-on-ink" : "border border-line-strong hover:border-ink"}`}
                >
                  {busy === a.label ? "Opening…" : a.label}
                  {a.type === "external-link" ? <ArrowRight size={12} className="ml-1.5" /> : null}
                </button>
              ),
            )}
          </div>
          <p id={noteId} role="status" className={`mt-3 text-caption ${note ? "text-fault" : "sr-only-text"}`}>
            {note ?? (kind === "answer" ? card.title : "")}
          </p>
        </div>
      </article>

      <details className="rounded-md border border-line bg-surface px-4 py-3 text-small">
        <summary className="face cursor-pointer font-semibold">What the client sent and got back</summary>
        <p className="mt-2 text-caption text-muted">
          Every response so far: {hasTx ? <span className="font-semibold text-fault">a transaction field is present</span> : <span className="font-semibold text-verified">no transaction field</span>}. The POST body&rsquo;s account is a placeholder; no wallet is asked for or read.
        </p>
        {log.map((x, i) => (
          <div key={i} className="mt-3">
            <p className="ledger text-caption [overflow-wrap:anywhere]">
              {x.method} {x.url} · status {x.status}
            </p>
            {x.method === "POST" ? <pre className="ledger mt-1 overflow-x-auto rounded-sm bg-surface-2 p-2 text-[0.6875rem]">{JSON.stringify({ account: PLACEHOLDER_ACCOUNT })}</pre> : null}
            <pre className="ledger mt-1 max-h-64 overflow-auto rounded-sm bg-surface-2 p-2 text-[0.6875rem] whitespace-pre-wrap [overflow-wrap:anywhere]">{JSON.stringify(x.body, null, 2)}</pre>
          </div>
        ))}
        {!lastPost ? <p className="mt-3 text-caption text-muted">Press Check to see the POST and its answer.</p> : null}
      </details>
    </div>
  );
}

/** The Action's domain, as a Blink client shows it (from the absolute icon URL). */
function hostOf(u: string): string {
  try {
    return new URL(u).host;
  } catch {
    return "";
  }
}

/** Same footprint as the card (header strip, square picture, text, input), so nothing shifts when it loads. */
export function BlinkSkeleton() {
  return (
    <div aria-hidden="true" className="overflow-hidden rounded-md border border-line-strong bg-surface">
      <div className="h-[2.05rem] border-b border-line bg-surface-2" />
      <div className="aspect-square w-full bg-surface-2" />
      <div className="flex flex-col gap-2 p-4 sm:p-5">
        <div className="h-3 w-40 rounded-sm bg-surface-2" />
        <div className="h-6 w-4/5 rounded-sm bg-surface-2" />
        <div className="h-16 w-full rounded-sm bg-surface-2" />
        <div className="mt-2 h-11 w-full rounded-pill bg-surface-2" />
      </div>
    </div>
  );
}
