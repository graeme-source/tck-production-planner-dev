/**
 * One-off deliveries in "Add a delivery" (Graeme, 3 Dec 2026): "we order
 * things from obscure suppliers that we just order once from … it asked us
 * to add a supplier and wouldn't let us continue. We need to just be able
 * to type a miscellaneous supplier name in there and also take a picture of
 * the delivery note or invoice … it can just create the record for us."
 *
 *   OneOffSupplierName   the typed name, in place of picking a supplier.
 *   PaperworkPhotoFill   photo the invoice or delivery note; who it's from
 *                        and what's on it come back to fill the list. The
 *                        pages are handed up so the photo is saved with the
 *                        delivery once it's recorded.
 *
 * Objectives D (every delivery goes through goods-in) and F (no set-up for
 * something bought once).
 */
import { useMutation } from "@tanstack/react-query";
import { Camera, CheckCircle2, X } from "lucide-react";
import { PageTaker, usePages } from "@/components/deliveries/invoice-photo-check";
import { cn } from "@/lib/utils";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export interface PaperworkReading {
  supplierName: string | null;
  /** Set when the paperwork is from a supplier already on the system. */
  knownSupplier: { id: number; name: string } | null;
  lines: Array<{ description: string; quantity: number; unit: string; unitPrice: number | null }>;
}

export interface PaperworkPage { blob: Blob; name: string }

export function OneOffSupplierName({ value, onChange, inputRef }: {
  value: string;
  onChange: (v: string) => void;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  return (
    <label className="block">
      <span className="text-sm font-semibold text-muted-foreground">Who's it from? Just type the name — no need to set them up</span>
      <input
        ref={inputRef}
        value={value}
        onChange={e => onChange(e.target.value)}
        maxLength={120}
        autoComplete="off"
        placeholder="e.g. Midlands Catering Spares"
        className={cn(
          "mt-1 w-full h-12 px-3 rounded-xl border-2 bg-background text-base font-semibold focus:outline-none focus:border-primary",
          value.trim() ? "border-border" : "border-amber-400",
        )}
      />
    </label>
  );
}

export function PaperworkPhotoFill({ kept, onRead, onDiscard }: {
  /** How many pages are being kept for this delivery (0 = none yet). */
  kept: number;
  onRead: (reading: PaperworkReading, pages: PaperworkPage[]) => void;
  onDiscard: () => void;
}) {
  const taker = usePages();
  const read = useMutation({
    mutationFn: async (): Promise<PaperworkReading> => {
      const r = await fetch(`${BASE}/api/deliveries/unexpected/read-invoice`, { method: "POST", credentials: "include", body: taker.form() });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((body as { error?: string }).error ?? "Couldn't read that — try again, or type it in.");
      return body as PaperworkReading;
    },
    onSuccess: (reading) => {
      onRead(reading, taker.pages.map(p => ({ blob: p.blob, name: p.name })));
      taker.clear();
    },
  });

  if (kept > 0 && taker.pages.length === 0 && !read.isPending) {
    return (
      <div className="rounded-2xl border-2 border-[#7cb342] bg-[#7cb342]/10 px-4 py-3 flex items-center gap-3">
        <CheckCircle2 className="w-6 h-6 text-[#7cb342] shrink-0" />
        <p className="flex-1 min-w-0 text-sm">
          <span className="font-bold">Photo read{kept > 1 ? ` (${kept} pages)` : ""}.</span>{" "}
          Check the list is right — the photo is saved with the delivery when you record it.
        </p>
        <button type="button" onClick={onDiscard} aria-label="Remove the photo"
          className="w-11 h-11 rounded-xl flex items-center justify-center text-muted-foreground hover:text-destructive hover:bg-destructive/10 shrink-0">
          <X className="w-5 h-5" />
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border-2 border-dashed border-border bg-card px-4 py-3 space-y-3">
      <p className="text-sm flex items-start gap-2">
        <Camera className="w-5 h-5 text-primary shrink-0 mt-0.5" />
        <span>
          <span className="font-bold">Got the invoice or delivery note?</span>{" "}
          Photo it and the supplier and items are filled in for you.
        </span>
      </p>
      <PageTaker taker={taker} busy={read.isPending} goLabel={(n) => (n > 1 ? `Read ${n} pages` : "Read it")} onGo={() => read.mutate()} />
      {read.isError && <p className="text-sm text-destructive">{(read.error as Error).message}</p>}
    </div>
  );
}
