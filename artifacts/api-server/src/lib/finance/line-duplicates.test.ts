import { describe, expect, it } from "vitest";
import { findDuplicatePairs, mergedStatus, type DupLine } from "./line-duplicates";

const line = (p: Partial<DupLine> & Pick<DupLine, "id" | "source" | "lineDate" | "amount" | "descriptor">): DupLine =>
  ({ currency: "GBP", status: "open", ...p });

// Shapes taken from live, 1 Dec 2026.
const bestPubsByHand = line({ id: 218, source: "manual", lineDate: "2026-11-09", amount: "200.00", descriptor: "Best Pubs" });
const bestPubsCard = line({ id: 280, source: "capital_on_tap", lineDate: "2026-11-10", amount: "200.00", descriptor: "Best Pubs - Soulbury - Card Ending: 2786" });
const cakehead = line({ id: 290, source: "capital_on_tap", lineDate: "2026-11-06", amount: "200.00", descriptor: "WWW.CAKEHEAD.CO.UK - +441572758940 - Card Ending: 2786", status: "done" });
const klayvioByHand = line({ id: 220, source: "manual", lineDate: "2026-11-06", amount: "755.10", descriptor: "Klayvio", status: "done" });
const klaviyoCard = line({ id: 287, source: "capital_on_tap", lineDate: "2026-11-06", amount: "755.10", descriptor: "KLAVIYO INC. SOFTWARE - +18003381744 - Card Ending: 9275" });

describe("findDuplicatePairs", () => {
  it("pairs a hand-added line with its card-statement copy (Best Pubs)", () => {
    expect(findDuplicatePairs([bestPubsByHand, bestPubsCard, cakehead])).toEqual([
      { handId: 218, cardId: 280, days: 1, why: "Same supplier and amount, 1 day apart" },
    ]);
  });

  it("never pairs on amount alone for a round figure (Best Pubs ≠ Cakehead)", () => {
    expect(findDuplicatePairs([bestPubsByHand, cakehead])).toEqual([]);
  });

  it("an exact odd amount close together is asked about even with a misspelt name", () => {
    const [p] = findDuplicatePairs([klayvioByHand, klaviyoCard]);
    expect(p).toMatchObject({ handId: 220, cardId: 287 });
  });

  it("never two card-statement lines — a repeat charge is a real second charge", () => {
    const fb1 = line({ id: 1, source: "capital_on_tap", lineDate: "2026-11-01", amount: "500.00", descriptor: "FACEBK ADS" });
    const fb2 = line({ id: 2, source: "capital_on_tap", lineDate: "2026-11-03", amount: "500.00", descriptor: "FACEBK ADS" });
    expect(findDuplicatePairs([fb1, fb2])).toEqual([]);
  });

  it("not when more than a week apart, or once someone said they're different", () => {
    expect(findDuplicatePairs([{ ...bestPubsByHand, lineDate: "2026-10-30" }, bestPubsCard])).toEqual([]);
    expect(findDuplicatePairs([bestPubsByHand, bestPubsCard], new Set(["218:280"]))).toEqual([]);
  });

  it("each line in one pair at most, the closest first", () => {
    const second = line({ id: 281, source: "capital_on_tap", lineDate: "2026-11-14", amount: "200.00", descriptor: "BEST PUBS" });
    expect(findDuplicatePairs([bestPubsByHand, second, bestPubsCard]).map((p) => p.cardId)).toEqual([280]);
  });
});

describe("mergedStatus", () => {
  it("keeps whichever is further along", () => {
    expect(mergedStatus("open", "done")).toBe("done");
    expect(mergedStatus("matched", "open")).toBe("matched");
  });
});
