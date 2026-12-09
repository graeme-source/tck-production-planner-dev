import { describe, it, expect } from "vitest";
import { cropRectFor, dragView, maxCropZoom, startingView, zoomView } from "./photo-crop";

describe("photo crop", () => {
  it("starts on the biggest 4:3 piece, centred", () => {
    expect(cropRectFor(4000, 2250, startingView(4000, 2250))).toEqual({ sx: 500, sy: 0, sw: 3000, sh: 2250 });
  });

  it("never lets the kept piece drop below 1000 × 750", () => {
    expect(maxCropZoom(4000, 3000)).toBe(4);
    expect(maxCropZoom(1000, 750)).toBe(1);
    const r = cropRectFor(4000, 3000, { zoom: 99, cx: 2000, cy: 1500 });
    expect(r.sw).toBe(1000);
    expect(r.sh).toBe(750);
  });

  it("keeps the piece inside the photo however far it is dragged", () => {
    const v = dragView(4000, 2250, startingView(4000, 2250), -99999, -99999, 400);
    expect(cropRectFor(4000, 2250, v)).toEqual({ sx: 1000, sy: 0, sw: 3000, sh: 2250 });
    const back = dragView(4000, 2250, v, 99999, 0, 400);
    expect(cropRectFor(4000, 2250, back).sx).toBe(0);
  });

  it("dragging right shows more of the left, by the right amount", () => {
    // Frame 300 px wide showing 3000 photo px: 10 photo px per screen px.
    const v = dragView(4000, 2250, startingView(4000, 2250), 20, 0, 300);
    expect(cropRectFor(4000, 2250, v).sx).toBe(300);
  });

  it("zooming in keeps the same middle, and zooming out pulls it back inside", () => {
    const corner = dragView(4000, 3000, zoomView(4000, 3000, startingView(4000, 3000), 4), 99999, 99999, 400);
    expect(cropRectFor(4000, 3000, corner)).toEqual({ sx: 0, sy: 0, sw: 1000, sh: 750 });
    const out = zoomView(4000, 3000, corner, 1);
    expect(cropRectFor(4000, 3000, out)).toEqual({ sx: 0, sy: 0, sw: 4000, sh: 3000 });
  });
});
