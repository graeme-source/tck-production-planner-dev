/**
 * "Update the linked product" on a recipe (Graeme, 9 Dec 2026: last year's
 * Christmas Dinner product, re-used for this year's recipe — "I don't want
 * to create a new one, I want to update it … as if we were setting up a new
 * product"). Objective A.
 *
 * A window in three parts, so nothing fundamental slips through:
 *   1. WHAT WILL CHANGE — read from Shopify and the recipe, nothing changed
 *      yet: the name, every tag with what happens to it and why (each one
 *      can be ticked or unticked — a clearance tag is called out), price,
 *      listing description, ingredient deck, nutrition table, photo.
 *   2. WHAT IS NOT TOUCHED — status, type, variants, reviews.
 *   3. After "Update in Shopify": WHAT WAS DONE, step by step.
 *
 * API: routes/recipe-shopify-product.ts (update/preview, update). Shapes
 * mirror api-server lib/recipe-shopify-product-update.ts.
 */
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Loader2, RefreshCw, ShieldAlert, X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { base64FromDataUrl, nutritionImageLayout, type NutritionImageRow } from "@/lib/nutrition-image";
import { drawNutritionPng } from "@/lib/nutrition-image-canvas";
import { AdminLink, Banner } from "@/components/test-boxes/shopify-products-card";
import { STATUS_LABEL, call } from "./shopify-product-api";

interface ProductLink { productId: string; title: string; status: string; adminUrl: string }
interface MetafieldLine { label: string; field: string; action: "set" | "keep" | "remove" | "none"; summary: string }
interface TagRow { tag: string; action: "add" | "keep" | "remove"; reason: string; important: boolean }
interface UpdatePreview {
  recipe: { id: number; name: string };
  writesBlocked: boolean;
  blockedMessage: string | null;
  missingScopes: string[];
  missingFileScopes: string[];
  products: ProductLink[];
  product: (ProductLink & { imageUrl: string | null; imageCount: number }) | null;
  title: { now: string; next: string; differs: boolean };
  tags: { next: string[]; leftOut: Array<{ tag: string; reason: string }>; rows: TagRow[] };
  price: { summary: string; changes: boolean };
  listingDescription: string;
  metafields: MetafieldLine[];
  photo: { willAttach: boolean; summary: string };
  nutrition: { complete: boolean; portionWeightG: number | null; rows: NutritionImageRow[] };
  nutritionImage: { willAttach: boolean; summary: string };
  declarationGaps: Array<{ ingredientId: number | null; name: string; missing: string[] }>;
  untouched: string[];
  warnings: string[];
  blocking: string[];
}
interface UpdateResult { outcome: "updated" | "blocked"; message: string; product: ProductLink | null; steps: string[] }

const lower = (s: string) => s.trim().toLowerCase();

export function UpdateProductDialog({ recipeId, onClose }: { recipeId: number; onClose: () => void }) {
  const qc = useQueryClient();
  const [productId, setProductId] = useState<string | null>(null);
  const [setTitle, setSetTitle] = useState(true);
  // Tags whose tick was flipped from what the plan proposes (lower-cased).
  const [flipped, setFlipped] = useState<string[]>([]);
  const [result, setResult] = useState<UpdateResult | null>(null);

  const preview = useQuery({
    queryKey: ["recipe-shopify-product-update-preview", recipeId, productId],
    queryFn: () => call<UpdatePreview>(`/${recipeId}/shopify-product/update/preview`, { method: "POST", body: JSON.stringify({ productId }) }),
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const p = preview.data;

  const nutritionPng = useMemo(() => {
    if (!p || !p.nutritionImage.willAttach) return null;
    const layout = nutritionImageLayout(p.nutrition.rows, p.nutrition.portionWeightG);
    if (!layout) return null;
    try { return drawNutritionPng(layout); } catch { return null; }
  }, [p]);

  // A tag is ON the product after the update when the plan adds/keeps it —
  // unless its tick was flipped.
  const isOn = (r: TagRow) => (r.action !== "remove") !== flipped.includes(lower(r.tag));
  const toggle = (r: TagRow) => setFlipped(f => (f.includes(lower(r.tag)) ? f.filter(x => x !== lower(r.tag)) : [...f, lower(r.tag)]));
  const finalTags = p ? p.tags.rows.filter(isOn).map(r => r.tag) : [];

  const update = useMutation({
    mutationFn: () => call<UpdateResult>(`/${recipeId}/shopify-product/update`, {
      method: "POST",
      body: JSON.stringify({
        productId: p!.product!.productId,
        setTitle: setTitle && p!.title.differs,
        tags: finalTags,
        nutritionPngBase64: nutritionPng ? base64FromDataUrl(nutritionPng) : null,
      }),
    }, true),
    onSuccess: r => {
      setResult(r);
      void qc.invalidateQueries({ queryKey: ["recipe-shopify-product", recipeId] });
    },
  });

  const blockedBy = !p ? null
    : p.blocking.length ? p.blocking[0]
    : p.missingScopes.length && !p.writesBlocked ? "Shopify hasn't given the app permission to change products yet."
    : p.nutritionImage.willAttach && !nutritionPng ? "This page couldn't draw the nutrition table — close and try again."
    : null;
  const live = p?.product?.status === "ACTIVE";

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="p-0 gap-0 flex flex-col w-[calc(100vw-1rem)] sm:max-w-3xl max-h-[92dvh] overflow-hidden bg-card border-border rounded-2xl [&>button:last-child]:hidden">
        <div className="flex items-center gap-3 px-5 py-4 border-b border-border">
          <RefreshCw className="w-6 h-6 text-emerald-600 shrink-0" />
          <DialogTitle className="flex-1 font-display font-bold text-lg">Update the linked Shopify product</DialogTitle>
          <button type="button" onClick={onClose} className="p-2 rounded-lg hover:bg-secondary" aria-label="Close"><X className="w-6 h-6" /></button>
        </div>
        <DialogDescription className="sr-only">What will change on the Shopify product, then update it from the recipe.</DialogDescription>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {preview.isLoading && <p className="flex items-center gap-2 text-base"><Loader2 className="w-5 h-5 animate-spin" /> Reading Shopify and the recipe — nothing is changed…</p>}
          {preview.error && <p className="text-destructive flex items-center gap-2"><AlertTriangle className="w-5 h-5" /> {(preview.error as Error).message}</p>}

          {result && (result.outcome === "blocked"
            ? <Banner tone="amber" icon={<ShieldAlert className="w-5 h-5" />}><b>Stopped by the safety switch.</b> {result.message}</Banner>
            : (
              <div className="space-y-3">
                <p className="text-lg font-bold flex items-center gap-2 flex-wrap">
                  <Check className="w-6 h-6 text-emerald-600" /> Updated in Shopify
                  {result.product && <AdminLink href={result.product.adminUrl}>Open it in Shopify</AdminLink>}
                </p>
                <p className="text-base">{result.message}</p>
                <div>
                  <p className="text-base font-bold mb-1">What was done</p>
                  <ul className="space-y-1">
                    {result.steps.map(s => {
                      const bad = /NOT /.test(s);
                      return (
                        <li key={s} className={cn("text-base flex items-start gap-2", bad && "text-amber-800 dark:text-amber-300")}>
                          {bad ? <AlertTriangle className="w-5 h-5 mt-0.5 shrink-0" /> : <Check className="w-5 h-5 mt-0.5 shrink-0 text-emerald-600" />}<span>{s}</span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
                <p className="text-sm text-muted-foreground">Still by hand in Shopify: removing old pictures, any collection it belongs in, and setting it Active when it launches.</p>
              </div>
            ))}

          {p && !result && (
            <>
              {p.writesBlocked && (
                <Banner tone="amber" icon={<ShieldAlert className="w-5 h-5" />}><b>Shopify writes are switched off on this server.</b> You can see what would change, but nothing will be sent.</Banner>
              )}
              {p.blocking.map(w => <Banner key={w} tone="red" icon={<AlertTriangle className="w-5 h-5" />}>{w}</Banner>)}
              {p.warnings.map(w => <Banner key={w} tone="amber" icon={<AlertTriangle className="w-5 h-5" />}>{w}</Banner>)}

              {p.products.length > 1 && (
                <div className="space-y-1.5">
                  <p className="text-base font-bold">Which product?</p>
                  <div className="flex flex-wrap gap-2">
                    {p.products.map(x => {
                      const on = x.productId === p.product?.productId;
                      return (
                        <button key={x.productId} type="button" onClick={() => { setProductId(x.productId); setFlipped([]); }}
                          className={cn("min-h-12 px-4 rounded-xl border-2 text-base font-semibold", on ? "border-emerald-600 bg-emerald-500/10" : "border-border hover:bg-secondary")}>
                          {x.title} <span className="text-sm font-normal text-muted-foreground">({STATUS_LABEL[x.status] ?? x.status})</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {p.product && (
                <>
                  <div className="flex items-center gap-3 flex-wrap">
                    {p.product.imageUrl && <img src={p.product.imageUrl} alt="" className="w-16 h-16 rounded-lg object-cover border border-border" />}
                    <p className="text-base flex-1 min-w-[200px]">
                      Updating <b>{p.product.title}</b> <span className="text-sm text-muted-foreground">({STATUS_LABEL[p.product.status] ?? p.product.status})</span> from the recipe <b>{p.recipe.name}</b>.
                    </p>
                    <AdminLink href={p.product.adminUrl}>Open it in Shopify</AdminLink>
                  </div>

                  <Section title="Name">
                    {p.title.differs ? (
                      <label className="flex items-start gap-3 cursor-pointer">
                        <input type="checkbox" checked={setTitle} onChange={e => setSetTitle(e.target.checked)} className="w-6 h-6 mt-0.5 accent-emerald-600 shrink-0" />
                        <span className="text-base">
                          Rename <b>{p.title.now}</b> to <b>{p.title.next}</b>
                          <span className="block text-sm text-muted-foreground">{setTitle ? "The name changes to the recipe's." : "The name in Shopify stays as it is."}</span>
                        </span>
                      </label>
                    ) : <p className="text-base text-muted-foreground">Already <b className="text-foreground">{p.title.now}</b> — not changed.</p>}
                  </Section>

                  <Section title="Tags" note="Tick = on the product after the update. Untick anything you don't want; tick an old one to keep it.">
                    <div className="space-y-1.5">
                      {p.tags.rows.map(r => {
                        const on = isOn(r);
                        const changed = flipped.includes(lower(r.tag));
                        const what = on ? (r.action === "add" ? "Added" : r.action === "remove" ? "Kept (you ticked it)" : "Stays")
                          : r.action === "remove" ? "Removed" : "Not put on (you unticked it)";
                        return (
                          <label key={r.tag} className={cn("flex items-start gap-3 rounded-xl border-2 p-3 cursor-pointer",
                            r.important ? "border-amber-500/60 bg-amber-500/10" : on ? "border-emerald-500/40 bg-emerald-500/5" : "border-border")}>
                            <input type="checkbox" checked={on} onChange={() => toggle(r)} className="w-6 h-6 mt-0.5 accent-emerald-600 shrink-0" />
                            <span className="flex-1 min-w-0">
                              <span className="block text-base">
                                <b className={cn(!on && "line-through decoration-2")}>{r.tag}</b>{" "}
                                <span className={cn("text-sm font-semibold", on ? "text-emerald-700 dark:text-emerald-300" : "text-red-700 dark:text-red-300")}>— {what}</span>
                              </span>
                              <span className="block text-sm text-muted-foreground">{changed ? "Your choice — the planner suggested the opposite. " : ""}{r.reason}</span>
                            </span>
                            {r.important && <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />}
                          </label>
                        );
                      })}
                    </div>
                    {p.tags.leftOut.length > 0 && (
                      <p className="text-sm text-muted-foreground mt-2">
                        On the recipe but never sent to Shopify from here: {p.tags.leftOut.map(t => `${t.tag} (${t.reason})`).join("; ")}.
                      </p>
                    )}
                  </Section>

                  <Section title="Price"><p className={cn("text-base", !p.price.changes && "text-muted-foreground")}>{p.price.summary}</p></Section>

                  <Section title="Listing description" note="Replaces the description on the product page.">
                    <p className="text-base whitespace-pre-wrap rounded-xl bg-secondary/50 p-3">{p.listingDescription || "None yet."}</p>
                  </Section>

                  <Section title="Details on the product page">
                    <dl className="grid grid-cols-1 sm:grid-cols-[12rem_minmax(0,1fr)] gap-x-4 gap-y-2">
                      {p.metafields.map(m => (
                        <div key={m.field} className="contents">
                          <dt className="text-base font-semibold">{m.label}</dt>
                          <dd className={cn("text-base", m.action === "set" ? "" : m.action === "remove" ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>
                            <span className="font-semibold">{m.action === "set" ? "Written: " : m.action === "remove" ? "Removed: " : ""}</span>{m.summary}
                          </dd>
                        </div>
                      ))}
                    </dl>
                    {nutritionPng && <img src={nutritionPng} alt="Nutrition table" className="mt-3 w-full max-w-[320px] rounded-lg border border-border bg-white" />}
                    {p.declarationGaps.length > 0 && (
                      <p className="text-sm text-amber-800 dark:text-amber-300 mt-2">
                        Missing on the recipe: {p.declarationGaps.map(g => `${g.name} (${g.missing.join(", ")})`).join("; ")}.
                      </p>
                    )}
                  </Section>

                  <Section title="Photo"><p className={cn("text-base", !p.photo.willAttach && "text-muted-foreground")}>{p.photo.summary}</p></Section>

                  <Section title="Not touched">
                    <ul className="text-base text-muted-foreground list-disc pl-5 space-y-0.5">{p.untouched.map(u => <li key={u}>{u}</li>)}</ul>
                  </Section>
                </>
              )}
            </>
          )}
          {update.error && <p className="text-base text-destructive flex items-center gap-2"><AlertTriangle className="w-5 h-5" /> {(update.error as Error).message}</p>}
        </div>

        <div className="border-t border-border px-5 py-3.5 flex items-center gap-3 flex-wrap">
          {result ? (
            <>
              <span className="flex-1" />
              <button type="button" onClick={onClose} className="min-h-12 px-5 rounded-xl bg-primary text-primary-foreground text-base font-semibold">Done</button>
            </>
          ) : (
            <>
              <p className="flex-1 text-sm text-muted-foreground min-w-[200px]">
                {blockedBy ?? (live ? "This product is LIVE — the changes show on the website straight away." : "Nothing is published — its status stays as it is.")}
              </p>
              <button type="button" onClick={onClose} className="min-h-12 px-4 rounded-xl border-2 border-border text-base font-semibold hover:bg-secondary">Cancel</button>
              <button
                type="button"
                onClick={() => update.mutate()}
                disabled={!p?.product || !!blockedBy || update.isPending}
                title={blockedBy ?? undefined}
                className="min-h-12 px-5 rounded-xl bg-emerald-600 text-white text-base font-semibold hover:bg-emerald-700 disabled:opacity-50 inline-flex items-center gap-2"
              >
                {update.isPending && <Loader2 className="w-5 h-5 animate-spin" />}
                {update.isPending ? "Updating…" : live ? "Confirm — update the LIVE product" : "Confirm — update in Shopify"}
              </button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h5 className="text-base font-bold">{title}</h5>
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      {children}
    </section>
  );
}
