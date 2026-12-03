import { describe, expect, it } from "vitest";
import { packagingWhy } from "./packaging-why";

const day = (iso: string) => `[${iso}]`;
const item = (over = {}) => ({ stock: 150, need: 910, inboundDue: 360, onOrder: 360, basis: { countedOn: "2026-11-24" }, ...over });

describe("why an item is still listed", () => {
  it("shows the shelf, what's arriving and what the week needs — Graeme's small courier boxes", () => {
    // 3 Dec 2026: 360 just received (now on the shelf) and 360 due tomorrow, still listed.
    expect(packagingWhy(item(), day)).toEqual([
      "About 150 on the shelf + 360 arriving in the next 7 days = 510. The next 7 days' orders need about 910.",
      "The shelf figure is worked out from the count on [2026-11-24], not counted since. If it looks wrong, count it and this updates.",
    ]);
  });

  it("says so when the total is enough but the delivery comes after it runs out", () => {
    expect(packagingWhy(item({ stock: 100, need: 400 }), day)[1]).toBe("That is enough in total, but it runs out before the delivery arrives.");
  });

  it("mentions what is on order for after the 7 days, and leaves out what isn't there", () => {
    expect(packagingWhy(item({ inboundDue: 0, onOrder: 1000, basis: null }), day)).toEqual([
      "About 150 on the shelf. The next 7 days' orders need about 910.",
      "1,000 more is on order, due after the 7 days.",
    ]);
  });
});
