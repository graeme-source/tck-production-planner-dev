import { describe, expect, it } from "vitest";
import { cleanOneOffSupplierName, normaliseOneOffReading, shownSupplierName } from "./one-off-delivery";
import { buildUnexpectedPurchaseOrder } from "./unexpected-delivery";

describe("one-off supplier name", () => {
  it("tidies what was typed and treats blank as nothing", () => {
    expect(cleanOneOffSupplierName("  Bob's   Fridge Repairs ")).toBe("Bob's Fridge Repairs");
    expect(cleanOneOffSupplierName("   ")).toBeNull();
    expect(cleanOneOffSupplierName(null)).toBeNull();
    expect(cleanOneOffSupplierName("x".repeat(300))).toHaveLength(120);
  });

  it("is shown instead of the stand-in supplier's name", () => {
    expect(shownSupplierName("One-off supplier", "Bob's Fridge Repairs")).toBe("Bob's Fridge Repairs");
    expect(shownSupplierName("Brakes", null)).toBe("Brakes");
  });
});

describe("a delivery read from a photo of the invoice", () => {
  it("keeps the goods, drops carriage, and fills gaps the person can correct", () => {
    const r = normaliseOneOffReading({
      supplier_name: " Midlands  Catering Spares Ltd ",
      lines: [
        { description: "Door seal  600mm", quantity: 2, unit: "each", unit_price: 18.5, is_charge: false },
        { description: "Thermostat", quantity: null, unit: null, unit_price: null, is_charge: false },
        { description: "Carriage", quantity: 1, unit: null, unit_price: 9.95, is_charge: true },
        { description: "  ", quantity: 1, unit: "each", unit_price: 1, is_charge: false },
      ],
    });
    expect(r.supplierName).toBe("Midlands Catering Spares Ltd");
    expect(r.lines).toEqual([
      { description: "Door seal 600mm", quantity: 2, unit: "each", unitPrice: 18.5 },
      { description: "Thermostat", quantity: 1, unit: "each", unitPrice: null },
    ]);
  });

  it("copes with nothing readable", () => {
    expect(normaliseOneOffReading(null)).toEqual({ supplierName: null, lines: [] });
    expect(normaliseOneOffReading({ supplier_name: null, lines: "no" })).toEqual({ supplierName: null, lines: [] });
  });
});

describe("recording a one-off delivery", () => {
  const CTX = { today: "2026-12-03", now: new Date("2026-12-03T10:00:00Z"), userId: 4 };

  it("puts the typed supplier name on the order, with free-text lines", () => {
    const r = buildUnexpectedPurchaseOrder(
      { supplierId: 99, oneOffSupplierName: "  Bob's Fridge Repairs ", lines: [{ kind: "misc", description: "Door seal", quantity: 2 }] },
      new Map(), CTX,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.order).toMatchObject({ supplierId: 99, oneOffSupplierName: "Bob's Fridge Repairs", origin: "unexpected", expectedDeliveryDate: "2026-12-03" });
    expect(r.value.lines[0]).toMatchObject({ ingredientId: null, description: "Door seal", quantityOrdered: "2", unit: "each" });
  });

  it("leaves the name off an ordinary unexpected delivery", () => {
    const r = buildUnexpectedPurchaseOrder(
      { supplierId: 7, lines: [{ kind: "misc", description: "Sample", quantity: 1 }] }, new Map(), CTX,
    );
    expect(r.ok && "oneOffSupplierName" in r.value.order).toBe(false);
  });
});
