import type { ReactNode } from "react";
import type { EvidencePack, RenderedText } from "../../../agent/types";
import { Rc as Num } from "./rc";
import { UntrustedText } from "@/components/untrusted-text";
import { findRow, fromEvidence } from "@/lib/receipts";
import { ATTRIBUTION, ATTRIBUTION_URL } from "@/lib/site";
import { ruleListText } from "@/lib/rules";
import { humanizeIsoInText, lastIsoInText, utcTime } from "@/lib/time";

/**
 * Renders a template/narrated text from its slot source ("… removed {{e21}} from …"), so every number in the
 * prose is the evidence row itself, with its receipt. The filled `text` string is never rendered: if the slot
 * source and the pack disagree, the reader sees the pack's value.
 *
 * Untrusted rows (CoinGecko text such as the pool name) render through <UntrustedText> inside the receipt button.
 */
const SLOT_RE = /\{\{\s*([a-z][a-z0-9]*)\s*\}\}/gi;

/** When the text was written and when it is read: time-bound agent text is framed as of the alert, never as now. */
type Frame = { writtenAt?: string; nowMs?: number };

function Slot({ pack, id, frame }: { pack: EvidencePack; id: string; frame: Frame }) {
  const row = findRow(pack, id);
  const r = row && row.id === id ? fromEvidence(pack, id) : null;
  if (!r || !row) return <span className="ledger text-muted">n/a</span>;
  if (row.unit === "text" && row.source === "coingecko") {
    return (
      <Num r={r}>
        <UntrustedText value={typeof row.value === "string" ? row.value : null} />
      </Num>
    );
  }
  // Long text values (reasons such as "window still open until …") would make one unbreakable button in the
  // prose; show them as running text and cite the row with a compact evidence-id button instead. A timestamp in
  // them is shown in the page's UTC format (the receipt keeps the stored value), and text that names a time is
  // framed as written at alert time, with a note once that time has passed.
  // Rule lists use the site's rule names (src/lib/rules.ts); the receipt keeps the agent's text as stored.
  const isRuleList = row.key === "finding.rules" && typeof row.value === "string";
  if (row.unit === "text" && typeof row.value === "string" && (row.value.length > 24 || isRuleList)) {
    const until = lastIsoInText(row.value);
    const framed = until !== null && frame.writtenAt;
    const passed = framed && frame.nowMs !== undefined && frame.nowMs > until;
    return (
      <>
        <span>
          {framed ? `as of the run start (${utcTime(frame.writtenAt!)}): ` : null}
          {isRuleList ? ruleListText(row.value) : humanizeIsoInText(row.value)}
          {passed ? "; that time has since passed, and the alert is never edited" : null}
        </span>{" "}
        <Num r={r} className="text-caption text-muted">
          {id}
        </Num>
      </>
    );
  }
  return <Num r={r} />;
}

function renderLine(line: string, pack: EvidencePack, key: string, frame: Frame = {}): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of line.matchAll(SLOT_RE)) {
    const at = m.index ?? 0;
    if (at > last) out.push(line.slice(last, at));
    out.push(<Slot key={`${key}-${i++}`} pack={pack} id={m[1]} frame={frame} />);
    last = at + m[0].length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

const NOT_PROOF = "A removal of liquidity is not proof of wrongdoing.";

/** Multi-line slot text as paragraphs. The attribution line becomes the attribution link. */
export function SlotText({ rendered, pack, className = "", writtenAt, nowMs }: { rendered: RenderedText; pack: EvidencePack; className?: string } & Frame) {
  const lines = rendered.source.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  return (
    <div className={`flex flex-col gap-3 ${className}`}>
      {lines.map((line, n) => {
        if (line === ATTRIBUTION) {
          return (
            <p key={n} className="face text-small">
              <a className="link font-semibold" href={ATTRIBUTION_URL} target="_blank" rel="noopener noreferrer">
                {ATTRIBUTION}
              </a>
            </p>
          );
        }
        if (line === NOT_PROOF) {
          return (
            <p key={n} className="human italic text-muted">
              {line}
            </p>
          );
        }
        return <p key={n}>{renderLine(line, pack, `l${n}`, { writtenAt, nowMs })}</p>;
      })}
    </div>
  );
}

/** One-line slot text (headline), attribution suffix kept as plain text after a separator. */
export function SlotLine({ rendered, pack, className = "" }: { rendered: RenderedText; pack: EvidencePack; className?: string }) {
  const src = rendered.source.replace(/\s*·\s*Data by CoinGecko API\s*$/, "");
  return <span className={className}>{renderLine(src, pack, "h")}</span>;
}
