"use client";

/**
 * Receipts are native `popover="auto"` sheets: they close on Escape and on an outside click, but not when keyboard
 * focus leaves them. On a phone the sheet covers most of the screen, so Tab would land on a control hidden behind it
 * (WCAG 2.4.11). One document listener closes an open receipt as soon as focus moves to anything that is neither
 * inside it nor the control that opened it. Renders nothing.
 */
import { useEffect } from "react";

export function ReceiptFocusGuard() {
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      let open: NodeListOf<HTMLElement>;
      try {
        open = document.querySelectorAll<HTMLElement>(".receipt:popover-open");
      } catch {
        return; // no :popover-open support: nothing to guard
      }
      open.forEach((pop) => {
        if (pop.contains(target)) return;
        if (pop.id && target.closest(`[popovertarget="${CSS.escape(pop.id)}"]`)) return;
        try {
          pop.hidePopover();
        } catch {
          /* already closed */
        }
      });
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);
  return null;
}
