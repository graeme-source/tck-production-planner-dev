/**
 * Test invoice capture at goods-in (Graeme, 1 Dec 2026). Objectives D and I.
 *
 * The feature is OFF for the team: this is a test tool behind a small
 * "Test invoice capture" button on any delivery, old ones included. Photo an
 * invoice and Claude reads its lines and checks them against the order (and
 * what goods-in recorded, on a received delivery). NOTHING is saved — not to
 * the delivery and not to Finance — so Graeme can judge how well it reads
 * hard invoices (Brakes' green paper) and pack quantities before it's
 * switched on. When it is, the photo will go to Finance ("Photographed at the
 * front door") and its numbers can be put into the lines.
 *
 * Several pages (2 Dec 2026): "a two- or three-page invoice … add one and
 * then immediately take another". Each photo joins the pages; "Add page 2"
 * opens the camera again; the pages are read together as one invoice.
 */
import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Camera, ChevronDown, ChevronRight, FileText, FlaskConical, Loader2, Plus, RotateCcw, ScanText, X } from "lucide-react";
import { compressPhoto } from "@/components/deliveries/issue-photos";
import { cn } from "@/lib/utils";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

type CheckStatus = "matches" | "differs" | "not_invoiced" | "unclear" | "not_checked";
interface CheckRow {
  lineId: number; name: string; unit: string | null; ordered: number; received: number | null;
  invoiced: number | null; status: CheckStatus; suggestReceived: number | null; invoiceText: string | null;
}
interface TestResult {
  check: { rows: CheckRow[]; extras: Array<{ description: string; quantity: number | null; unit: string | null }> };
  read: Array<{ description: string; code: string | null; quantity: number | null; unit: string | null; lineTotal: number | null; isCharge: boolean; ingredientName: string | null; nativePerUnit: number | null }>;
}

/** Up to this many pages per invoice — matches the server. */
const MAX_PAGES = 6;

interface TakenPage { blob: Blob; name: string; url: string | null }

const num = (n: number) => n.toLocaleString("en-GB", { maximumFractionDigits: 2 });
const qty = (n: number | null, unit: string | null) => (n == null ? "—" : `${num(n)}${unit ? ` ${unit}` : ""}`);

const STATUS: Record<CheckStatus, { label: string; cls: string }> = {
  matches: { label: "Matches", cls: "text-green-700 dark:text-green-400" },
  differs: { label: "Different", cls: "text-amber-700 dark:text-amber-300 font-semibold" },
  not_invoiced: { label: "Not on invoice", cls: "text-red-700 dark:text-red-300 font-semibold" },
  unclear: { label: "Couldn't read", cls: "text-muted-foreground font-semibold" },
  not_checked: { label: "Not checked", cls: "text-muted-foreground" },
};

/** The small button on a delivery, and the test panel it opens. */
export function InvoiceCaptureTest({ orderId }: { orderId: number }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="min-h-10 px-3 rounded-lg border border-dashed border-border text-sm text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5">
        <FlaskConical className="w-4 h-4" /> Test invoice capture
      </button>
    );
  }
  return <TestPanel orderId={orderId} onClose={() => setOpen(false)} />;
}

function TestPanel({ orderId, onClose }: { orderId: number; onClose: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [showRead, setShowRead] = useState(false);
  const [pages, setPages] = useState<TakenPage[]>([]);
  const [adding, setAdding] = useState(false);
  // Thumbnails' object URLs go when the panel does.
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  useEffect(() => () => { for (const p of pagesRef.current) if (p.url) URL.revokeObjectURL(p.url); }, []);
  const read = useMutation({
    mutationFn: async (taken: TakenPage[]): Promise<TestResult> => {
      const form = new FormData();
      for (const p of taken) form.append("files", p.blob, p.name);
      const r = await fetch(`${BASE}/api/deliveries/${orderId}/invoice-photo-test`, { method: "POST", credentials: "include", body: form });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((body as { error?: string }).error ?? "Couldn't read that invoice — try again.");
      return body as TestResult;
    },
  });
  const pick = () => fileRef.current?.click();
  const addPage = async (file: File) => {
    setAdding(true);
    try {
      const pdf = file.type === "application/pdf";
      const blob = pdf ? file : await compressPhoto(file);
      setPages(ps => [...ps, { blob, name: pdf ? file.name : `page-${ps.length + 1}.jpg`, url: pdf ? null : URL.createObjectURL(blob) }]);
    } finally {
      setAdding(false);
    }
  };
  const removePage = (i: number) => setPages(ps => {
    const gone = ps[i];
    if (gone?.url) URL.revokeObjectURL(gone.url);
    return ps.filter((_, j) => j !== i);
  });
  const startAgain = () => {
    for (const p of pages) if (p.url) URL.revokeObjectURL(p.url);
    setPages([]);
    read.reset();
  };
  const hasPdf = pages.some(p => p.url == null);
  const result = read.data;
  const rows = result?.check.rows ?? [];
  const anyReceived = rows.some((r) => r.received != null);
  const count = (s: CheckStatus) => rows.filter((r) => r.status === s).length;

  return (
    <div className="rounded-2xl border-2 border-dashed border-amber-400/70 bg-amber-50/50 dark:bg-amber-950/20 p-4 space-y-3">
      <input
        ref={fileRef} type="file" accept="image/*,application/pdf" capture="environment" className="hidden"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void addPage(f); }}
      />
      <div className="flex items-start gap-2">
        <div className="flex-1 min-w-0">
          <p className="text-base font-semibold flex items-center gap-2"><FlaskConical className="w-5 h-5 text-amber-600" /> Test invoice capture</p>
          <p className="text-sm text-muted-foreground">Photo this delivery's invoice to see what it reads and how it compares. Nothing is saved — not to the delivery, not to Finance.</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close the test" className="p-2 -m-1 text-muted-foreground hover:text-foreground"><X className="w-5 h-5" /></button>
      </div>

      {pages.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {pages.map((p, i) => (
            <div key={i} className="relative w-24 h-32 rounded-lg border border-border bg-card overflow-hidden">
              {p.url
                ? <img src={p.url} alt={`Page ${i + 1}`} className="w-full h-full object-cover" />
                : <span className="w-full h-full flex flex-col items-center justify-center gap-1 text-xs text-muted-foreground"><FileText className="w-6 h-6" /> PDF</span>}
              <span className="absolute left-1 bottom-1 rounded bg-black/70 text-white text-xs font-semibold px-1.5 py-0.5">Page {i + 1}</span>
              {!read.isPending && !result && (
                <button type="button" onClick={() => removePage(i)} aria-label={`Remove page ${i + 1}`} className="absolute right-1 top-1 rounded-full bg-black/70 text-white p-1"><X className="w-3.5 h-3.5" /></button>
              )}
            </div>
          ))}
        </div>
      )}

      {read.isPending ? (
        <p className="flex items-center gap-2 text-base font-semibold"><Loader2 className="w-5 h-5 animate-spin text-primary" /> Reading {pages.length > 1 ? `all ${pages.length} pages` : "the invoice"}… about half a minute</p>
      ) : result ? (
        <button type="button" onClick={startAgain} className="min-h-12 px-5 rounded-xl border border-border bg-card font-semibold inline-flex items-center gap-2">
          <RotateCcw className="w-5 h-5" /> Start again
        </button>
      ) : pages.length === 0 ? (
        <button type="button" onClick={pick} disabled={adding} className="min-h-12 px-5 rounded-xl bg-primary text-primary-foreground font-semibold inline-flex items-center gap-2">
          {adding ? <Loader2 className="w-5 h-5 animate-spin" /> : <Camera className="w-5 h-5" />} Photo the invoice
        </button>
      ) : (
        <div className="flex flex-wrap gap-2">
          {!hasPdf && pages.length < MAX_PAGES && (
            <button type="button" onClick={pick} disabled={adding} className="min-h-12 px-5 rounded-xl border-2 border-primary text-primary font-semibold inline-flex items-center gap-2">
              {adding ? <Loader2 className="w-5 h-5 animate-spin" /> : <Plus className="w-5 h-5" />} Add page {pages.length + 1}
            </button>
          )}
          <button type="button" onClick={() => read.mutate(pages)} disabled={adding} className="min-h-12 px-5 rounded-xl bg-primary text-primary-foreground font-semibold inline-flex items-center gap-2">
            <ScanText className="w-5 h-5" /> {pages.length > 1 ? `Read all ${pages.length} pages` : "That's all — read it"}
          </button>
        </div>
      )}
      {pages.length === 1 && !result && !read.isPending && !hasPdf && (
        <p className="text-xs text-muted-foreground">More than one page? Add each page before reading — they're read together as one invoice.</p>
      )}
      {read.isError && <p className="text-sm text-destructive">{(read.error as Error).message}</p>}

      {result && !read.isPending && (
        <>
          <p className="text-sm">
            <span className="font-semibold">{count("matches")} match</span>
            {count("differs") > 0 && <> · <span className="font-semibold text-amber-700 dark:text-amber-300">{count("differs")} different</span></>}
            {count("not_invoiced") > 0 && <> · <span className="font-semibold text-red-700 dark:text-red-300">{count("not_invoiced")} not on the invoice</span></>}
            {count("unclear") > 0 && <> · <span className="font-semibold">{count("unclear")} couldn't read</span></>}
            {result.check.extras.length > 0 && <> · <span className="font-semibold">{result.check.extras.length} on the invoice but not ordered</span></>}
          </p>
          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs uppercase tracking-wide text-muted-foreground border-b border-border">
                  <th className="text-left font-semibold px-3 py-2">Item</th>
                  <th className="text-right font-semibold px-3 py-2">Ordered</th>
                  {anyReceived && <th className="text-right font-semibold px-3 py-2">Recorded</th>}
                  <th className="text-right font-semibold px-3 py-2">Invoice says</th>
                  <th className="text-left font-semibold px-3 py-2">Result</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.lineId} className="border-b border-border/50 align-top">
                    <td className="px-3 py-2 font-medium">{r.name}{r.invoiceText && <span className="block text-xs text-muted-foreground font-normal">"{r.invoiceText}"</span>}</td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{qty(r.ordered, r.unit)}</td>
                    {anyReceived && <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{qty(r.received, r.unit)}</td>}
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap font-semibold">{qty(r.invoiced, r.unit)}</td>
                    <td className={cn("px-3 py-2 whitespace-nowrap", STATUS[r.status].cls)}>{STATUS[r.status].label}</td>
                  </tr>
                ))}
                {result.check.extras.map((x, i) => (
                  <tr key={`x${i}`} className="border-b border-border/50 align-top">
                    <td className="px-3 py-2 font-medium" colSpan={anyReceived ? 3 : 2}>{x.description}</td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{qty(x.quantity, x.unit)}</td>
                    <td className="px-3 py-2 whitespace-nowrap text-muted-foreground font-semibold">Not ordered</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button type="button" onClick={() => setShowRead((v) => !v)} className="text-sm font-medium inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
            {showRead ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />} Every line exactly as it read it ({result.read.length})
          </button>
          {showRead && (
            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-xs uppercase tracking-wide text-muted-foreground border-b border-border">
                    <th className="text-left font-semibold px-3 py-2">On the invoice</th>
                    <th className="text-right font-semibold px-3 py-2">Qty</th>
                    <th className="text-right font-semibold px-3 py-2">Total</th>
                    <th className="text-left font-semibold px-3 py-2">Matched to</th>
                    <th className="text-right font-semibold px-3 py-2">Each is</th>
                  </tr>
                </thead>
                <tbody>
                  {result.read.map((l, i) => (
                    <tr key={i} className="border-b border-border/50 align-top">
                      <td className="px-3 py-2">{l.code && <span className="text-muted-foreground">{l.code} · </span>}{l.description}</td>
                      <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{qty(l.quantity, l.unit)}</td>
                      <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{l.lineTotal != null ? `£${l.lineTotal.toFixed(2)}` : "—"}</td>
                      <td className="px-3 py-2">{l.isCharge ? <span className="text-muted-foreground">Charge</span> : l.ingredientName ?? <span className="text-muted-foreground">Nothing</span>}</td>
                      <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{l.nativePerUnit != null ? num(l.nativePerUnit) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
