import { describe, expect, it } from "vitest";
import { acceptInvoiceNumbers } from "./invoice-accept";
import type { LineDecision } from "./index";

// Graeme, 2 Dec 2026, a Brakes invoice with no double cream on it: one click
// marks everything received as invoiced and the cream missing; use-by dates
// are still the team's.
const line = (lineId: number, quantityReceived: number, useByDate = "") => ({ lineId, decision: null as LineDecision, quantityReceived, useByDate });

describe("accept the invoice's numbers", () => {
  it("received as invoiced, missing when not on it, the rest untouched", () => {
    const lines = [line(1, 7.5, "2026-12-06"), line(2, 25), line(3, 2), line(4, 13)];
    const r = acceptInvoiceNumbers(lines, [
      { lineId: 1, name: "Diced Beef", suggestReceived: 7.62 },
      { lineId: 2, name: "Diced Chicken", suggestReceived: 25 },
      { lineId: 3, name: "Double Cream", suggestReceived: 0 },
      { lineId: 4, name: "Sticky BBQ", suggestReceived: null },
    ]);
    expect(r.lines).toEqual([
      { lineId: 1, decision: "received", quantityReceived: 7.62, useByDate: "2026-12-06" },
      { lineId: 2, decision: "received", quantityReceived: 25, useByDate: "" },
      { lineId: 3, decision: "not_received", quantityReceived: 0, useByDate: "" },
      { lineId: 4, decision: null, quantityReceived: 13, useByDate: "" },
    ]);
    expect(r).toMatchObject({ received: ["Diced Beef", "Diced Chicken"], missing: ["Double Cream"], leftToDecide: ["Sticky BBQ"] });
  });
  it("a line that matches to within rounding keeps what was ordered (live Brakes invoice, 2 Dec)", () => {
    const r = acceptInvoiceNumbers([line(3282, 29.51)], [{ lineId: 3282, name: "Sticky BBQ", suggestReceived: 29.52, matches: true, ordered: 29.51 }]);
    expect(r.lines[0]).toMatchObject({ decision: "received", quantityReceived: 29.51 });
  });
  it("a line the check doesn't know is left alone and not reported", () => {
    const r = acceptInvoiceNumbers([line(9, 3)], []);
    expect(r.lines[0]).toEqual(line(9, 3));
    expect(r.leftToDecide).toEqual([]);
  });
});
