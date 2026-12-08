/**
 * On the marketing calendar: the "Product drop / launch" button and the list
 * of menu changes still to come. Each one is also a phase on the calendar
 * itself (its dates follow the change).
 */
import { useState } from "react";
import { ChefHat, Plus } from "lucide-react";
import { KIND_LABEL, dayText } from "@/lib/menu-change-text";
import { useMenuChanges, type MenuChange } from "./api";
import { MenuChangeModal } from "./menu-change-modal";

export function MenuChangesSection({ today, openId, onOpen }: {
  today: string;
  /** A change opened from its phase on the calendar (-1 = a new one). */
  openId: number | null;
  onOpen: (id: number | null) => void;
}) {
  const { data } = useMenuChanges();
  const [adding, setAdding] = useState(false);
  const all = data?.changes ?? [];
  const upcoming = all
    .filter(c => (c.endDate ?? c.deliveryFrom) >= today)
    .sort((a, b) => a.productionFrom.localeCompare(b.productionFrom));
  const open: MenuChange | null = openId != null ? all.find(c => c.id === openId) ?? null : null;

  return (
    <div className="rounded-2xl border-2 border-border bg-card p-3.5 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <ChefHat className="w-5 h-5 text-primary flex-shrink-0" />
        <h3 className="flex-1 font-semibold">Menu changes <span className="font-normal text-muted-foreground">· drive the ordering advice on the Orders page</span></h3>
        <button onClick={() => setAdding(true)} className="px-3.5 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold flex items-center gap-1.5">
          <Plus className="w-4 h-4" /> Product drop / launch
        </button>
      </div>
      {upcoming.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing coming onto or off the menu yet.</p>
      ) : (
        <ul className="grid gap-2 grid-cols-1 lg:grid-cols-2">
          {upcoming.map(c => (
            <li key={c.id}>
              <button onClick={() => onOpen(c.id)} className="w-full text-left rounded-xl border border-border px-3 py-2.5 hover:bg-secondary/50 min-h-[48px]">
                <span className="block font-semibold text-primary underline-offset-2 hover:underline">{KIND_LABEL[c.kind]}: {c.recipeName}</span>
                <span className="block text-sm text-muted-foreground">
                  {c.kind === "retire"
                    ? `Last production ${dayText(c.productionFrom)} · last delivery ${dayText(c.deliveryFrom)}`
                    : `Production from ${dayText(c.productionFrom)} · delivery from ${dayText(c.deliveryFrom)}`}
                  {` · ${c.batchesPerProduction} batches a day`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {adding && <MenuChangeModal change={null} defaultDay={today} onClose={() => setAdding(false)} />}
      {open && <MenuChangeModal key={open.id} change={open} defaultDay={today} onClose={() => onOpen(null)} />}
    </div>
  );
}
