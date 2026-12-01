import { describe, expect, it } from "vitest";
import { packLabel, packTotals } from "./pack-label";

describe("pack labels on the 8-pack & wholesale orders (Graeme, 1 Dec 2026)", () => {
  it("says 8-pack bag or 2-pack from the variant title", () => {
    expect(packLabel("8 Pack Bag")).toBe("8-pack bag");
    expect(packLabel("2 Pack")).toBe("2-pack");
    expect(packLabel("2-pack")).toBe("2-pack");
    expect(packLabel("Large")).toBe("Large");
    expect(packLabel(null)).toBeNull();
  });

  it("adds an order up by pack, biggest first", () => {
    // #141490: two separate lines of one 8-pack bag each.
    expect(packTotals([{ variantTitle: "8 Pack Bag", quantity: 1 }, { variantTitle: "8 Pack Bag", quantity: 1 }])).toBe("2 × 8-pack bags");
    expect(packTotals([{ variantTitle: "2 Pack", quantity: 3 }, { variantTitle: "8 Pack Bag", quantity: 1 }])).toBe("1 × 8-pack bag, 3 × 2-packs");
  });
});
