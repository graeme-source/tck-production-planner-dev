import { describe, expect, it } from "vitest";
import { prepReading, tileFinishTimes, type FinishTimesFacts } from "./finish-times-view";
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
    standard: { batches: 110, goodDayBatches: 138, hours: 8 },
    standards: { items: {}, fallbackMinutes: 8 },
    people: 1,
  },
  problems: [],
  ...over,
});

const counts = { packsWrapped: 300, packsTotal: 530, ordersPacked: 40, ordersTotal: 150 };
const none = { packsWrapped: null, packsTotal: null, ordersPacked: null, ordersTotal: null };

const work = (over: Partial<PrepWork> = {}): PrepWork => ({
  totalMinutes: 240, leftMinutes: 90, tasks: 35, tasksLeft: 6, guessedTasks: 0,
  byRecipe: [], shared: { minutes: 0, leftMinutes: 0 },
  bySection: { main_prep: { minutes: 240, leftMinutes: 90 }, prep_bases: { minutes: 0, leftMinutes: 0 }, prep_meat: { minutes: 0, leftMinutes: 0 } },
  ...over,
});

describe("the production line's tiles", () => {
  it("building: 60 batches at 20 an hour from 11:00, lunch still to come, then 45 minutes to clean down", () => {
    const t = tileFinishTimes(facts(), none, null);
    // 14:00 + 42 for lunch = 14:42, cleaned down 15:27.
    expect(t.building!.time).toBe("15:27");
    expect(t.building!.detail).toBe("60 batches left at 20 an hour: done 14:42, lunch still to come, cleaned down 15:27 (45 min)");
  });

  it("dough sheeting: its own batches left and its hour of clean-down", () => {
    // 20 left is 12:00, before lunch; cleaned down 13:00.
    expect(tileFinishTimes(facts(), none, null).dough_sheeting!.time).toBe("13:00");
  });

  it("drops lunch once the line has taken it, and carries on from the end of a break being taken", () => {
    const f = facts();
    const after = tileFinishTimes({ ...f, nowMinutes: 13 * 60, line: { ...f.line!, clockMinutes: 13 * 60, breaksAhead: [] } }, none, null);
    expect(after.building!.time).toBe("16:45");
    const onBreak = tileFinishTimes({ ...f, line: { ...f.line!, clockMinutes: 11 * 60 + 20, breaksAhead: [] } }, none, null);
    expect(onBreak.building!.time).toBe("15:05");
  });

  it("shows no time once a station is finished, or with no plan on the line", () => {
    const f = facts();
    expect(tileFinishTimes({ ...f, line: { ...f.line!, building: { done: 110, total: 110, left: 0 } } }, none, null).building).toBeNull();
    const noPlan = tileFinishTimes(facts({ line: null }), none, null);
    expect(noPlan.building).toBeNull();
    expect(noPlan.dough_sheeting).toBeNull();
  });
});

describe("the packing room's tiles", () => {
  it("packing: orders left at 55 an hour, with lunch still to come by the clock", () => {
    // 110 orders is 2 hours: 13:00, + lunch.
    const t = tileFinishTimes(facts(), counts, null);
    expect(t.packing!.time).toBe("13:42");
  });

  it("wrapping: packs left at 115 an hour — but never before the line's last batch is built", () => {
    // 230 packs is 2 hours: 13:42 with lunch. The line builds until 14:42.
    const t = tileFinishTimes(facts(), counts, null);
    expect(t.wrapping!.time).toBe("14:42");
    // With the line finished, wrapping's own time stands.
    const f = facts();
    const lineDone = tileFinishTimes({ ...f, line: { ...f.line!, building: { done: 110, total: 110, left: 0 } } }, counts, null);
    expect(lineDone.wrapping!.time).toBe("13:42");
  });

  it("stops adding lunch once its time has passed", () => {
    expect(tileFinishTimes(facts({ nowMinutes: 13 * 60, line: null }), counts, null).packing!.time).toBe("15:00");
  });

  it("shows nothing while the counts aren't in, or once everything is done", () => {
    expect(tileFinishTimes(facts(), none, null).packing).toBeNull();
    expect(tileFinishTimes(facts(), none, null).wrapping).toBeNull();
    expect(tileFinishTimes(facts(), { ...counts, ordersPacked: 150 }, null).packing).toBeNull();
  });
});

describe("prep", () => {
  it("is batches against Graeme's standard — 85 batches is about 6 hours for one person, not 18", () => {
    // Regression (3 Dec 2026): hours built up from item timings said 18h 7m
    // for an 85-batch day. At 110 batches in 8 hours it is 6h 11m.
    const p = prepReading(facts(), null, 85)!;
    expect(Math.round(p.totalPersonMinutes)).toBe(371);
    // On a good day (138 in 8 hours): 4h 56m.
    expect(Math.round(p.goodDayPersonMinutes)).toBe(296);
  });

  it("110 batches is exactly the 8-hour day", () => {
    expect(prepReading(facts(), null, 110)!.totalPersonMinutes).toBe(480);
  });

  it("takes off the share already done, weighted by what each task takes", () => {
    // 90 of 240 weighted minutes left = 37.5% of 371 = 139 minutes:
    // from 11:00 that is 13:19, + lunch = 14:01.
    const p = prepReading(facts(), work(), 85)!;
    expect(Math.round(p.leftPersonMinutes)).toBe(139);
    expect(p.finish!.time).toBe("14:01");
  });

  it("shares what's left between the people on prep today", () => {
    const f = facts();
    const p = prepReading({ ...f, prep: { ...f.prep!, people: 2 } }, work(), 85)!;
    // 70 minutes each: 12:10, before lunch.
    expect(p.finish!.time).toBe("12:10");
    expect(p.peopleKnown).toBe(true);
  });

  it("assumes one person when the rota can't say, and goes by tasks when nothing is timed", () => {
    const f = facts();
    const p = prepReading({ ...f, prep: { ...f.prep!, people: null } }, work({ totalMinutes: 0, leftMinutes: 0, tasks: 10, tasksLeft: 5 }), 110)!;
    expect(p.people).toBe(1);
    expect(p.peopleKnown).toBe(false);
    expect(p.leftPersonMinutes).toBe(240);
  });

  it("has no time once all prep is ticked, or with nothing to prep for", () => {
    expect(prepReading(facts(), work({ leftMinutes: 0, tasksLeft: 0 }), 85)!.finish).toBeNull();
    expect(prepReading(facts(), work(), 0)).toBeNull();
    expect(tileFinishTimes(facts(), none, null).prep).toBeNull();
    expect(tileFinishTimes(facts(), none, { work: work(), batches: 85 }).prep!.time).toBe("14:01");
  });
});
