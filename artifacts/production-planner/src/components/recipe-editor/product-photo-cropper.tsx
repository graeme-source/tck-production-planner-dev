/**
 * Crop a recipe's product photo by hand (Graeme, 9 Dec 2026: "I need to be
 * able to choose which bit I want to include in the image. I need to make
 * them 1,000 by 750, and I want to avoid having to open Photoshop").
 * Objective A.
 *
 * A window with the photo under a fixed 4:3 frame: drag the photo to move
 * it, zoom with the slider, the + / − buttons, the mouse wheel or a pinch.
 * "Use this crop" saves exactly what is in the frame as a 1000 × 750 JPEG.
 * The sums are in lib/photo-crop.ts.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Loader2, Minus, Plus, RotateCcw, X } from "lucide-react";
import { PRODUCT_PHOTO_MIN_HEIGHT, PRODUCT_PHOTO_MIN_WIDTH } from "@workspace/product-labels";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cropRectFor, dragView, maxCropZoom, startingView, zoomView, type CropView } from "@/lib/photo-crop";

export function ProductPhotoCropper({ file, onCancel, onCropped }: {
  file: File;
  onCancel: () => void;
  /** The 1000 × 750 JPEG of what was in the frame. */
  onCropped: (cropped: File) => void;
}) {
  const url = useMemo(() => URL.createObjectURL(file), [file]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);

  // The photo the right way up (the camera's rotation applied).
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<CropView | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let gone = false;
    createImageBitmap(file, { imageOrientation: "from-image" })
      .then(b => { if (gone) { b.close(); return; } setBitmap(b); setView(startingView(b.width, b.height)); })
      .catch(() => { if (!gone) setError("This device couldn't open that photo — try a JPEG."); });
    return () => { gone = true; };
  }, [file]);
  useEffect(() => () => bitmap?.close(), [bitmap]);

  const frame = useRef<HTMLDivElement>(null);
  // Fingers / mouse on the frame: one drags, two pinch.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ distance: number; zoom: number } | null>(null);

  const w = bitmap?.width ?? 0;
  const h = bitmap?.height ?? 0;
  const maxZoom = bitmap ? maxCropZoom(w, h) : 1;
  const rect = bitmap && view ? cropRectFor(w, h, view) : null;

  const move = (dx: number, dy: number) => {
    const fw = frame.current?.clientWidth ?? 1;
    setView(v => (v ? dragView(w, h, v, dx, dy, fw) : v));
  };
  const zoomTo = (z: number) => setView(v => (v ? zoomView(w, h, v, z) : v));

  function down(e: React.PointerEvent) {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2 && view) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { distance: Math.hypot(a.x - b.x, a.y - b.y), zoom: view.zoom };
    }
  }
  function drag(e: React.PointerEvent) {
    const last = pointers.current.get(e.pointerId);
    if (!last) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch.current.distance > 0) zoomTo(pinch.current.zoom * (d / pinch.current.distance));
      return;
    }
    move(e.clientX - last.x, e.clientY - last.y);
  }
  function up(e: React.PointerEvent) {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  }

  async function save() {
    if (!bitmap || !rect) return;
    setSaving(true);
    setError(null);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = PRODUCT_PHOTO_MIN_WIDTH;
      canvas.height = PRODUCT_PHOTO_MIN_HEIGHT;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no canvas");
      ctx.imageSmoothingQuality = "high";
      // White behind a see-through PNG — JPEG has no transparency.
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.92));
      if (!blob) throw new Error("no image");
      onCropped(new File([blob], `${file.name.replace(/\.[^.]+$/, "") || "photo"}.jpg`, { type: "image/jpeg" }));
    } catch {
      setError("This device couldn't crop the photo — try again, or on another device.");
      setSaving(false);
    }
  }

  const canZoom = maxZoom > 1.001;
  const btn = "min-h-12 min-w-12 rounded-xl border-2 border-border inline-flex items-center justify-center hover:bg-secondary disabled:opacity-40";
  return (
    <Dialog open onOpenChange={o => { if (!o && !saving) onCancel(); }}>
      <DialogContent className="p-0 gap-0 flex flex-col w-[calc(100vw-1rem)] sm:max-w-2xl max-h-[92dvh] overflow-hidden bg-card border-border rounded-2xl [&>button:last-child]:hidden">
        <div className="flex items-center gap-3 px-5 py-4 border-b border-border">
          <DialogTitle className="flex-1 font-display font-bold text-lg">Crop the product photo</DialogTitle>
          <button type="button" onClick={onCancel} disabled={saving} className="p-2 rounded-lg hover:bg-secondary" aria-label="Close"><X className="w-6 h-6" /></button>
        </div>
        <DialogDescription className="sr-only">Choose the part of the photo to keep. It is saved at 1000 by 750 pixels.</DialogDescription>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <p className="text-base">Drag the photo to choose the part you want. What's inside the frame is saved at <b>{PRODUCT_PHOTO_MIN_WIDTH} × {PRODUCT_PHOTO_MIN_HEIGHT}</b>.</p>

          <div
            ref={frame}
            onPointerDown={down} onPointerMove={drag} onPointerUp={up} onPointerCancel={up}
            onWheel={e => { if (view) zoomTo(view.zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08)); }}
            className="relative w-full aspect-[4/3] overflow-hidden rounded-xl border-2 border-primary bg-secondary cursor-grab active:cursor-grabbing select-none"
            style={{ touchAction: "none" }}
          >
            {rect ? (
              <img
                src={url} alt="" draggable={false}
                className="absolute max-w-none pointer-events-none"
                style={{ width: `${(w / rect.sw) * 100}%`, left: `${(-rect.sx / rect.sw) * 100}%`, top: `${(-rect.sy / rect.sh) * 100}%` }}
              />
            ) : !error && (
              <p className="absolute inset-0 flex items-center justify-center gap-2 text-base"><Loader2 className="w-5 h-5 animate-spin" /> Opening the photo…</p>
            )}
            {/* Rule-of-thirds guides, to help line it up. */}
            {rect && (
              <div className="absolute inset-0 pointer-events-none grid grid-cols-3 grid-rows-3">
                {Array.from({ length: 9 }, (_, i) => <span key={i} className="border border-white/25" />)}
              </div>
            )}
          </div>

          {view && (
            <div className="flex items-center gap-3">
              <button type="button" className={btn} disabled={!canZoom || view.zoom <= 1} onClick={() => zoomTo(view.zoom / 1.15)} aria-label="Zoom out"><Minus className="w-5 h-5" /></button>
              <input
                type="range" min={1} max={maxZoom} step={0.01} value={view.zoom} disabled={!canZoom}
                onChange={e => zoomTo(Number(e.target.value))}
                className="flex-1 h-12 accent-primary" aria-label="Zoom"
              />
              <button type="button" className={btn} disabled={!canZoom || view.zoom >= maxZoom} onClick={() => zoomTo(view.zoom * 1.15)} aria-label="Zoom in"><Plus className="w-5 h-5" /></button>
              <button type="button" className={btn} onClick={() => setView(startingView(w, h))} aria-label="Start again" title="Start again"><RotateCcw className="w-5 h-5" /></button>
            </div>
          )}
          {bitmap && (
            <p className="text-sm text-muted-foreground">
              Your photo is {w} × {h}. {canZoom
                ? "Zoom stops where the saved picture would start to go blurry."
                : "It's too small to zoom in without going blurry, so you can only move it."}
            </p>
          )}
          {error && <p className="text-base text-destructive flex items-start gap-2"><AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" /> {error}</p>}
        </div>

        <div className="border-t border-border px-5 py-3.5 flex items-center gap-3 flex-wrap">
          <span className="flex-1" />
          <button type="button" onClick={onCancel} disabled={saving} className="min-h-12 px-4 rounded-xl border-2 border-border text-base font-semibold hover:bg-secondary">Cancel</button>
          <button type="button" onClick={() => void save()} disabled={!rect || saving}
            className="min-h-12 px-5 rounded-xl bg-emerald-600 text-white text-base font-semibold hover:bg-emerald-700 disabled:opacity-50 inline-flex items-center gap-2">
            {saving && <Loader2 className="w-5 h-5 animate-spin" />} Use this crop
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
