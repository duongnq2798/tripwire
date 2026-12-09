import type { Receipt } from "./receipts";

/** DOM id of a shareable receipt (evidence rows only), or null. */
export function sharedReceiptId(r: Pick<Receipt, "packId" | "origin" | "id">): string | null {
  if (!r.packId || r.origin === "record") return null;
  // An aftermath pack id is "<alert id>-1h" / "-24h": its first 12 characters equal the alert pack's, so the
  // suffix must be kept or the aftermath's e1, e2… open the alert's rows of the same number.
  const dash = r.packId.indexOf("-");
  const suffix = dash >= 0 ? r.packId.slice(dash) : "";
  return `rcs-${r.packId.slice(0, Math.min(12, dash >= 0 ? dash : 12))}${suffix}-${r.id}`.replace(/[^a-zA-Z0-9_-]/g, "");
}

/** A row's chip text: its id, with the record it is in when that is an aftermath record ("1h e6"), so it is not
 * mistaken for the alert's own row of the same number. */
export function citeLabel(r: Pick<Receipt, "id" | "packId">): string {
  const m = r.packId ? /-(1h|24h)$/.exec(r.packId) : null;
  return m ? `${m[1]} ${r.id}` : r.id;
}
