import { describe, it, expect } from "vitest";
import { WAVES, waveOf, currentWave, waveFilters } from "./packing-waves";

describe("packing waves — wholesale, large, small, then local delivery", () => {
  // Graeme, 10 Dec 2026: local delivery "should always be the last one to
  // be packed". The screen opened on it, with its button first in the row.
  it("the buttons run wholesale, large, small, local delivery", () => {
    expect(WAVES.map(w => w.key)).toEqual(["wholesale", "large", "small", "local"]);
  });
  it("opens on the first wave with orders ready — local delivery only when the rest are done", () => {
    expect(currentWave({ local: 1, wholesale: 2, large: 11, small: 153 }, null)).toBe("wholesale");
    expect(currentWave({ local: 2, large: 1, small: 4 }, null)).toBe("large");
    expect(currentWave({ local: 2, large: 0, wholesale: 0, small: 4 }, null)).toBe("small");
    expect(currentWave({ local: 2, large: 0, wholesale: 0, small: 0 }, null)).toBe("local");
  });
  it("moves on by itself when a wave is done, and stays on one that's chosen", () => {
    expect(currentWave({ wholesale: 0, large: 3, small: 4, local: 1 }, "wholesale")).toBe("large");
    expect(currentWave({ local: 1, large: 3, small: 0 }, "small")).toBe("large");
    expect(currentWave({ local: 1, large: 3, small: 4 }, "local")).toBe("local");
  });
  it("nothing left → no wave", () => {
    expect(currentWave({}, null)).toBeNull();
  });
  it("sorts orders into waves; collections aren't packed in one", () => {
    expect(waveOf("local delivery")).toBe("local");
    expect(waveOf("large box")).toBe("large");
    expect(waveOf("other")).toBe("small");
    expect(waveOf("collection")).toBeNull();
  });
  it("courier waves show booked orders only when the app books labels", () => {
    expect(waveFilters("large", true)).toEqual({ box: ["large box"], label: "booked" });
    expect(waveFilters("small", false)).toEqual({ box: ["small box", "other"], label: "all" });
    expect(waveFilters("local", true)).toEqual({ box: [], label: "local" });
  });
});
