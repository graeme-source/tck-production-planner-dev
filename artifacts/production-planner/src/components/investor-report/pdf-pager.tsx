/**
 * The investor report preview, one page at a time (Graeme, 2 Dec 2026: "I
 * can't see the preview … pagination so I can flick through the pages").
 *
 * Why it draws the pages itself instead of using the browser's PDF viewer: the
 * live app's Content-Security-Policy (frame-src 'self' + YouTube/Vimeo, see
 * api-server lib/csp.ts) blocks an <iframe> pointed at a blob: URL, so on live
 * the preview was a grey "blocked" box (localhost has no CSP, so it worked
 * there). pdf.js draws each page onto a <canvas> from the bytes already in
 * memory — no frame, nothing to block — and it pages the same on desktop
 * Chrome and on iPad Safari, whose PDF frames only ever show page one.
 *
 * Back / Next, the page numbers, ← → keys and a swipe all turn the page.
 */
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// The legacy build runs on older iPad Safari too. Loaded only when a preview
// is first shown, so the rest of the app doesn't carry it.
type PdfJs = typeof import("pdfjs-dist");
let pdfjsReady: Promise<PdfJs> | null = null;
function loadPdfJs(): Promise<PdfJs> {
  pdfjsReady ??= Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs") as unknown as Promise<PdfJs>,
    import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
  ]).then(([lib, worker]) => {
    lib.GlobalWorkerOptions.workerSrc = (worker as { default: string }).default;
    return lib;
  });
  return pdfjsReady;
}

export interface PageLabel { page: number; label: string }

export function PdfPager({ bytes, page, onPage, labels, updating }: {
  /** The PDF; a new array redraws the current page. */
  bytes: Uint8Array | null;
  /** 1-based. */
  page: number;
  onPage: (p: number) => void;
  /** What each page is ("Letter", "P&L chart") — the first page of each section. */
  labels: PageLabel[];
  updating: boolean;
}) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  // Open each new PDF; the old one is let go once the new one is ready, so
  // the page on screen stays put while the next version loads.
  const docRef = useRef<PDFDocumentProxy | null>(null);
  useEffect(() => {
    if (!bytes) return;
    let cancelled = false;
    void loadPdfJs()
      // pdf.js takes ownership of the array it's given, so it gets a copy.
      .then(lib => lib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise)
      .then(d => {
        if (cancelled) { void d.destroy(); return; }
        const old = docRef.current;
        docRef.current = d;
        setError(null);
        setDoc(d);
        if (old) void old.destroy();
      })
      .catch(e => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, [bytes]);
  useEffect(() => () => { void docRef.current?.destroy(); docRef.current = null; }, []);

  const count = doc?.numPages ?? 0;
  const current = count ? Math.min(Math.max(1, page), count) : 1;
  useEffect(() => { if (count && page !== current) onPage(current); }, [count, page, current, onPage]);

  // Fit the page to the panel's width.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.round(el.clientWidth)));
    ro.observe(el);
    setWidth(Math.round(el.clientWidth));
    return () => ro.disconnect();
  }, []);

  // Draw off-screen, then copy across in one go — no blank flash between versions.
  useEffect(() => {
    if (!doc || !width || !canvasRef.current) return;
    let cancelled = false;
    let task: { cancel: () => void } | null = null;
    setDrawing(true);
    (async () => {
      try {
        const p = await doc.getPage(current);
        if (cancelled) return;
        const base = p.getViewport({ scale: 1 });
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = p.getViewport({ scale: (width / base.width) * ratio });
        const off = document.createElement("canvas");
        off.width = Math.floor(viewport.width);
        off.height = Math.floor(viewport.height);
        const ctx = off.getContext("2d");
        if (!ctx) return;
        const t = p.render({ canvasContext: ctx, viewport });
        task = t;
        await t.promise;
        if (cancelled) return;
        const c = canvasRef.current;
        if (!c) return;
        c.width = off.width;
        c.height = off.height;
        c.getContext("2d")?.drawImage(off, 0, 0);
      } catch (e) {
        if (!cancelled && !(e instanceof Error && e.name === "RenderingCancelledException")) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setDrawing(false);
      }
    })();
    return () => { cancelled = true; task?.cancel(); };
  }, [doc, current, width]);

  // ← → turn the page, unless someone is typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (e.key === "ArrowRight" && current < count) onPage(current + 1);
      if (e.key === "ArrowLeft" && current > 1) onPage(current - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [current, count, onPage]);

  // Swipe on a touch screen.
  const touchX = useRef<number | null>(null);

  const labelFor = (n: number) => [...labels].reverse().find(l => l.page <= n);
  const here = labelFor(current);
  const runOn = here && here.page !== current ? ` (page ${current - here.page + 1})` : "";

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Button variant="outline" size="lg" className="h-11 px-3" onClick={() => onPage(current - 1)} disabled={current <= 1} aria-label="Previous page">
          <ChevronLeft className="h-5 w-5" /> Back
        </Button>
        <div className="min-w-0 flex-1 text-center">
          <div className="text-sm font-bold">{count ? `Page ${current} of ${count}` : "Loading…"}</div>
          <div className="truncate text-xs text-muted-foreground">{here ? `${here.label}${runOn}` : " "}</div>
        </div>
        <Button variant="outline" size="lg" className="h-11 px-3" onClick={() => onPage(current + 1)} disabled={current >= count} aria-label="Next page">
          Next <ChevronRight className="h-5 w-5" />
        </Button>
      </div>

      <div ref={boxRef} className="relative w-full overflow-hidden rounded-xl border bg-muted"
        style={{ aspectRatio: "297 / 210" }}
        onTouchStart={e => { touchX.current = e.touches[0]?.clientX ?? null; }}
        onTouchEnd={e => {
          const start = touchX.current;
          touchX.current = null;
          const end = e.changedTouches[0]?.clientX;
          if (start == null || end == null || Math.abs(end - start) < 50) return;
          if (end < start && current < count) onPage(current + 1);
          if (end > start && current > 1) onPage(current - 1);
        }}>
        <canvas ref={canvasRef} className={cn("block h-full w-full bg-white", !doc && "invisible")} />
        {!doc && !error ? <div className="absolute inset-0 flex items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div> : null}
        {error ? <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-destructive">The preview couldn't be drawn: {error}</div> : null}
        {doc && (updating || drawing) ? (
          <span className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-background/90 px-2 py-1 text-xs text-muted-foreground shadow">
            <Loader2 className="h-3 w-3 animate-spin" /> {updating ? "Updating…" : "Drawing…"}
          </span>
        ) : null}
      </div>

      {count > 1 ? (
        <div className="flex flex-wrap justify-center gap-1.5">
          {Array.from({ length: count }, (_, i) => i + 1).map(n => (
            <button key={n} type="button" onClick={() => onPage(n)} title={labelFor(n)?.label}
              aria-label={`Page ${n}${labelFor(n) ? `: ${labelFor(n)!.label}` : ""}`}
              aria-current={n === current ? "page" : undefined}
              className={cn("h-9 min-w-9 rounded-full border px-2 text-sm font-semibold",
                n === current ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted")}>
              {n}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
