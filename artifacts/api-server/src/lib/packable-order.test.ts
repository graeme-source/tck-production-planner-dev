import { describe, expect, it } from "vitest";
import { hasSomethingToPack, isPackableLine } from "./packable-order";

const food = { quantity: 2, requires_shipping: true, gift_card: false };
const membership = { quantity: 1, requires_shipping: false, gift_card: false };
const giftCard = { quantity: 1, requires_shipping: false, gift_card: true };

describe("hasSomethingToPack", () => {
  it("leaves out a Calzone Club membership on its own (regression: #141290 showed as 1 packed)", () => {
    expect(hasSomethingToPack({ line_items: [membership] })).toBe(false);
  });

  it("leaves out gift cards on their own", () => {
    expect(hasSomethingToPack({ line_items: [giftCard, giftCard] })).toBe(false);
  });

  it("keeps an order with a digital item and food", () => {
    expect(hasSomethingToPack({ line_items: [membership, food] })).toBe(true);
    expect(hasSomethingToPack({ line_items: [giftCard, food] })).toBe(true);
  });

  it("leaves out an order whose only food was refunded off", () => {
    expect(hasSomethingToPack({ line_items: [{ ...food, current_quantity: 0 }, membership] })).toBe(false);
  });

  it("keeps orders it can't judge", () => {
    expect(hasSomethingToPack({})).toBe(true);
    expect(hasSomethingToPack({ line_items: [{ quantity: 1 }] })).toBe(true);
  });

  it("an empty line list has nothing to pack", () => {
    expect(hasSomethingToPack({ line_items: [] })).toBe(false);
  });
});

describe("isPackableLine", () => {
  it("is false for digital, gift cards and removed lines", () => {
    expect(isPackableLine(membership)).toBe(false);
    expect(isPackableLine(giftCard)).toBe(false);
    expect(isPackableLine({ ...food, current_quantity: 0 })).toBe(false);
    expect(isPackableLine({ ...food, current_quantity: 1 })).toBe(true);
  });
});
