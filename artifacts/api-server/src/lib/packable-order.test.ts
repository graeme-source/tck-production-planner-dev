import { describe, expect, it } from "vitest";
import { hasSomethingToPack, isPackableLine, sentForEarlierDate } from "./packable-order";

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

// Graeme, 2 Dec 2026: "1/206 packed" before anyone had packed — #140811, a
// resend tagged 2026-12-02 AND 2026-12-03, sent on 1 Dec for the 2nd.
describe("sentForEarlierDate", () => {
  const day = (iso: string) => iso.slice(0, 10);
  const resend = {
    tags: "2026-12-02, 2026-12-03, dispatch, Resend, Small Box",
    fulfillment_status: "fulfilled",
    fulfillments: [{ created_at: "2026-12-01T11:26:18Z" }],
  };

  it("an order sent for the earlier date isn't Thursday's packing", () => {
    expect(sentForEarlierDate(resend, "2026-12-03", day)).toBe(true);
    // …but it IS still the 2nd's.
    expect(sentForEarlierDate(resend, "2026-12-02", day)).toBe(false);
  });

  it("not fulfilled, or no earlier date tag, or sent on the despatch day: stays", () => {
    expect(sentForEarlierDate({ ...resend, fulfillment_status: null }, "2026-12-03", day)).toBe(false);
    expect(sentForEarlierDate({ ...resend, tags: "2026-12-03, Small Box" }, "2026-12-03", day)).toBe(false);
    expect(sentForEarlierDate({ ...resend, fulfillments: [{ created_at: "2026-12-02T09:00:00Z" }] }, "2026-12-03", day)).toBe(false);
    expect(sentForEarlierDate({ ...resend, fulfillments: [] }, "2026-12-03", day)).toBe(false);
  });
});
