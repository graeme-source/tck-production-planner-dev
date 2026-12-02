/**
 * The dated record of an ingredient's or supply's price (Graeme, 2 Dec 2026:
 * "keep a history of every ingredient and supply ... log the prices ...
 * whenever the changes occurred in the system, so we can see them").
 * Read-only: the record is written by the database on every price change
 * (migration 0417), and finished periods on the profit tracker are costed
 * from it. Objective I.
 */
import { useQuery } from "@tanstack/react-query";
import { Loader2, TrendingDown, TrendingUp } from "lucide-react";
import { cn } from "@/lib/utils";

type Field = "costPerPack" | "secondaryCostPerPack" | "packWeight" | "processingRatio" | "shopifyUnitsPerPack" | "category";
interface CostChange {
  changedAt: string;
  kind: string;
  costPerPack: number;
  packWeight: number;
  costPerUnit: number | null;
  changes: Array<{ field: Field; from: number | string | null; to: number | string | null }>;
  unitCostChangePct: number | null;
}

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const money = (n: number) => `£${n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** One change in plain words: "Cost per pack £8.00 → £8.40". */
export function changeText(c: CostChange["changes"][number], unit: string): string {
  const v = (x: number | string | null, fmt: (n: number) => string) => (x == null || x === "" ? "not set" : typeof x === "number" ? fmt(x) : x);
  const plain = (n: number) => n.toLocaleString("en-GB", { maximumFractionDigits: 4 });
  switch (c.field) {
    case "costPerPack": return `Cost per pack ${v(c.from, money)} → ${v(c.to, money)}`;
    case "secondaryCostPerPack": return `Second supplier's price ${v(c.from, money)} → ${v(c.to, money)}`;
    case "packWeight": return `Pack size ${v(c.from, n => `${plain(n)} ${unit}`)} → ${v(c.to, n => `${plain(n)} ${unit}`)}`;
    case "processingRatio": return `Usable after prep ${v(c.from, n => `${plain(n * 100)}%`)} → ${v(c.to, n => `${plain(n * 100)}%`)}`;
    case "shopifyUnitsPerPack": return `Shop units per pack ${v(c.from, plain)} → ${v(c.to, plain)}`;
    case "category": return `Category ${v(c.from, plain)} → ${v(c.to, plain)}`;
  }
}

export function IngredientPriceHistory({ ingredientId, unit }: { ingredientId: number; unit: string }) {
  const q = useQuery({
    queryKey: ["ingredient-cost-history", ingredientId],
    queryFn: async (): Promise<CostChange[] | null> => {
      const r = await fetch(`${BASE}/api/ingredients/${ingredientId}/cost-history`, { credentials: "include" });
      if (r.status === 403) return null; // managers and admins only
      if (!r.ok) throw new Error(`Couldn't load the price history (HTTP ${r.status})`);
      return ((await r.json()) as { history: CostChange[] }).history;
    },
  });
  if (q.isPending) return <p className="text-sm text-muted-foreground inline-flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading the price history…</p>;
  if (q.isError) return <p className="text-sm text-destructive">{q.error.message}</p>;
  if (q.data == null) return <p className="text-sm text-muted-foreground">Price history is for managers.</p>;
  if (q.data.length === 0) return <p className="text-sm text-muted-foreground">No prices recorded yet.</p>;
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        Every change is kept with its date. Finished months on the profit tracker are costed at the price in force then, not today's.
      </p>
      <ol className="max-h-80 overflow-y-auto divide-y divide-border rounded-lg border border-border">
        {q.data.map((h, i) => {
          const pct = h.unitCostChangePct;
          return (
            <li key={`${h.changedAt}-${i}`} className="px-3 py-2 text-sm">
              <div className="flex items-baseline gap-2 flex-wrap">
                <span className="font-semibold tabular-nums">{money(h.costPerPack)}</span>
                <span className="text-muted-foreground">
                  per pack{h.costPerUnit != null ? ` · £${h.costPerUnit.toFixed(4)} / ${unit}` : ""}
                </span>
                {pct != null && pct !== 0 && (
                  <span className={cn("inline-flex items-center gap-0.5 font-semibold tabular-nums", pct > 0 ? "text-red-600" : "text-emerald-600")}>
                    {pct > 0 ? <TrendingUp className="w-4 h-4" /> : <TrendingDown className="w-4 h-4" />}{pct > 0 ? "+" : ""}{pct}%
                  </span>
                )}
                <span className="ml-auto text-xs text-muted-foreground">
                  {h.kind === "baseline" ? `Price when the record began (${when(h.changedAt)})` : h.kind === "created" ? `Added ${when(h.changedAt)}` : when(h.changedAt)}
                </span>
              </div>
              {h.changes.length > 0 && (
                <ul className="mt-0.5 text-xs text-muted-foreground">
                  {h.changes.map(c => <li key={c.field}>{changeText(c, unit)}</li>)}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
