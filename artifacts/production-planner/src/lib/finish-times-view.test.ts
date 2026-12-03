import { describe, expect, it } from "vitest";
import { lineReadings, prepReading, roomReadings, type FinishTimesFacts } from "./finish-times-view";
import type { PrepWork } from "./prep-work-left";

const lunch = { id: "lunch", label: "Lunch", anchorMinutes: 12 * 60 + 15, minutes: 42 };
const snack = { id: "morning", label: "Morning break", anchorMinutes: 9 * 60 + 15, minutes: 22 };

const facts = (over: Partial<FinishTimesFacts> = {}): FinishTimesFacts => ({
  date: "2026-12-03",
  nowMinutes: 11 * 60,
  dayBreaks: [snack, lunch],
  cleanDownMinutes: { building: 45, dough_sheeting: 60 },
  line: {
    planId: 1, started: true, clockMinutes: 11 * 60, standardPerHour: 20, todayPerHour: 18,
    building: { done: 50, total: 110, left: 60 },
    doughSheeting: { done: 90, total: 110, left: 20 },
    breaksAhead: [lunch],
  },
  room: { wrappingPerHour: 115, packingPerHour: 55, todayWrappingPerHour: 100, todayPackingPerHour: null },
  prep: {
    standards: { items: {}, fallbackMinutes: 8, standardRatio: 0.5 },
    people: 2,
    typical: { batchesPerPaidHour: 14, days: 12 },
    check: null,
  },
  problems: [],
  ...over,
});

describe("lineReadings", () => {
  it("at 20 an hour with lunch still to come: 60 batches from 11:00 is 14:00 + lunch, then 45 minutes to clean down", () => {
    const { building } = lineReadings(facts())!;
    expect(building.standard).toEqual({ perHour: 20, finishMinutes: 14 * 60 + 42, breaks: ["Lunch"] });
    expect(building.cleanedDownMinutes).toBe(14 * 60 + 42 + 45);
  });

  it("drops lunch once the line has taken it", () => {
    const f = facts();
    const { building } = lineReadings({ ...f, line: { ...f.line!, clockMinutes: 13 * 60, breaksAhead: [] }, nowMinutes: 13 * 60 })!;
    expect(building.standard).toEqual({ perHour: 20, finishMinutes: 16 * 60, breaks: [] });
  });

  it("shows the same batches at today's own pace beside it", () => {
    // 60 ÷ 18 = 3h 20m → 14:20, + lunch.
    expect(lineReadings(facts())!.building.today).toEqual({ perHour: 18, finishMinutes: 14 * 60 + 20 + 42, breaks: ["Lunch"] });
  });

  it("gives dough sheeting its own batches left and its hour of clean-down", () => {
    const { doughSheeting } = lineReadings(facts())!;
    // 20 left at 20 an hour is 12:00 — before lunch.
    expect(doughSheeting.standard).toEqual({ perHour: 20, finishMinutes: 12 * 60, breaks: [] });
    expect(doughSheeting.cleanedDownMinutes).toBe(13 * 60);
  });

  it("carries on from the end of the break being taken, not from now", () => {
    const f = facts();
    const { building } = lineReadings({ ...f, line: { ...f.line!, clockMinutes: 11 * 60 + 20, breaksAhead: [] } })!;
    expect(building.standard!.finishMinutes).toBe(14 * 60 + 20);
  });

  it("is finished now when nothing is left", () => {
    const f = facts();
    const { building } = lineReadings({ ...f, line: { ...f.line!, building: { done: 110, total: 110, left: 0 } } })!;
    expect(building.standard!.finishMinutes).toBe(11 * 60);
    expect(building.standard!.breaks).toEqual([]);
  });

  it("is null with no plan on the line today", () => {
    expect(lineReadings(facts({ line: null }))).toBeNull();
  });
});

describe("roomReadings", () => {
  const counts = { packsWrapped: 300, packsTotal: 530, ordersPacked: 40, ordersTotal: 150 };

  it("wraps what's left at 115 an hour and packs at 55, with lunch still to come by the clock", () => {
    const r = roomReadings(facts(), counts)!;
    // 230 packs ÷ 115 = 2h → 13:00, + lunch.
    expect(r.wrapping.standard).toEqual({ perHour: 115, finishMinutes: 13 * 60 + 42, breaks: ["Lunch"] });
    // 110 orders ÷ 55 = 2h → 13:00, + lunch.
    expect(r.packing!.standard).toEqual({ perHour: 55, finishMinutes: 13 * 60 + 42, breaks: ["Lunch"] });
    expect(r.wrapping.cleanedDownMinutes).toBeNull();
  });

  it("stops adding lunch once its time has passed", () => {
    const r = roomReadings(facts({ nowMinutes: 13 * 60 }), counts)!;
    expect(r.wrapping.standard).toEqual({ perHour: 115, finishMinutes: 15 * 60, breaks: [] });
  });

  it("has no today's-pace reading until there is a pace", () => {
    const r = roomReadings(facts(), counts)!;
    expect(r.wrapping.today!.perHour).toBe(100);
    expect(r.packing!.today).toBeNull();
  });

  it("leaves packing out when the orders aren't known", () => {
    expect(roomReadings(facts(), { ...counts, ordersTotal: null, ordersPacked: null })!.packing).toBeNull();
  });
});

describe("prepReading", () => {
  const work: PrepWork = {
    totalMinutes: 240, leftMinutes: 90, tasks: 30, tasksLeft: 12, guessedTasks: 2,
    byRecipe: [
      { recipeId: 2, name: "Balsamic", batches: 20, minutes: 120, leftMinutes: 60, minutesPerBatch: 6 },
      { recipeId: 1, name: "Margherita", batches: 30, minutes: 30, leftMinutes: 0, minutesPerBatch: 1 },
    ],
    shared: { minutes: 90, leftMinutes: 30 },
    bySection: { main_prep: { minutes: 150, leftMinutes: 60 }, prep_bases: { minutes: 90, leftMinutes: 30 }, prep_meat: { minutes: 0, leftMinutes: 0 } },
  };

  it("turns bench time into one person's paid time, and shares what's left between the people on prep", () => {
    const p = prepReading(facts(), work, 120)!;
    // Half a prep day is at the bench: 240 → 480 paid minutes, 90 → 180 left.
    expect(p.totalPersonMinutes).toBe(480);
    expect(p.leftPersonMinutes).toBe(180);
    // Two on prep: 90 minutes from 11:00 is 12:30, past the 12:15 lunch → + 42.
    expect(p.people).toBe(2);
    expect(p.finishMinutes).toBe(12 * 60 + 30 + 42);
    expect(p.breaks).toEqual(["Lunch"]);
  });

  it("puts the zoomed-out standard beside today's weighted figure", () => {
    const p = prepReading(facts(), work, 120)!;
    // Today's mix: 120 batches in 8 paid hours = 15 an hour, against a typical 14.
    expect(p.batchesPerHourToday).toBe(15);
    expect(p.typicalBatchesPerHour).toBe(14);
    // If every recipe weighed the same: 120 ÷ 14 hours.
    expect(p.flatPersonMinutes).toBeCloseTo((120 / 14) * 60);
  });

  it("lists each recipe's weight in paid minutes a batch, heaviest first", () => {
    const p = prepReading(facts(), work, 120)!;
    expect(p.recipes.map(r => [r.name, r.minutesPerBatch, r.done])).toEqual([["Balsamic", 12, false], ["Margherita", 2, true]]);
    expect(p.sharedPersonMinutes).toBe(180);
  });

  it("assumes one person when the rota can't say, and says so", () => {
    const f = facts();
    const p = prepReading({ ...f, prep: { ...f.prep!, people: null } }, work, 120)!;
    expect(p.people).toBe(1);
    expect(p.peopleKnown).toBe(false);
    expect(p.finishMinutes).toBe(11 * 60 + 180 + 42);
  });

  it("uses recent days' ratio over the KPI's fixed line once there are enough, so it corrects itself", () => {
    const f = facts();
    const check = { days: 12, teamBenchHours: 48, paidHours: 120, ratio: 0.4, fixedLineBias: 0.25, typicalMiss: 0.1 };
    const p = prepReading({ ...f, prep: { ...f.prep!, check } }, work, 120)!;
    // 240 bench minutes ÷ 0.4 = 600 paid, where the fixed line said 480.
    expect(p.totalPersonMinutes).toBe(600);
    expect(p.ratioFrom).toBe("recent");
    expect(prepReading(f, work, 120)!.ratioFrom).toBe("kpi");
  });

  it("has no times until the prep standards have their 100% line", () => {
    const f = facts();
    const p = prepReading({ ...f, prep: { ...f.prep!, standards: { ...f.prep!.standards, standardRatio: null } } }, work, 120)!;
    expect(p.totalPersonMinutes).toBeNull();
    expect(p.finishMinutes).toBeNull();
    expect(p.ratioFrom).toBeNull();
  });
});
