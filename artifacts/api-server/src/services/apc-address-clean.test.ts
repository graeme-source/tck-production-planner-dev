import { describe, it, expect } from "vitest";
import { normaliseAddress } from "./apc";

// 10 Dec 2026: #142224 was refused for an apostrophe in the delivery city
// and had to be corrected by hand in Shopify. The address is now cleaned as
// the booking is built — and quietly: a warning would send the order to
// "needs a look" on the booking screen, which is the hand work this removes.
describe("normaliseAddress — characters APC will not take", () => {
  it("takes apostrophes out of the town and the street lines", () => {
    const a = normaliseAddress("51 St Mary’s Road", "Adderbury", "King's Lynn", { postcode: "OX17 3HA" });
    expect(a.address1).toBe("51 St Marys Road");
    expect(a.address2).toBe("Adderbury");
    expect(a.city).toBe("Kings Lynn");
  });

  it("does it without a warning or a review flag", () => {
    const a = normaliseAddress("51 St Mary’s Road", "", "King’s Lynn", { postcode: "OX17 3HA" });
    expect(a.warnings).toEqual([]);
    expect(a.review).toEqual([]);
  });

  it("drops emoji and accents from an address line", () => {
    const a = normaliseAddress("Flat 2, Café Row 🏠", undefined, "Camborne", { postcode: "TR14 0EU" });
    expect(a.address1).toBe("Flat 2, Cafe Row");
  });

  it("leaves an ordinary address untouched", () => {
    const a = normaliseAddress("20 Polwheal Road", "Tolvaddon", "Camborne", { postcode: "TR14 0EU" });
    expect([a.address1, a.address2, a.city]).toEqual(["20 Polwheal Road", "Tolvaddon", "Camborne"]);
    expect(a.warnings).toEqual([]);
  });
});
