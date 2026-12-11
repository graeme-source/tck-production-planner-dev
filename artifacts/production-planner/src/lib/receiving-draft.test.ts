import { describe, expect, it } from "vitest";
import { DRAFT_MAX_AGE_MS, applyDraftChecks, applyDraftLines, clearReceivingDraft, loadReceivingDraft, saveReceivingDraft } from "./receiving-draft";

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, size: () => m.size };
}
interface Line { lineId: number; ingredientName: string; quantityOrdered: number; quantityReceived: number; useByDate: string; useByIsAuto: boolean; decision: string; damageReported?: boolean }
const line = (id: number, over: Partial<Line> = {}): Line => ({ lineId: id, ingredientName: `Item ${id}`, quantityOrdered: 10, quantityReceived: 10, useByDate: "", useByIsAuto: false, decision: "undecided", ...over });
const NOW = Date.parse("2026-12-11T10:00:00Z");

describe("receiving draft", () => {
  // Regression (11 Dec 2026): use-by dates typed on a big delivery were lost
  // when the iPad locked and the page went back to the dashboard.
  it("puts typed use-by dates and quantities back after the page is lost", () => {
    const s = memoryStorage();
    const typed = [line(1, { useByDate: "2026-12-20", decision: "received" }), line(2, { quantityReceived: 4, decision: "received" })];
    saveReceivingDraft(s, 901, { lines: typed, chilledTemp: "3.5", frozenTemp: "", notes: "two boxes wet", checkResults: [] }, NOW);
    const draft = loadReceivingDraft<Line, never>(s, 901, NOW + 40 * 60_000)!;
    const restored = applyDraftLines([line(1), line(2)], draft);
    expect(restored[0]!.useByDate).toBe("2026-12-20");
    expect(restored[1]!.quantityReceived).toBe(4);
    expect(draft.chilledTemp).toBe("3.5");
    expect(draft.notes).toBe("two boxes wet");
  });

  it("keeps only what was typed — names and ordered quantities come from the order", () => {
    const s = memoryStorage();
    saveReceivingDraft(s, 1, { lines: [line(1, { ingredientName: "Old name", quantityOrdered: 99, useByDate: "2026-12-20" })], chilledTemp: "", frozenTemp: "", notes: "", checkResults: [] }, NOW);
    const [l] = applyDraftLines([line(1, { ingredientName: "New name", quantityOrdered: 12 })], loadReceivingDraft<Line, never>(s, 1, NOW)!);
    expect(l).toMatchObject({ ingredientName: "New name", quantityOrdered: 12, useByDate: "2026-12-20" });
  });

  it("drops lines that have gone and leaves new lines alone", () => {
    const s = memoryStorage();
    saveReceivingDraft(s, 1, { lines: [line(1, { useByDate: "2026-12-20" }), line(2, { useByDate: "2026-12-21" })], chilledTemp: "", frozenTemp: "", notes: "", checkResults: [] }, NOW);
    const out = applyDraftLines([line(2), line(3)], loadReceivingDraft<Line, never>(s, 1, NOW)!);
    expect(out.map(l => [l.lineId, l.useByDate])).toEqual([[2, "2026-12-21"], [3, ""]]);
  });

  it("doesn't overwrite a line that is already reported and read-only", () => {
    const s = memoryStorage();
    saveReceivingDraft(s, 1, { lines: [line(1, { quantityReceived: 2 })], chilledTemp: "", frozenTemp: "", notes: "", checkResults: [] }, NOW);
    const out = applyDraftLines([line(1, { damageReported: true })], loadReceivingDraft<Line, never>(s, 1, NOW)!, l => l.damageReported === true);
    expect(out[0]!.quantityReceived).toBe(10);
  });

  it("belongs to one order, lasts a day, and is gone once cleared", () => {
    const s = memoryStorage();
    saveReceivingDraft(s, 1, { lines: [line(1)], chilledTemp: "", frozenTemp: "", notes: "", checkResults: [] }, NOW);
    expect(loadReceivingDraft(s, 2, NOW)).toBeNull();
    expect(loadReceivingDraft(s, 1, NOW + DRAFT_MAX_AGE_MS + 1)).toBeNull();
    expect(s.size()).toBe(0);
    saveReceivingDraft(s, 1, { lines: [line(1)], chilledTemp: "", frozenTemp: "", notes: "", checkResults: [] }, NOW);
    clearReceivingDraft(s, 1);
    expect(loadReceivingDraft(s, 1, NOW)).toBeNull();
  });

  it("restores ticks only for checks that still exist", () => {
    const out = applyDraftChecks([{ checkConfigId: 1, passed: false }, { checkConfigId: 3, passed: false }], [{ checkConfigId: 1, passed: true }, { checkConfigId: 2, passed: true }]);
    expect(out).toEqual([{ checkConfigId: 1, passed: true }, { checkConfigId: 3, passed: false }]);
  });
});
