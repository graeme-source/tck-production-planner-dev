import { describe, it, expect } from "vitest";
import { adviceIsDue, adviceWindow, adviseChange, calendarPhaseFor, dismissalsAreStale, workingDayBefore, type IngredientFacts, type MenuChange } from "./menu-change-advice";

const notice = { incoming: 7, retire: 21 };
const drop: MenuChange = {
  id: 1, kind: "drop", recipeId: 9, recipeName: "Festive Special",
  productionFrom: "2026-12-14", deliveryFrom: "2026-12-16", salesFrom: null,
  endDate: "2026-12-23", productionDays: 4, batchesPerProduction: 15,
};
const fact = (over: Partial<IngredientFacts>): IngredientFacts => ({
  id: 1, name: "Thing", unit: "kg", packWeight: 1, packName: null, shelfLifeDays: 365, supplierName: "Supplier",
  orderable: true, kanbanEnabled: false, kanbanQuantity: 0, kanbanUnit: "weight", stockCheckEnabled: false,
  normalPerProductionDay: 0, otherRecipes: [], typicalPerBatch: 0, alwaysStocked: false, ...over,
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

describe("adviseChange — a special is made instead of other batches (Graeme, 9 Dec 2026)", () => {
  // The Christmas dinner drop listed flour, yeast, oil, salt and mozzarella
  // as "we'll use more": it had counted its 15 batches ON TOP of a normal
  // day. They take the place of 15 other batches of the same kind.
  const shared = { otherRecipes: ["A", "B"], kanbanEnabled: true };
  const perBatch = new Map([[1, 0.7], [2, 0.75], [3, 0.012], [4, 0.6], [5, 0.3]]);
  const lines = adviseChange(drop, perBatch, new Map<number, IngredientFacts>([
    // Dough flour: every batch of this kind uses the same → no change at all.
    [1, fact({ id: 1, name: "Dough flour", ...shared, packWeight: 15, kanbanQuantity: 8, kanbanUnit: "pack", normalPerProductionDay: 69.5, typicalPerBatch: 0.71 })],
    // Mozzarella: cheesier than usual (+0.39 kg a batch, 23.4 kg over the
    // drop) but the 72 kg kanban easily covers that → left to the kanban.
    [2, fact({ id: 2, name: "Mozzarella", ...shared, packWeight: 12, kanbanQuantity: 72, normalPerProductionDay: 35.6, typicalPerBatch: 0.36 })],
    // Butter: a little more, on a two-box kanban → left to the kanban.
    [3, fact({ id: 3, name: "Butter", ...shared, packWeight: 5, kanbanQuantity: 2, kanbanUnit: "pack", normalPerProductionDay: 0.48, typicalPerBatch: 0 })],
    // Wine: far more than its small kanban holds → still said.
    [4, fact({ id: 4, name: "Wine", unit: "l", ...shared, packWeight: 2.25, kanbanQuantity: 2, kanbanUnit: "bottle", normalPerProductionDay: 3, typicalPerBatch: 0.03 })],
    // Shared, no kanban at all, a real jump → still said.
    [5, fact({ id: 5, name: "Rosemary", otherRecipes: ["A"], normalPerProductionDay: 1, typicalPerBatch: 0.01 })],
  ]));

  it("says nothing about what the replaced batches would have used anyway, or what a kanban easily covers", () => {
    expect(lines.map(l => l.name).sort()).toEqual(["Rosemary", "Wine"]);
  });

  it("gives the extra NET of the batches it replaces", () => {
    const wine = lines.find(l => l.name === "Wine")!;
    expect(wine.perProduction).toBeCloseTo((0.6 - 0.03) * 15);
    expect(wine.total).toBeCloseTo((0.6 - 0.03) * 15 * 4);
    // A kanban counted in bottles is raised in whole bottles, not in litres.
    expect(wine.kanban).toEqual({ current: 2, suggested: 6, unit: "bottle" });
  });

  it("still gives an ingredient nothing else uses in full", () => {
    const [only] = adviseChange(drop, new Map([[9, 0.4]]), new Map([[9, fact({ id: 9, name: "Sage", typicalPerBatch: 5 })]]));
    expect(only).toMatchObject({ reason: "unusual" });
    expect(only.perProduction).toBeCloseTo(6);
  });

  it("never mentions a dried herb or spice the menu already uses, but still does when nothing else uses it or it is fresh", () => {
    const out = adviseChange(drop, new Map([[1, 0.02], [2, 0.02], [3, 0.02]]), new Map<number, IngredientFacts>([
      [1, fact({ id: 1, name: "Dried thyme", unit: "g", alwaysStocked: true, otherRecipes: ["A"], normalPerProductionDay: 0.01, shelfLifeDays: null })],
      [2, fact({ id: 2, name: "New spice", unit: "g", alwaysStocked: true })],
      [3, fact({ id: 3, name: "Fresh herb", unit: "g", alwaysStocked: true, otherRecipes: ["A"], normalPerProductionDay: 0.01, shelfLifeDays: 5 })],
    ]));
    expect(out.map(l => l.name).sort()).toEqual(["Fresh herb", "New spice"]);
  });

  it("works the same way round for a recipe leaving", () => {
    const retire: MenuChange = { ...drop, kind: "retire", batchesPerProduction: 10 };
    const out = adviseChange(retire, new Map([[1, 0.7], [2, 0.5]]), new Map<number, IngredientFacts>([
      [1, fact({ id: 1, name: "Dough flour", otherRecipes: ["A"], normalPerProductionDay: 69.5, typicalPerBatch: 0.71 })],
      [2, fact({ id: 2, name: "Beef", otherRecipes: ["A"], normalPerProductionDay: 12, typicalPerBatch: 0.1 })],
    ]));
    expect(out.map(l => l.name)).toEqual(["Beef"]);
    expect(out[0].perProduction).toBeCloseTo(4);
  });
});

describe("dismissalsAreStale — when dismissed lines come back", () => {
  it("keeps them dismissed while the drop is unchanged (a note edit, a re-save)", () => {
    expect(dismissalsAreStale(drop, { ...drop })).toBe(false);
  });
  it("brings them back when the drop is extended, enlarged, moved or its recipe swapped", () => {
    expect(dismissalsAreStale(drop, { ...drop, productionDays: 6 })).toBe(true);
    expect(dismissalsAreStale(drop, { ...drop, endDate: "2026-12-30" })).toBe(true);
    expect(dismissalsAreStale(drop, { ...drop, batchesPerProduction: 20 })).toBe(true);
    expect(dismissalsAreStale(drop, { ...drop, productionFrom: "2026-12-15" })).toBe(true);
    expect(dismissalsAreStale(drop, { ...drop, recipeId: 10 })).toBe(true);
  });
});

describe("calendarPhaseFor", () => {
  it("names the phase and spans first production to the last delivery", () => {
    expect(calendarPhaseFor(drop)).toEqual({ title: "Product drop: Festive Special", startDate: "2026-12-14", endDate: "2026-12-23" });
    expect(calendarPhaseFor({ ...drop, kind: "launch", endDate: null })).toEqual({ title: "Product launch: Festive Special", startDate: "2026-12-14", endDate: "2026-12-16" });
  });
});
