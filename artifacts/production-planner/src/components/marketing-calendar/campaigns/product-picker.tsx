/** Which Shopify products a campaign features (11 Dec 2026). Read-only on Shopify. */
import { useState } from "react";
import { Loader2, Plus, X } from "lucide-react";
import type { ProductFact } from "@workspace/marketing-calendar";
import { cn } from "@/lib/utils";
import { BTN, INPUT } from "./bits";
import { useCampaignProducts } from "./api";

const state = (p: ProductFact) => !p.live ? "not live" : p.available === 0 ? "sold out" : p.available == null ? "on sale" : `${p.available} in stock`;

export function ProductPicker({ value, onChange, facts }: { value: number[]; onChange: (ids: number[]) => void; facts: ProductFact[] | undefined }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const q = useCampaignProducts(open || value.length > 0);
  const all = q.data?.products ?? [];
  // The live check's answer where there is one; the list's otherwise.
  const find = (id: number) => facts?.find(p => p.id === id) ?? all.find(p => p.id === id);
  const shown = all.filter(p => !value.includes(p.id) && p.title.toLowerCase().includes(search.trim().toLowerCase())).slice(0, 40);

  return (
    <div className="space-y-2">
      {value.length > 0 && (
        <ul className="space-y-1.5">
          {value.map(id => {
            const p = find(id);
            const bad = p != null && (!p.live || p.available === 0);
            return (
              <li key={id} className="flex items-center gap-2.5 rounded-xl border border-border p-2">
                {p?.imageUrl ? <img src={p.imageUrl} alt="" className="w-11 h-11 rounded-lg object-cover flex-shrink-0" /> : <span className="w-11 h-11 rounded-lg bg-secondary flex-shrink-0" />}
                <span className="flex-1 min-w-0 text-sm"><b className="break-words">{p?.title ?? `Product ${id}`}</b>
                  {p && <span className={cn("block", bad ? "text-red-600 font-semibold" : "text-muted-foreground")}>{state(p)}</span>}</span>
                <button type="button" onClick={() => onChange(value.filter(v => v !== id))} className="p-2 rounded-lg hover:bg-secondary" aria-label={`Remove ${p?.title ?? "product"}`}><X className="w-4 h-4" /></button>
              </li>
            );
          })}
        </ul>
      )}
      {!open ? <button type="button" className={BTN} onClick={() => setOpen(true)}><Plus className="w-4 h-4" /> Add a product</button> : (
        <div className="rounded-xl border border-border p-2 space-y-2">
          <div className="flex gap-2">
            <input autoFocus value={search} onChange={e => setSearch(e.target.value)} placeholder="Search products…" className={INPUT} />
            <button type="button" className={BTN} onClick={() => { setOpen(false); setSearch(""); }}>Done</button>
          </div>
          {q.isLoading && <p className="text-sm text-muted-foreground flex items-center gap-2 px-1"><Loader2 className="w-4 h-4 animate-spin" /> Reading Shopify…</p>}
          {q.error && <p className="text-sm text-destructive px-1">{(q.error as Error).message}</p>}
          <ul className="max-h-64 overflow-y-auto space-y-1">
            {shown.map(p => (
              <li key={p.id}>
                <button type="button" onClick={() => onChange([...value, p.id])} className="w-full text-left flex items-center gap-2.5 rounded-lg p-1.5 hover:bg-secondary/60">
                  {p.imageUrl ? <img src={p.imageUrl} alt="" loading="lazy" className="w-10 h-10 rounded-lg object-cover flex-shrink-0" /> : <span className="w-10 h-10 rounded-lg bg-secondary flex-shrink-0" />}
                  <span className="text-sm min-w-0"><b className="break-words">{p.title}</b> <span className="text-muted-foreground">· {state(p)}</span></span>
                </button>
              </li>
            ))}
            {!q.isLoading && shown.length === 0 && <li className="text-sm text-muted-foreground px-1.5 py-1">Nothing matches.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
