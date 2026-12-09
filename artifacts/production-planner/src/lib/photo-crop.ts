/**
 * The sums behind the product-photo cropper (Graeme, 9 Dec 2026: "I need to
 * be able to choose which bit I want to include in the image … 1,000 by 750
 * … avoid having to open Photoshop"). Pure, so they can be tested.
 *
 * The frame is always 4:3. `zoom` 1 shows as much of the photo as a 4:3
 * frame can hold; zooming in shrinks the piece that is kept. The zoom stops
 * where the kept piece would be smaller than 1000 × 750 pixels, so the
 * saved picture is never blown up.
 */
import { PRODUCT_PHOTO_MIN_HEIGHT, PRODUCT_PHOTO_MIN_WIDTH, productPhotoCrop } from "@workspace/product-labels";

export interface CropRect { sx: number; sy: number; sw: number; sh: number }
export interface CropView { zoom: number; cx: number; cy: number }

/** How far in the photo can be zoomed before the kept piece drops below
 *  1000 × 750. 1 = no zoom possible. */
export function maxCropZoom(width: number, height: number): number {
  const full = productPhotoCrop(width, height);
  return Math.max(1, Math.min(full.sw / PRODUCT_PHOTO_MIN_WIDTH, full.sh / PRODUCT_PHOTO_MIN_HEIGHT));
}

/** The view to start on: everything a 4:3 frame can hold, centred. */
export function startingView(width: number, height: number): CropView {
  return { zoom: 1, cx: width / 2, cy: height / 2 };
}

/** The piece of the photo that is kept for a view — the zoom held within
 *  its limits and the piece held inside the photo. */
export function cropRectFor(width: number, height: number, view: CropView): CropRect {
  const full = productPhotoCrop(width, height);
  const zoom = Math.min(Math.max(view.zoom, 1), maxCropZoom(width, height));
  const sw = full.sw / zoom;
  const sh = full.sh / zoom;
  const sx = Math.min(Math.max(view.cx - sw / 2, 0), width - sw);
  const sy = Math.min(Math.max(view.cy - sh / 2, 0), height - sh);
  return { sx, sy, sw, sh };
}

/** The view after dragging the photo by (dx, dy) screen pixels inside a
 *  frame `frameWidth` screen pixels wide. Dragging right shows more of the
 *  left, as when moving a photo under a window. */
export function dragView(width: number, height: number, view: CropView, dx: number, dy: number, frameWidth: number): CropView {
  const r = cropRectFor(width, height, view);
  const perPx = r.sw / Math.max(frameWidth, 1);
  const moved = cropRectFor(width, height, { zoom: view.zoom, cx: r.sx + r.sw / 2 - dx * perPx, cy: r.sy + r.sh / 2 - dy * perPx });
  return { zoom: view.zoom, cx: moved.sx + moved.sw / 2, cy: moved.sy + moved.sh / 2 };
}

/** The view after changing the zoom, keeping the same middle where it can. */
export function zoomView(width: number, height: number, view: CropView, zoom: number): CropView {
  const z = Math.min(Math.max(zoom, 1), maxCropZoom(width, height));
  const r = cropRectFor(width, height, { ...view, zoom: z });
  return { zoom: z, cx: r.sx + r.sw / 2, cy: r.sy + r.sh / 2 };
}
