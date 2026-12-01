import { describe, expect, it } from "vitest";
import { estimateNote, estimateRows } from "./month-end-estimate";
import type { PlandayShiftPayroll } from "../../services/planday";

const shift = (id: number, employeeId: number, start: string, end: string, rate = 12): PlandayShiftPayroll => ({
  id, employeeId, date: start.slice(0, 10), start, end, salary: ((Date.parse(end) - Date.parse(start)) / 3_600_000) * rate,
  supplements: [], breaks: [], wage: { rate, type: "Per hour" }, shiftDuration: "", departmentId: 1,
});

describe("estimateRows", () => {
  const approved = shift(1, 10, "2026-11-25T07:00:00", "2026-11-25T15:00:00");
  const punchedRota = shift(2, 11, "2026-11-27T07:00:00", "2026-11-27T15:00:00");
  const noPunch = shift(3, 12, "2026-11-28T07:00:00", "2026-11-28T13:00:00");

  it("keeps approved shifts as Planday has them", () => {
    const { rows, counts } = estimateRows([approved], new Set([1]), []);
    expect(rows[0]).toBe(approved);
    expect(counts).toEqual({ approved: 1, punched: 0, rota: 0 });
  });

  it("an unapproved shift takes its punch-clock times, at its rate", () => {
    const { rows, counts } = estimateRows([punchedRota], new Set(), [
      { shiftId: 2, employeeId: 11, startDateTime: "2026-11-27T07:10:00", endDateTime: "2026-11-27T16:10:00" },
    ]);
    expect(rows[0].start).toBe("2026-11-27T07:10:00");
    expect(rows[0].salary).toBe(108); // 9 h × £12
    expect(counts.punched).toBe(1);
  });

  it("matches a punch by person and day when it isn't tied to the shift", () => {
    const { counts } = estimateRows([punchedRota], new Set(), [
      { shiftId: null, employeeId: 11, startDateTime: "2026-11-27T06:55:00", endDateTime: "2026-11-27T15:05:00" },
    ]);
    expect(counts.punched).toBe(1);
  });

  it("no punch (or still clocked in) → the rota times, counted as such", () => {
    const { rows, counts } = estimateRows([noPunch], new Set(), [
      { shiftId: 3, employeeId: 12, startDateTime: "2026-11-28T07:00:00", endDateTime: null },
    ]);
    expect(rows[0]).toBe(noPunch);
    expect(counts.rota).toBe(1);
  });
});

describe("estimateNote", () => {
  it("says how the unapproved shifts were counted", () => {
    expect(estimateNote({ approved: 5, punched: 0, rota: 0 })).toBeNull();
    expect(estimateNote({ approved: 5, punched: 20, rota: 2 })).toBe(
      "Estimate: 22 shifts aren't approved in Planday yet — counted 20 at their punch-clock times and 2 at their rota times (no punch to go on).",
    );
  });
});
