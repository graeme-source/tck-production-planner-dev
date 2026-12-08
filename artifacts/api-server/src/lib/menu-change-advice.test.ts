import { describe, it, expect } from "vitest";
import { adviceIsDue, adviceWindow, adviseChange, calendarPhaseFor, workingDayBefore, type IngredientFacts, type MenuChange } from "./menu-change-advice";

const notice = { incoming: 7, retire: 21 };
const drop: MenuChange = {
  id: 1, kind: "drop", recipeId: 9, recipeName: "Festive Special",
  productionFrom: "2026-12-14", deliveryFrom: "2026-12-16", salesFrom: null,
  endDate: "2026-12-23", productionDays: 4, batchesPerProduction: 15,
};
const fact = (over: Partial<IngredientFacts>): IngredientFacts => ({
  id: 1, name: "Thing", unit: "kg", packWeight: 1, packName: null, shelfLifeDays: 365, supplierName: "Supplier",
  orderable: true, kanbanEnabled: false, kanbanQuantity: 0, kanbanUnit: "weight", stockCheckEnabled: false,
  normalPerProductionDay: 0, otherRecipes: [], ...over,
});

describe("when the advice shows", () => {
  it("starts a week before first production and runs to the drop's last day", () => {
    expect(adviceWindow(drop, notice)).toEqual({ from: "2026-12-07", to: "2026-12-23" });
    expect(adviceIsDue(drop, "2026-12-06", notice)).toBe(false);
    expect(adviceIsDue(drop, "2026-12-08", notice)).toBe(true);
    expect(adviceIsDue(drop, "2026-12-24", notice)).toBe(false);
  });

  it("gives a leaving recipe longer notice and stops at its last production", () => {
    const retire = { ...drop, kind: "retire" as const };
    expect(adviceWindow(retire, notice)).toEqual({ from: "2026-11-23", to: "2026-12-14" });
  });

  it("keeps a launch's advice up for a week after first delivery", () => {
    expect(adviceWindow({ ...drop, kind: "launch", endDate: null }, notice).to).toBe("2026-12-23");
  });

  it("finds the working day before a Monday", () => {
    expect(workingDayBefore("2026-12-14")).toBe("2026-12-11");
    expect(workingDayBefore("2026-12-16")).toBe("2026-12-15");
  });
});

describe("adviseChange — a recipe coming on", () => {
  // Per batch: 0.4 kg fresh meat nothing else uses, 0.226 l wine another
  // recipe uses, 1.15 kg flour everything uses, water nobody buys.
  const perBatch = new Map([[1, 0.4], [2, 0.226], [3, 1.15], [4, 2]]);
  const facts = new Map<number, IngredientFacts>([
    [1, fact({ id: 1, name: "Fresh meat", shelfLifeDays: 5, packWeight: 2.5 })],
    [2, fact({ id: 2, name: "Wine", unit: "l", packWeight: 2.25, packName: "box", kanbanEnabled: true, kanbanQuantity: 2, kanbanUnit: "packs", normalPerProductionDay: 2, otherRecipes: ["Slow Beef"] })],
    [3, fact({ id: 3, name: "Flour", packWeight: 16, normalPerProductionDay: 400, otherRecipes: ["A", "B"] })],
    [4, fact({ id: 4, name: "Water", orderable: false })],
  ]);
  const lines = adviseChange(drop, perBatch, facts);

  it("leaves out what nobody buys and what barely changes", () => {
    expect(lines.map(l => l.name)).toEqual(["Fresh meat", "Wine"]);
  });

  it("flags an unusual short-life ingredient: give notice, deliver the working day before", () => {
    const meat = lines[0];
    expect(meat).toMatchObject({ reason: "unusual", timing: "give-notice", deliverOn: "2026-12-11", riskFree: false, kanban: null });
    expect(meat.perProduction).toBeCloseTo(6);
    expect(meat.total).toBeCloseTo(24);
    expect(meat.packs).toBe(10); // 24 kg in 2.5 kg packs
  });

  it("says a long-life shared ingredient is no risk to order now, and raises its kanban in whole packs", () => {
    const wine = lines[1];
    expect(wine).toMatchObject({ reason: "more", timing: "order-now", riskFree: true, otherRecipes: ["Slow Beef"], packName: "box" });
    expect(wine.perProduction).toBeCloseTo(3.39);
    expect(wine.packs).toBe(7); // 13.56 l over the drop in 2.25 l boxes
    expect(wine.kanban).toEqual({ current: 2, suggested: 4, unit: "packs" }); // +3.39 l = 2 boxes
  });

  it("asks for the shelf life when it isn't recorded", () => {
    const [l] = adviseChange(drop, new Map([[1, 1]]), new Map([[1, fact({ shelfLifeDays: null })]]));
    expect(l.timing).toBe("check-shelf-life");
  });

  it("raises a weight kanban by whole packs' worth", () => {
    const [l] = adviseChange(drop, new Map([[1, 0.1]]), new Map([[1, fact({ kanbanEnabled: true, kanbanQuantity: 5, packWeight: 2 })]]));
    expect(l.kanban).toEqual({ current: 5, suggested: 7, unit: "weight" }); // 1.5 kg → one 2 kg pack
  });
});

describe("adviseChange — a recipe leaving", () => {
  const retire: MenuChange = { ...drop, kind: "retire", batchesPerProduction: 10 };
  const lines = adviseChange(retire, new Map([[1, 0.5], [2, 0.5], [3, 0.01]]), new Map<number, IngredientFacts>([
    [1, fact({ id: 1, name: "Special cheese", kanbanEnabled: true, kanbanQuantity: 6, kanbanUnit: "packs", normalPerProductionDay: 5 })],
    [2, fact({ id: 2, name: "Beef", kanbanEnabled: true, kanbanQuantity: 20, packWeight: 5, normalPerProductionDay: 12, otherRecipes: ["Other"] })],
    [3, fact({ id: 3, name: "Salt", normalPerProductionDay: 3, otherRecipes: ["Other"] })],
  ]));

  it("runs down what only this recipe uses, with the kanban to nothing", () => {
    expect(lines[0]).toMatchObject({ name: "Special cheese", reason: "only-here", timing: "run-down", riskFree: false });
    expect(lines[0].kanban).toEqual({ current: 6, suggested: 0, unit: "packs" });
  });

  it("suggests a lower kanban for a shared ingredient we'll use much less of", () => {
    expect(lines[1]).toMatchObject({ name: "Beef", reason: "less", timing: "review" });
    expect(lines[1].kanban).toEqual({ current: 20, suggested: 15, unit: "weight" }); // −5 kg = one pack
  });

  it("ignores a shared ingredient that barely changes", () => {
    expect(lines.map(l => l.name)).toEqual(["Special cheese", "Beef"]);
  });
});

describe("calendarPhaseFor", () => {
  it("names the phase and spans first production to the last delivery", () => {
    expect(calendarPhaseFor(drop)).toEqual({ title: "Product drop: Festive Special", startDate: "2026-12-14", endDate: "2026-12-23" });
    expect(calendarPhaseFor({ ...drop, kind: "launch", endDate: null })).toEqual({ title: "Product launch: Festive Special", startDate: "2026-12-14", endDate: "2026-12-16" });
  });
});
