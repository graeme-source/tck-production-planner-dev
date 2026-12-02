/**
 * Big-week packaging check — choosing which supplies go out with every
 * order (Graeme, 2 Dec 2026: "ice packs, small insulation, small boxes.
 * They're the key three"). Each change saves on its own and says so.
 */
import { useEffect, useMemo, useState } from "react";
import { Check, Loader2, Search, TriangleAlert } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SUPPLIES_KEY, usePackagingSupplies, useSavePackagingLink, type BoxUse, type PackagingLink, type PackagingSupply } from "./api";
import { useQueryClient } from "@tanstack/react-query";

const BOX_LABEL: Record<BoxUse, string> = { small: "Small box orders", large: "Large box orders", every: "Every order" };

type SaveState = "idle" | "saving" | "saved" | "failed";

function SupplyRow({ supply }: { supply: PackagingSupply }) {
  const qc = useQueryClient();
  const save = useSavePackagingLink();
  const [link, setLink] = useState<PackagingLink>({ box: supply.box, perOrder: supply.perOrder, iceRule: supply.iceRule });
  const [perOrderText, setPerOrderText] = useState(String(supply.perOrder));
  const [state, setState] = useState<SaveState>("idle");
  const [problem, setProblem] = useState("");

  const send = (next: PackagingLink) => {
    setLink(next);
    setState("saving");
    save.mutate({ ingredientId: supply.ingredientId, link: next }, {
      onSuccess: () => { setState("saved"); return qc.invalidateQueries({ queryKey: SUPPLIES_KEY }); },
      onError: (e: Error) => { setState("failed"); setProblem(e.message); },
    });
  };
  const savePerOrder = () => {
    const n = Number(perOrderText);
    if (!Number.isFinite(n) || n <= 0) { setState("failed"); setProblem("Type how many one order uses."); return; }
    if (n !== link.perOrder) send({ ...link, perOrder: n });
  };

  return (
    <li className="rounded-xl border border-border bg-card p-3 space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-48">
          <p className="text-base font-semibold">{supply.name}</p>
          {supply.supplierName && <p className="text-sm text-muted-foreground">{supply.supplierName}</p>}
        </div>
        <select
          aria-label={`${supply.name}: which orders use it`}
          className="h-11 rounded-xl border-2 border-border bg-background px-3 text-base"
          value={link.box ?? ""}
          onChange={e => send({ ...link, box: (e.target.value || null) as BoxUse | null })}
        >
          <option value="">Not used per order</option>
          {(Object.keys(BOX_LABEL) as BoxUse[]).map(b => <option key={b} value={b}>{BOX_LABEL[b]}</option>)}
        </select>
      </div>
      {link.box != null && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="number" inputMode="decimal" min={0} step="any"
              className="h-11 w-20 rounded-xl border-2 border-border bg-background px-3 text-base tabular-nums disabled:opacity-50"
              value={perOrderText}
              onChange={e => setPerOrderText(e.target.value)}
              onBlur={savePerOrder}
              onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
            />
            <span>{supply.unit} per order{link.iceRule ? " if the ice pack rule is off" : ""}</span>
          </label>
          <label className="flex items-center gap-2 min-h-11">
            <input type="checkbox" className="h-5 w-5" checked={link.iceRule} onChange={e => send({ ...link, iceRule: e.target.checked })} />
            <span>Ice packs: follow today's ice pack rule</span>
          </label>
        </div>
      )}
      <p aria-live="polite" className="text-sm min-h-5">
        {state === "saving" && <span className="flex items-center gap-1 text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Saving…</span>}
        {state === "saved" && <span className="flex items-center gap-1 text-emerald-700 dark:text-emerald-400"><Check className="w-4 h-4" /> Saved</span>}
        {state === "failed" && (
          <span className="flex flex-wrap items-center gap-2 text-red-700 dark:text-red-300 font-semibold">
            <TriangleAlert className="w-4 h-4" /> Not saved: {problem}
            <button type="button" className="underline" onClick={() => send(link)}>Try again</button>
          </span>
        )}
      </p>
    </li>
  );
}

export function PackagingSetupDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { data, isLoading, error } = usePackagingSupplies(open);
  const [q, setQ] = useState("");
  // The order is fixed while the dialog is open, so a row doesn't jump to
  // the top the moment it's switched on.
  const [order, setOrder] = useState<number[] | null>(null);
  useEffect(() => { if (!open) { setOrder(null); setQ(""); } }, [open]);
  useEffect(() => { if (open && data && order == null) setOrder(data.supplies.map(s => s.ingredientId)); }, [open, data, order]);

  const rows = useMemo(() => {
    if (!data || !order) return [];
    const byId = new Map(data.supplies.map(s => [s.ingredientId, s]));
    const words = q.trim().toLowerCase();
    return order.map(id => byId.get(id)).filter((s): s is PackagingSupply => !!s && (!words || s.name.toLowerCase().includes(words)));
  }, [data, order, q]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-2xl max-h-[92dvh] p-0 gap-0 flex flex-col rounded-2xl">
        <DialogHeader className="p-5 pb-3 border-b pr-12">
          <DialogTitle>Packaging used on every order</DialogTitle>
          <DialogDescription>
            Choose the supplies that go out with each order: the small box, its insulation, the ice packs. The Orders page then warns when a big week would run them out before the kanban gets more in.
          </DialogDescription>
          <label className="relative block pt-2">
            <Search className="absolute left-3 top-1/2 mt-1 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input
              type="search" placeholder="Find a supply" value={q} onChange={e => setQ(e.target.value)}
              className="h-11 w-full rounded-xl border-2 border-border bg-background pl-9 pr-3 text-base"
            />
          </label>
        </DialogHeader>
        <div className="overflow-y-auto p-5">
          {isLoading && <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Loading supplies…</p>}
          {error && <p className="text-red-700 dark:text-red-300 font-semibold">Couldn't load the supplies: {(error as Error).message}</p>}
          {data && rows.length === 0 && <p className="text-muted-foreground">No supply matches that.</p>}
          <ul className="space-y-2">
            {rows.map(s => <SupplyRow key={s.ingredientId} supply={s} />)}
          </ul>
        </div>
      </DialogContent>
    </Dialog>
  );
}
