/**
 * Shopify's "cost per item", from the recipe (Graeme, 1 Dec 2026). Lists
 * every Shopify listing linked to the recipe — 2-pack, wonky, F2F, 8-pack
 * bag, and the Calzone Club Special while it's the special — with Shopify's
 * cost beside the planner's. "Update Shopify" asks once, then writes them
 * (live app only). API: routes/recipe-shopify-product.ts /:id/shopify-cost.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Loader2, PoundSterling, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

interface Target { variantId: string; label: string; cost: string | null; shopifyNow: number | null }
interface Plan { recipeName: string; targets: Target[] }
interface Result { variantId: string; label: string; cost: string | null; status: "written" | "same" | "skipped" | "blocked" | "failed"; message?: string }

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${BASE}/api/recipes${path}`, { credentials: "include", ...init });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${r.status}`);
  return body as T;
}

const money = (n: number | string | null) => (n == null ? "none" : `£${Number(n).toFixed(2)}`);

export function ShopifyCostCard({ recipeId, canEdit }: { recipeId: number; canEdit: boolean }) {
  const qc = useQueryClient();
  const key = ["recipe-shopify-cost", recipeId];
  const plan = useQuery({ queryKey: key, queryFn: () => call<Plan>(`/${recipeId}/shopify-cost`), staleTime: 30_000 });
  const [confirming, setConfirming] = useState(false);
  const push = useMutation({
    mutationFn: () => call<{ results: Result[] }>(`/${recipeId}/shopify-cost`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    }),
    onSuccess: () => { setConfirming(false); void qc.invalidateQueries({ queryKey: key }); },
  });
  const targets = plan.data?.targets ?? [];
  const differs = targets.filter(t => t.cost != null && (t.shopifyNow == null || t.shopifyNow.toFixed(2) !== t.cost));

  return (
    <section className="rounded-2xl border-2 border-border bg-card p-4 space-y-3 mt-4">
      <div className="flex items-center gap-2">
        <PoundSterling className="w-5 h-5 text-emerald-600" />
        <h4 className="text-base font-bold flex-1">Shopify cost per item</h4>
        {plan.isFetching && <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />}
      </div>
      {plan.error && <p className="text-sm text-destructive flex items-center gap-2"><AlertTriangle className="w-4 h-4" /> {(plan.error as Error).message}</p>}
      {plan.data && targets.length === 0 && <p className="text-sm text-muted-foreground">No Shopify listings are linked to this recipe yet.</p>}
      {targets.length > 0 && (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {targets.map(t => {
            const same = t.cost != null && t.shopifyNow != null && t.shopifyNow.toFixed(2) === t.cost;
            return (
              <li key={t.variantId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-base">
                <span className="font-semibold flex-1 min-w-[10rem]">{t.label}</span>
                <span className={cn("tabular-nums", !same && "line-through text-muted-foreground")}>Shopify {money(t.shopifyNow)}</span>
                {!same && <span className="tabular-nums font-bold">→ {money(t.cost)}</span>}
                {same && <Check className="w-4 h-4 text-emerald-600" aria-label="matches" />}
              </li>
            );
          })}
        </ul>
      )}
      {push.data && (
        <ul className="text-sm space-y-0.5">
          {push.data.results.map(r => (
            <li key={r.variantId} className={cn(r.status === "failed" || r.status === "blocked" ? "text-destructive" : "text-muted-foreground")}>
              {r.label}: {r.status === "written" ? `set to ${money(r.cost)}` : r.status === "same" ? "already right" : r.message ?? r.status}
            </li>
          ))}
        </ul>
      )}
      {push.error && <p className="text-sm text-destructive">{(push.error as Error).message}</p>}
      {canEdit && differs.length > 0 && (confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-base font-semibold">Change {differs.length} cost{differs.length === 1 ? "" : "s"} in Shopify?</span>
          <button type="button" onClick={() => push.mutate()} disabled={push.isPending}
            className="min-h-12 px-5 rounded-xl bg-primary text-primary-foreground text-base font-bold inline-flex items-center gap-2 disabled:opacity-50">
            {push.isPending ? <Loader2 className="w-5 h-5 animate-spin" /> : <Check className="w-5 h-5" />} Yes, update Shopify
          </button>
          <button type="button" onClick={() => setConfirming(false)} disabled={push.isPending}
            className="min-h-12 px-5 rounded-xl border-2 border-border text-base font-semibold">Cancel</button>
        </div>
      ) : (
        <button type="button" onClick={() => setConfirming(true)}
          className="min-h-12 px-5 rounded-xl border-2 border-primary text-primary text-base font-bold inline-flex items-center gap-2 hover:bg-primary/5">
          <RefreshCw className="w-5 h-5" /> Update Shopify to the planner's cost
        </button>
      ))}
      <p className="text-xs text-muted-foreground">The planner's cost is the pack's ingredients plus its packaging, the same as Order Analysis uses.</p>
    </section>
  );
}
