import { describe, expect, it } from "vitest";
import { checkInvoiceAgainstOrder, nativeToLineUnit, type InvoiceLineForCheck, type OrderLineForCheck } from "./goods-in-invoice";

const line = (o: Partial<OrderLineForCheck> & { lineId: number; ingredientId: number | null }): OrderLineForCheck => ({
  name: `Item ${o.lineId}`, unit: "kg", quantityOrdered: 10, packWeight: 0, palletSize: null, ...o,
});
const inv = (o: Partial<InvoiceLineForCheck>): InvoiceLineForCheck => ({
  description: "x", quantity: 1, unit: "kg", isCharge: false, ingredientId: null, nativePerUnit: 1, ...o,
});

// Graeme, 1 Dec 2026: photo the invoice at goods-in; the invoice's numbers
// are the suggestion for what's received; not on the invoice = not sent.
describe("invoice photographed at goods-in vs the order", () => {
  it("butcher's 21.2 kg against 20 kg ordered: differs, suggests 21.2", () => {
    const r = checkInvoiceAgainstOrder(
      [line({ lineId: 1, ingredientId: 7, quantityOrdered: 20 })],
      [inv({ description: "Pork shoulder", quantity: 21.2, ingredientId: 7 })],
    );
    expect(r.rows[0]).toMatchObject({ status: "differs", invoiced: 21.2, suggestReceived: 21.2 });
  });

  it("Brakes didn't invoice it: not invoiced, suggest not received", () => {
    const r = checkInvoiceAgainstOrder(
      [line({ lineId: 1, ingredientId: 7 }), line({ lineId: 2, ingredientId: 8 })],
      [inv({ quantity: 10, ingredientId: 7 })],
    );
    expect(r.rows[0]!.status).toBe("matches");
    expect(r.rows[1]).toMatchObject({ status: "not_invoiced", invoiced: null, suggestReceived: 0 });
  });

  it("converts back into packs and pallets for the order line", () => {
    // 4 boxes of 36 gel packs = 144 each; the line is in packs of 36 → 4.
    const r = checkInvoiceAgainstOrder(
      [line({ lineId: 1, ingredientId: 3, unit: "packs", quantityOrdered: 5, packWeight: 36 })],
      [inv({ quantity: 4, unit: "box", ingredientId: 3, nativePerUnit: 36 })],
    );
    expect(r.rows[0]).toMatchObject({ status: "differs", invoiced: 4, suggestReceived: 4 });
    expect(nativeToLineUnit(2400, "pallets", 2, 600)).toBe(2);
  });

  it("charges are ignored; goods not on the order are extras", () => {
    const r = checkInvoiceAgainstOrder(
      [line({ lineId: 1, ingredientId: 7 })],
      [inv({ quantity: 10, ingredientId: 7 }), inv({ description: "Delivery", isCharge: true }), inv({ description: "Mystery sauce", quantity: 2, unit: "each", ingredientId: null })],
    );
    expect(r.extras).toEqual([{ description: "Mystery sauce", quantity: 2, unit: "each" }]);
  });

  it("a line it couldn't convert is unclear, not a guess", () => {
    const r = checkInvoiceAgainstOrder(
      [line({ lineId: 1, ingredientId: 7 })],
      [inv({ description: "Chicken thigh case", quantity: 3, unit: "case", ingredientId: 7, nativePerUnit: null })],
    );
    expect(r.rows[0]).toMatchObject({ status: "unclear", suggestReceived: null });
    expect(r.rows[0]!.invoiceText).toContain("Chicken thigh case");
  });

  it("within half a percent is a match; two lines of one item share the amount", () => {
    const r = checkInvoiceAgainstOrder(
      [line({ lineId: 1, ingredientId: 7, quantityOrdered: 20 }), line({ lineId: 2, ingredientId: 9, quantityOrdered: 10 }), line({ lineId: 3, ingredientId: 9, quantityOrdered: 30 })],
      [inv({ quantity: 20.05, ingredientId: 7 }), inv({ quantity: 44, ingredientId: 9 })],
    );
    expect(r.rows[0]!.status).toBe("matches");
    expect(r.rows[1]!.invoiced).toBe(11);
    expect(r.rows[2]!.invoiced).toBe(33);
  });

  it("an order line with no ingredient isn't checked", () => {
    const r = checkInvoiceAgainstOrder([line({ lineId: 1, ingredientId: null })], []);
    expect(r.rows[0]).toMatchObject({ status: "not_checked", suggestReceived: null });
  });
});
