/**
 * Bulk order changes — the filters, in a panel that opens, is edited, and is
 * applied in one go (Graeme, 9 Dec 2026: "I don't want loads of buttons
 * visible at once … open the filters, amend them, apply them"). What is
 * applied shows as chips on the page. Objective C.
 */
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { NO_FILTERS, type Filters } from "./api";

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-sm font-semibold">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

function DateRange({ from, to, onChange }: { from: string; to: string; onChange: (from: string, to: string) => void }) {
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
      <Input type="date" value={from} max={to || undefined} onChange={e => onChange(e.target.value, to)} aria-label="From" />
      <span className="text-sm text-muted-foreground">to</span>
      <Input type="date" value={to} min={from || undefined} onChange={e => onChange(from, e.target.value)} aria-label="To" />
    </div>
  );
}

export function FiltersPanel({ open, applied, onApply, onClose }: {
  open: boolean;
  applied: Filters;
  onApply: (f: Filters) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<Filters>(applied);
  useEffect(() => { if (open) setDraft(applied); }, [open, applied]);
  const set = (patch: Partial<Filters>) => setDraft(d => ({ ...d, ...patch }));
  const subs: Array<{ value: Filters["subscription"]; label: string }> = [
    { value: "", label: "All orders" }, { value: "only", label: "Subscription only" }, { value: "exclude", label: "Not subscription" },
  ];
  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="w-[calc(100vw-2rem)] sm:max-w-[560px] max-h-[92dvh] p-0 gap-0 flex flex-col bg-card border-border rounded-2xl">
        <DialogHeader className="p-5 pb-3 shrink-0">
          <DialogTitle>Filters</DialogTitle>
          <DialogDescription>Set as many as you need — an order must pass all of them. Nothing changes until you press Apply.</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col min-h-0 flex-1"
          onSubmit={e => { e.preventDefault(); onApply(draft); onClose(); }}
        >
          <div className="px-5 pb-4 space-y-4 overflow-y-auto min-h-0 flex-1">
            <Field label="Postcode starts with" hint="An area or district, e.g. SS or LU7. Several with commas: SS, LU7.">
              <Input value={draft.postcode} onChange={e => set({ postcode: e.target.value })} placeholder="SS" autoCapitalize="characters" />
            </Field>
            <Field label="Includes product" hint="Part of the product name, e.g. christmas dinner.">
              <Input value={draft.product} onChange={e => set({ product: e.target.value })} placeholder="christmas dinner" />
            </Field>
            <Field label="Has tag" hint="A Shopify order tag, e.g. waiting. Several with commas = has all of them.">
              <Input value={draft.tag} onChange={e => set({ tag: e.target.value })} placeholder="waiting" />
            </Field>
            <div className="space-y-1">
              <span className="text-sm font-semibold">Subscription</span>
              <div className="flex flex-wrap gap-2">
                {subs.map(s => (
                  <button key={s.value || "all"} type="button" onClick={() => set({ subscription: s.value })}
                    className={cn("h-10 px-3 rounded-lg border-2 text-sm font-semibold",
                      draft.subscription === s.value ? "border-primary bg-primary/5 text-primary" : "border-border bg-card")}>
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
            <Field label="Delivery date">
              <DateRange from={draft.from} to={draft.to} onChange={(from, to) => set({ from, to })} />
            </Field>
            <Field label="Order placed">
              <DateRange from={draft.orderedFrom} to={draft.orderedTo} onChange={(orderedFrom, orderedTo) => set({ orderedFrom, orderedTo })} />
            </Field>
          </div>
          <div className="shrink-0 border-t border-border p-4 flex flex-wrap gap-2 justify-between">
            <Button type="button" variant="ghost" onClick={() => setDraft(NO_FILTERS)}>Clear all</Button>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
              <Button type="submit">Apply filters</Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
