import { cache, type ReactNode } from "react";
import { Num, ReceiptBody } from "@/components/receipt";
import { display, type Receipt } from "@/lib/receipts";

/*
 * Shared receipts for record pages. An alert page cites the same evidence row many times (brief, both brief
 * versions, headline, rule inputs, the two-sources table, the checks, the evidence table). Rendering a full
 * popover per citation made the page ~2 MB. Instead the page registers the rows it cites once (registerReceipts),
 * renders one popover per row at the end (<ReceiptSheet>), and every citation is a button that opens it.
 *
 * <Rc> is a drop-in for <Num>: a receipt that is not registered (records, computations, rows of other packs)
 * falls back to <Num> with its own inline popover, so a citation can never point at a missing receipt.
 */

const registry = cache(() => ({ ids: new Set<string>() }));

/** DOM id of a shareable receipt (evidence rows only), or null. */
export function sharedReceiptId(r: Receipt): string | null {
  if (!r.packId || r.origin === "record") return null;
  return `rcs-${r.packId.slice(0, 12)}-${r.id}`.replace(/[^a-zA-Z0-9_-]/g, "");
}

function unique(receipts: Array<Receipt | null | undefined>): Array<{ id: string; r: Receipt }> {
  const seen = new Map<string, Receipt>();
  for (const r of receipts) {
    if (!r) continue;
    const id = sharedReceiptId(r);
    if (id && !seen.has(id)) seen.set(id, r);
  }
  return [...seen].map(([id, r]) => ({ id, r }));
}

/** Call in the page component before its children render, with the same list given to <ReceiptSheet>. */
export function registerReceipts(receipts: Array<Receipt | null | undefined>): void {
  const reg = registry();
  for (const { id } of unique(receipts)) reg.ids.add(id);
}

/** One popover per registered receipt. Place once, at the end of the page. */
export function ReceiptSheet({ receipts }: { receipts: Array<Receipt | null | undefined> }) {
  return (
    <div>
      {unique(receipts).map(({ id, r }) => (
        <span key={id} popover="auto" id={id} className="receipt" role="dialog" aria-label={`Receipt: ${r.label}`}>
          <ReceiptBody r={r} popoverId={id} />
        </span>
      ))}
    </div>
  );
}

export function Rc({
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
  voice?: "ledger" | "readout";
}) {
  const id = r ? sharedReceiptId(r) : null;
  if (!r || !id || !registry().ids.has(id)) {
    return (
      <Num r={r} className={className} label={label} voice={voice}>
        {children}
      </Num>
    );
  }
  return (
    <button
      type="button"
      popoverTarget={id}
      className={`${voice} cursor-pointer rounded-sm underline decoration-line-strong decoration-dotted decoration-1 underline-offset-[3px] hover:decoration-solid hover:decoration-current ${className}`}
      aria-label={`${label ?? r.label}: ${display(r)}. Show receipt`}
    >
      {children ?? display(r)}
    </button>
  );
}
