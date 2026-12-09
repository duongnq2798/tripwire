import { describe, expect, it } from "vitest";
import { citeLabel, sharedReceiptId } from "../../src/lib/receipt-id";
import type { Receipt } from "../../src/lib/receipts";

// SYNTHETIC receipts: only packId, id and origin matter here.
const r = (packId: string, id: string) => ({ packId, id, origin: "observed" }) as unknown as Receipt;
const SIG = "V41HxnGYdd9XUBVa5FRBxziXhHpwjeStJ39bKCRHiRZhABYsSMACsVMGFTRpC7ox7HjGaZe8Tn8DDHCtxnTUD63";

describe("sharedReceiptId", () => {
  it("keeps an alert's row and its aftermath's row of the same number apart", () => {
    const alert = sharedReceiptId(r(SIG, "e3"));
    const oneHour = sharedReceiptId(r(`${SIG}-1h`, "e3"));
    const oneDay = sharedReceiptId(r(`${SIG}-24h`, "e3"));
    expect(new Set([alert, oneHour, oneDay]).size).toBe(3);
    expect(alert).toBe("rcs-V41HxnGYdd9X-e3"); // unchanged for alert packs
    expect(oneHour).toBe("rcs-V41HxnGYdd9X-1h-e3");
  });

  it("has no id for records", () => {
    expect(sharedReceiptId({ ...r(SIG, "e1"), origin: "record" } as Receipt)).toBeNull();
  });
});

describe("citeLabel", () => {
  it("names the aftermath record on its rows' chips", () => {
    expect(citeLabel({ id: "e6", packId: SIG })).toBe("e6");
    expect(citeLabel({ id: "e6", packId: `${SIG}-1h` })).toBe("1h e6");
    expect(citeLabel({ id: "e2", packId: `${SIG}-24h` })).toBe("24h e2");
  });
});
