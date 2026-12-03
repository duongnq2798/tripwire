import type { ReactNode } from "react";
import type { EvidencePack, RenderedText } from "../../../agent/types";
import { Rc as Num } from "./rc";
import { UntrustedText } from "@/components/untrusted-text";
import { findRow, fromEvidence } from "@/lib/receipts";
import { ATTRIBUTION, ATTRIBUTION_URL } from "@/lib/site";

/**
 * Renders a template/narrated text from its slot source ("… removed {{e21}} from …"), so every number in the
 * prose is the evidence row itself, with its receipt. The filled `text` string is never rendered: if the slot
 * source and the pack disagree, the reader sees the pack's value.
 *
 * Untrusted rows (CoinGecko text such as the pool name) render through <UntrustedText> inside the receipt button.
 */
const SLOT_RE = /\{\{\s*([a-z][a-z0-9]*)\s*\}\}/gi;

function Slot({ pack, id }: { pack: EvidencePack; id: string }) {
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
  // prose; show them as running text and cite the row with a compact evidence-id button instead.
  if (row.unit === "text" && typeof row.value === "string" && row.value.length > 24) {
    return (
      <>
        <span>{row.value}</span>{" "}
        <Num r={r} className="text-caption text-muted">
          {id}
        </Num>
      </>
    );
  }
  return <Num r={r} />;
}

function renderLine(line: string, pack: EvidencePack, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of line.matchAll(SLOT_RE)) {
    const at = m.index ?? 0;
    if (at > last) out.push(line.slice(last, at));
    out.push(<Slot key={`${key}-${i++}`} pack={pack} id={m[1]} />);
    last = at + m[0].length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

const NOT_PROOF = "A removal of liquidity is not proof of wrongdoing.";

/** Multi-line slot text as paragraphs. The attribution line becomes the attribution link. */
export function SlotText({ rendered, pack, className = "" }: { rendered: RenderedText; pack: EvidencePack; className?: string }) {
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
        return <p key={n}>{renderLine(line, pack, `l${n}`)}</p>;
      })}
    </div>
  );
}

/** One-line slot text (headline), attribution suffix kept as plain text after a separator. */
export function SlotLine({ rendered, pack, className = "" }: { rendered: RenderedText; pack: EvidencePack; className?: string }) {
  const src = rendered.source.replace(/\s*·\s*Data by CoinGecko API\s*$/, "");
  return <span className={className}>{renderLine(src, pack, "h")}</span>;
}
