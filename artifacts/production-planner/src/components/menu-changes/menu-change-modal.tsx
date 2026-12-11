/**
 * Add or edit a menu change — a product drop, a launch, or a recipe leaving
 * the menu (Graeme, 8 Dec 2026). It appears on the marketing calendar and
 * drives the ordering advice on the Orders page. A new one is added with the
 * button; an existing one saves each field as it changes. Objective C.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Check, Loader2, Trash2, X } from "lucide-react";
import { useListRecipes } from "@workspace/api-client-react";
import { cn } from "@/lib/utils";
import { useEscapeToClose } from "@/components/marketing-calendar/use-escape";
import { CampaignsButton } from "@/components/marketing-calendar/campaigns/campaigns-button";
import { KIND_HELP, KIND_LABEL, type MenuChangeKind } from "@/lib/menu-change-text";
import { useCreateMenuChange, useDeleteMenuChange, usePatchMenuChange, type MenuChange, type MenuChangeInput } from "./api";

const KINDS: MenuChangeKind[] = ["drop", "launch", "retire"];
const inputCls = "w-full px-3 py-2.5 rounded-xl border-2 border-border bg-background text-base";

function blank(day: string): MenuChangeInput {
  return { kind: "drop", recipeId: 0, productionFrom: day, deliveryFrom: day, salesFrom: null, endDate: null, productionDays: 4, batchesPerProduction: 10 };
}

export function MenuChangeModal({ change, defaultDay, onClose }: {
  /** Null = adding a new one. */
  change: MenuChange | null;
  defaultDay: string;
  onClose: () => void;
}) {
  useEscapeToClose(onClose);
  const { data: recipes } = useListRecipes();
  const [draft, setDraft] = useState<MenuChangeInput>(() => change ? { ...change } : blank(defaultDay));
  const create = useCreateMenuChange();
  const patch = usePatchMenuChange(change?.id ?? 0);
  const remove = useDeleteMenuChange();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saved, setSaved] = useState(false);
  const editing = change != null;

  const problem =
    !draft.recipeId ? "Choose a recipe"
      : draft.deliveryFrom < draft.productionFrom ? (draft.kind === "retire" ? "The last delivery can't be before the last production day" : "Delivery can't start before production")
        : draft.endDate && draft.endDate < draft.deliveryFrom ? "The last delivery day can't be before the first"
          : null;

  // Editing: save a moment after the last change, and say so.
  const first = useRef(true);
  const { mutate: savePatch } = patch;
  useEffect(() => {
    if (!editing) return;
    if (first.current) { first.current = false; return; }
    if (problem) return;
    setSaved(false);
    const t = setTimeout(() => savePatch(draft, { onSuccess: () => setSaved(true) }), 600);
    return () => clearTimeout(t);
  }, [draft, editing, problem, savePatch]);

  const set = <K extends keyof MenuChangeInput>(k: K, v: MenuChangeInput[K]) => setDraft(d => ({ ...d, [k]: v }));
  const leaving = draft.kind === "retire";
  const options = (recipes ?? [])
    .filter(r => !(r as { archivedAt?: string | null }).archivedAt || r.id === draft.recipeId)
    .sort((a, b) => a.name.localeCompare(b.name));
  const error = (create.error ?? patch.error ?? remove.error) as Error | null;

  return createPortal(
    <div className="fixed inset-0 z-[130] bg-black/60 flex items-center justify-center p-2 sm:p-6" onClick={onClose}>
      <div className="bg-card border-2 border-border rounded-2xl shadow-2xl w-full max-w-xl max-h-[92dvh] flex flex-col overflow-hidden"
        onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={editing ? "Menu change" : "New menu change"}>
        <div className="flex items-center gap-3 px-4 sm:px-5 py-3 border-b border-border">
          <h2 className="flex-1 font-display font-bold text-lg leading-tight">{editing ? `${KIND_LABEL[draft.kind]}: ${change.recipeName}` : "Product drop or launch"}</h2>
          {editing && (
            <span className="text-sm text-muted-foreground flex items-center gap-1.5" aria-live="polite">
              {patch.isPending ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</> : saved ? <><Check className="w-4 h-4 text-emerald-600" /> Saved</> : null}
            </span>
          )}
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-secondary" aria-label="Close"><X className="w-6 h-6" /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="What kind of change">
            {KINDS.map(k => (
              <button key={k} type="button" role="radio" aria-checked={draft.kind === k} onClick={() => set("kind", k)}
                className={cn("px-2 py-2.5 rounded-xl border-2 text-sm font-semibold", draft.kind === k ? "border-primary bg-primary/10" : "border-border hover:bg-secondary/50")}>
                {KIND_LABEL[k]}
              </button>
            ))}
          </div>
          <p className="text-sm text-muted-foreground -mt-2">{KIND_HELP[draft.kind]}</p>

          <label className="block space-y-1">
            <span className="text-sm font-semibold">Recipe</span>
            <select value={draft.recipeId || ""} onChange={e => set("recipeId", Number(e.target.value))} className={inputCls}>
              <option value="">Choose a recipe…</option>
              {options.map(r => <option key={r.id} value={r.id}>{r.name}{(r as { isDraft?: boolean }).isDraft ? " (draft)" : ""}</option>)}
            </select>
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-sm font-semibold">{leaving ? "Last production day" : "Production from"}</span>
              <input type="date" value={draft.productionFrom} onChange={e => e.target.value && set("productionFrom", e.target.value)} className={inputCls} />
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-semibold">{leaving ? "Last delivery day" : "Delivery from"}</span>
              <input type="date" value={draft.deliveryFrom} onChange={e => e.target.value && set("deliveryFrom", e.target.value)} className={inputCls} />
            </label>
            {!leaving && (
              <label className="block space-y-1">
                <span className="text-sm font-semibold">On sale from <span className="font-normal text-muted-foreground">(optional)</span></span>
                <input type="date" value={draft.salesFrom ?? ""} onChange={e => set("salesFrom", e.target.value || null)} className={inputCls} />
              </label>
            )}
            {draft.kind === "drop" && (
              <label className="block space-y-1">
                <span className="text-sm font-semibold">Last delivery day <span className="font-normal text-muted-foreground">(optional)</span></span>
                <input type="date" value={draft.endDate ?? ""} onChange={e => set("endDate", e.target.value || null)} className={inputCls} />
              </label>
            )}
            <label className="block space-y-1">
              <span className="text-sm font-semibold">Estimated batches per production day</span>
              <input type="number" inputMode="decimal" min={0} step={1} value={draft.batchesPerProduction}
                onChange={e => set("batchesPerProduction", Math.max(0, Number(e.target.value) || 0))} className={inputCls} />
            </label>
            {draft.kind === "drop" && (
              <label className="block space-y-1">
                <span className="text-sm font-semibold">Production days in the drop</span>
                <input type="number" inputMode="numeric" min={1} step={1} value={draft.productionDays ?? ""}
                  onChange={e => set("productionDays", e.target.value ? Math.max(1, Math.round(Number(e.target.value))) : null)} className={inputCls} />
              </label>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            The batches are an estimate. They set how much of each ingredient the Orders page suggests — every suggestion can be changed before it is locked in.
          </p>

          {(problem && (editing || create.isError || draft.recipeId !== 0)) && (
            <p className="text-sm text-amber-700 dark:text-amber-400 flex items-center gap-2"><AlertTriangle className="w-4 h-4 flex-shrink-0" /> {problem}</p>
          )}
          {error && <p className="text-sm text-destructive flex items-center gap-2"><AlertTriangle className="w-4 h-4 flex-shrink-0" /> {error.message}</p>}
          {/* Its emails: opens the campaign builder for this drop's phase (shown to Sales & Marketing only). */}
          {editing && <CampaignsButton menuChangeId={change.id} />}
        </div>

        <div className="flex items-center gap-2 px-4 sm:px-5 py-3 border-t border-border">
          {editing && (
            confirmDelete ? (
              <button onClick={() => remove.mutate(change.id, { onSuccess: onClose })} disabled={remove.isPending}
                className="px-3 py-2.5 rounded-xl bg-destructive text-destructive-foreground text-sm font-semibold flex items-center gap-1.5 disabled:opacity-50">
                <Trash2 className="w-4 h-4" /> Tap again to remove
              </button>
            ) : (
              <button onClick={() => setConfirmDelete(true)} className="px-3 py-2.5 rounded-xl border-2 border-border text-sm font-semibold flex items-center gap-1.5 hover:bg-secondary/50">
                <Trash2 className="w-4 h-4" /> Remove
              </button>
            )
          )}
          <span className="flex-1" />
          {editing ? (
            <button onClick={onClose} className="px-4 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold">Done</button>
          ) : (
            <button onClick={() => create.mutate(draft, { onSuccess: onClose })} disabled={problem != null || create.isPending}
              className="px-4 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold flex items-center gap-1.5 disabled:opacity-50">
              {create.isPending && <Loader2 className="w-4 h-4 animate-spin" />} Add to the calendar
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
