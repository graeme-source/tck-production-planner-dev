import { describe, expect, it } from "vitest";
import { finishedStations, isFinished, prepReading, tileFinished, tileFinishTimes, type FinishTimesFacts } from "./finish-times-view";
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
    breaksAhead: [lunch],
  },
  room: { wrappingPerHour: 115, packingPerHour: 55, todayWrappingPerHour: 100, todayPackingPerHour: null },
  prep: {
    standard: { batches: 130, goodDayBatches: 138, hours: 8, fixedMinutes: 180 },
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
  it("building: 60 batches at TODAY's run rate from 11:00, lunch still to come, then 45 minutes to clean down", () => {
    // Regression (3 Dec 2026): the time used the standard 20 an hour while the
    // line was running at 22.7 — "do it based on whatever the run rate is today".
    const f = facts();
    const t = tileFinishTimes({ ...f, line: { ...f.line!, todayPerHour: 24 } }, none, null);
    // 60 ÷ 24 = 2h30: 13:30 + 42 for lunch = 14:12, cleaned down 14:57.
    expect(t.building!.time).toBe("14:57");
    expect(t.building!.detail).toBe("60 batches left at 24 an hour (today's run rate): done 14:12, lunch still to come, cleaned down 14:57 (45 min)");
    // Both times for the tile: built, then cleaned down (11 Dec 2026).
    expect(t.building!.workDone).toBe("14:12");
    expect(t.building!.time).toBe("14:57");
  });

  it("a slower day finishes later than the standard would say", () => {
    // 60 ÷ 18 = 3h20: 14:20 + 42 = 15:02, cleaned down 15:47.
    expect(tileFinishTimes(facts(), none, null).building!.time).toBe("15:47");
  });

  it("sheeting and the ovens show building's time — the line finishes together", () => {
    // Regression (3 Dec 2026): sheeting said 15:38 and building 15:17, and the ovens had none.
    const t = tileFinishTimes(facts(), none, null);
    expect(t.dough_sheeting).toEqual(t.building);
    expect(t.ovens).toEqual(t.building);
  });

  it("uses the standard until today's run rate can be measured", () => {
    const f = facts();
    const t = tileFinishTimes({ ...f, line: { ...f.line!, todayPerHour: null } }, none, null);
    // 60 ÷ 20 = 3h: 14:00 + 42 = 14:42, cleaned down 15:27.
    expect(t.building!.time).toBe("15:27");
    expect(t.building!.detail).toContain("at 20 an hour (the standard, until today's run rate is in)");
  });

  it("drops lunch once the line has taken it, and carries on from the end of a break being taken", () => {
    const f = facts();
    const line = { ...f.line!, todayPerHour: 20 };
    const after = tileFinishTimes({ ...f, nowMinutes: 13 * 60, line: { ...line, clockMinutes: 13 * 60, breaksAhead: [] } }, none, null);
    expect(after.building!.time).toBe("16:45");
    const onBreak = tileFinishTimes({ ...f, line: { ...line, clockMinutes: 11 * 60 + 20, breaksAhead: [] } }, none, null);
    expect(onBreak.building!.time).toBe("15:05");
  });

  it("shows no time once building is finished, or with no plan on the line", () => {
    const f = facts();
    const done = tileFinishTimes({ ...f, line: { ...f.line!, building: { done: 110, total: 110, left: 0 } } }, none, null);
    expect(done.building).toBeNull();
    expect(done.dough_sheeting).toBeNull();
    expect(done.ovens).toBeNull();
    const noPlan = tileFinishTimes(facts({ line: null }), none, null);
    expect(noPlan.building).toBeNull();
    expect(noPlan.dough_sheeting).toBeNull();
    expect(noPlan.ovens).toBeNull();
  });
});

// Graeme, 3 Dec 2026: "The packing finish time and the wrapping finish time:
// we actually only just want one finish time. This is one shift … They both
// pack, and then they both wrap." Regression: the two tiles had a time each
// (packing "predicted 11:30" for 200 orders, as if nobody ever wrapped).
describe("the packing and wrapping shift's tiles", () => {
  const withRoom = (over: Partial<NonNullable<FinishTimesFacts["room"]>>, rest: Partial<FinishTimesFacts> = {}) =>
    facts({ ...rest, room: { ...facts().room!, ...over } });

  it("one time on both tiles: the orders left, then the packs left, with lunch still to come by the clock", () => {
    // 110 orders at 55 is 2 hours, 230 packs at 115 is 2 more: 11:00 → 15:00, + lunch.
    const t = tileFinishTimes(facts(), counts, null);
    expect(t.packing!.time).toBe("15:42");
    expect(t.wrapping).toEqual(t.packing);
    expect(t.packing!.detail).toBe("110 orders to pack at 55 an hour, 230 packs to wrap at 115 an hour: done 15:42, lunch still to come");
  });

  it("adds the deliveries still due in, at the room's own minutes", () => {
    // 2 deliveries × 10 + 5 lines × 2 = 30 minutes more.
    const t = tileFinishTimes(withRoom({ deliveryMinutes: 10, lineMinutes: 2, deliveriesLeft: 2, deliveryLinesLeft: 5 }), counts, null);
    expect(t.wrapping!.time).toBe("16:12");
    expect(t.wrapping!.detail).toContain("2 deliveries still due in (30m)");
  });

  it("is never before the line's last batch is built — its packs are the last to wrap", () => {
    // Packing done, 30 packs left (16 minutes): but the line, at today's 18 an hour, builds until 15:02.
    const nearly = { packsWrapped: 500, packsTotal: 530, ordersPacked: 150, ordersTotal: 150 };
    expect(tileFinishTimes(facts(), nearly, null).wrapping!.time).toBe("15:02");
    expect(tileFinishTimes(facts(), nearly, null).packing!.time).toBe("15:02");
    // With the line finished, the shift's own time stands.
    const f = facts();
    const lineDone = tileFinishTimes({ ...f, line: { ...f.line!, building: { done: 110, total: 110, left: 0 } } }, nearly, null);
    expect(lineDone.wrapping!.time).toBe("11:16");
  });

  it("stops adding lunch once its time has passed", () => {
    expect(tileFinishTimes(facts({ nowMinutes: 13 * 60, line: null }), counts, null).packing!.time).toBe("17:00");
  });

  it("shows nothing until both counts are in, or once everything is packed and wrapped", () => {
    expect(tileFinishTimes(facts(), none, null).packing).toBeNull();
    expect(tileFinishTimes(facts(), none, null).wrapping).toBeNull();
    expect(tileFinishTimes(facts(), { ...counts, packsWrapped: null, packsTotal: null }, null).packing).toBeNull();
    expect(tileFinishTimes(facts(), { packsWrapped: 530, packsTotal: 530, ordersPacked: 150, ordersTotal: 150 }, null).wrapping).toBeNull();
    // Deliveries alone don't make a finish time.
    expect(tileFinishTimes(withRoom({ deliveryMinutes: 10, lineMinutes: 2, deliveriesLeft: 3, deliveryLinesLeft: 9 }), { packsWrapped: 530, packsTotal: 530, ordersPacked: 150, ordersTotal: 150 }, null).packing).toBeNull();
  });
});

describe("prep", () => {
  it("is batches against the day's standard — 85 batches is about 6 hours, not 18", () => {
    // Regression (3 Dec 2026): hours built up from item timings said 18h 7m
    // for an 85-batch day. Three fixed hours + 85/130 of the other five: 6h 16m.
    const p = prepReading(facts(), null, 85)!;
    expect(Math.round(p.totalMinutes)).toBe(376);
    // On a good day (138 is the full day): 6h 5m.
    expect(Math.round(p.goodDayMinutes)).toBe(365);
  });

  it("130 batches is exactly the 8-hour day", () => {
    expect(prepReading(facts(), null, 130)!.totalMinutes).toBe(480);
  });

  it("130 batches with nothing ticked at 07:00 finishes about 16:00, whoever is on the rota", () => {
    // Regression (Graeme, 7 Dec 2026): the tile said 12:03 for 130 batches at
    // 07:00 because two people were on a prep shift and the day was halved;
    // with the rota unknown it had said 18:01. "130 batches is definitely a
    // full day … somewhere around 4:00 or 3:30."
    const at7 = facts({ nowMinutes: 7 * 60 });
    const times = [1, 2, 5, null].map(people =>
      prepReading({ ...at7, prep: { ...at7.prep!, people } }, work({ leftMinutes: 240, tasksLeft: 35 }), 130)!.finish!.time);
    // 07:00 + 8h, + both breaks (22 + 42).
    expect(times).toEqual(["16:04", "16:04", "16:04", "16:04"]);
  });

  it("takes off the share already done, weighted by what each task takes", () => {
    // 90 of 240 weighted minutes left = 37.5% of 376 = 141 minutes:
    // from 11:00 that is 13:21, + lunch = 14:03.
    const p = prepReading(facts(), work(), 85)!;
    expect(Math.round(p.leftMinutes)).toBe(141);
    expect(p.finish!.time).toBe("14:03");
  });

  it("goes by tasks when nothing is timed", () => {
    const p = prepReading(facts(), work({ totalMinutes: 0, leftMinutes: 0, tasks: 10, tasksLeft: 5 }), 130)!;
    expect(p.leftMinutes).toBe(240);
  });

  it("has no time once all prep is ticked, or with nothing to prep for", () => {
    expect(prepReading(facts(), work({ leftMinutes: 0, tasksLeft: 0 }), 85)!.finish).toBeNull();
    expect(prepReading(facts(), work(), 0)).toBeNull();
    expect(tileFinishTimes(facts(), none, null).prep).toBeNull();
    expect(tileFinishTimes(facts(), none, { work: work(), batches: 85 }).prep!.time).toBe("14:03");
  });
});

// Graeme, 3 Dec 2026: "Once the different sections have been finished … can
// you just put down what time we did actually finish and what the prediction
// was at the start of the day … did we finish early, did we finish late".
describe("a finished station", () => {
  it("shows when it finished, what the morning predicted, and how early or late that was", () => {
    expect(tileFinished({ actualMinutes: 15 * 60 + 12, predictedMinutes: 15 * 60 + 30 }))
      .toEqual({ finished: "15:12", predicted: "15:30", difference: "18m early", tone: "early" });
    expect(tileFinished({ actualMinutes: 16 * 60 + 35, predictedMinutes: 15 * 60 + 30 }))
      .toEqual({ finished: "16:35", predicted: "15:30", difference: "1h 5m late", tone: "late" });
  });

  it("within five minutes either way is on time", () => {
    expect(tileFinished({ actualMinutes: 15 * 60 + 34, predictedMinutes: 15 * 60 + 30 })).toMatchObject({ difference: "On time", tone: "on-time" });
    expect(tileFinished({ actualMinutes: 15 * 60 + 25, predictedMinutes: 15 * 60 + 30 })).toMatchObject({ difference: "On time", tone: "on-time" });
  });

  it("with no prediction kept that morning it's just the finish time; with no last tap, nothing", () => {
    expect(tileFinished({ actualMinutes: 15 * 60 + 12, predictedMinutes: null })).toEqual({ finished: "15:12", predicted: null, difference: null, tone: null });
    expect(tileFinished({ actualMinutes: null, predictedMinutes: 15 * 60 })).toBeNull();
    expect(tileFinished(undefined)).toBeNull();
  });

  it("is told apart from an estimate", () => {
    expect(isFinished(tileFinished({ actualMinutes: 900, predictedMinutes: 930 }))).toBe(true);
    expect(isFinished(tileFinishTimes(facts(), counts, null).building)).toBe(false);
    expect(isFinished(null)).toBe(false);
  });

  it("a station is finished when all of today's work on it is done", () => {
    const line = (left: number) => ({ ...facts().line!, building: { done: 110 - left, total: 110, left } });
    // Nothing finished mid-morning.
    expect(finishedStations(facts(), counts, work())).toEqual([]);
    // The line's last batch built; every order packed and every pack wrapped; every prep task ticked.
    const all = { packsWrapped: 530, packsTotal: 530, ordersPacked: 150, ordersTotal: 150 };
    expect(finishedStations(facts({ line: line(0) }), all, work({ tasksLeft: 0 }))).toEqual(["line", "room", "prep"]);
    // The room is one shift: packing done with packs still to wrap isn't finished…
    expect(finishedStations(facts(), { ...all, packsWrapped: 500 }, null)).toEqual([]);
    // …unless the team has closed the shift down for the day.
    expect(finishedStations(facts({ room: { ...facts().room!, closedDown: true } }), { ...all, packsWrapped: 500 }, null)).toEqual(["room"]);
    // One batch short isn't finished; nor is a day with nothing planned or counts still loading.
    expect(finishedStations(facts({ line: line(1) }), { packsWrapped: 0, packsTotal: 0, ordersPacked: 0, ordersTotal: 0 }, work({ tasks: 0, tasksLeft: 0 }))).toEqual([]);
    expect(finishedStations(facts({ line: null }), none, null)).toEqual([]);
  });
});
