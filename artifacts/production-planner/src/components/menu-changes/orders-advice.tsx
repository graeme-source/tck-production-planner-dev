/**
 * On the Orders page: what to think about ordering because a recipe is about
 * to come onto or leave the menu (Graeme, 8 Dec 2026). Shows NOTHING unless a
 * menu change on the marketing calendar is inside its notice window.
 *
 * Every line is a suggestion. A kanban line has an amount that can be edited
 * and then locked in — that changes the ingredient's kanban level and, if
 * ticked, puts its card on today's order. Locking in can be undone.
 *
 * Any line can be DISMISSED ("not a problem" / "already ordered"): it drops
 * out of the list for this change and stays out until the change itself is
 * edited (extended, more batches…). "Show N dismissed" brings them back to
 * look at or undo.
 */
import { useState } from "react";
import { Link } from "wouter";
import { ChefHat, Check, Eye, EyeOff, Loader2, Lock, RotateCcw, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { WhatsThis } from "@/components/whats-this";
import { KIND_LABEL, dayText, packsText, whenText, whyText } from "@/lib/menu-change-text";
import { useLockAdvice, useMenuChangeAdvice, type AdviceLine, type ChangeAdvice } from "./api";

function kanbanAmount(qty: number, k: { unit: string }, line: AdviceLine): string {
  const n = Math.round(qty * 100) / 100;
  // Anything but "weight" is counted (packs, bottles, pallets) — 7 bottles
  // of oil are not 7 kg.
  return k.unit !== "weight" ? packsText(n, line.packName) : `${n} ${line.unit}`;
}

function Line({ changeId, line, canLock }: { changeId: number; line: AdviceLine; canLock: boolean }) {
  const { lock, undo } = useLockAdvice();
  const [amount, setAmount] = useState<string>(line.kanban ? String(line.kanban.suggested) : "");
  const [orderNow, setOrderNow] = useState(line.timing === "order-now");
  const busy = lock.isPending || undo.isPending;
  const err = (lock.error ?? undo.error) as Error | null;
  const k = line.kanban;
  const n = Number(amount);
  const amountOk = amount.trim() !== "" && Number.isFinite(n) && n >= 0;
  const packUnit = k && k.unit !== "weight";

  return (
    // A table row on a wide screen (name · why · what to do · action), a
    // stacked block on a phone.
    <li className="py-3 space-y-1.5 lg:space-y-0 lg:grid lg:grid-cols-[minmax(11rem,1fr)_minmax(0,1.6fr)_minmax(0,1.6fr)_minmax(0,1.8fr)] lg:gap-x-5 lg:items-start">
      <div className="flex flex-wrap items-baseline gap-x-2 lg:flex-col lg:gap-y-0.5">
        <Link href={`/inventory?edit=${line.ingredientId}`} className="font-semibold text-primary underline-offset-2 hover:underline">{line.name}</Link>
        {line.supplierName && <span className="text-sm text-muted-foreground">{line.supplierName}</span>}
        {!k && !line.hasStockCheck && <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">No kanban or stock check</span>}
      </div>
      <p className="text-sm">{whyText(line)}</p>
      <p className="text-sm font-medium">{whenText(line)}</p>

      <div className="space-y-1">
      {line.lockedIn ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-semibold">
            <Check className="w-4 h-4" />
            {line.lockedIn.action === "kanban" && k && line.lockedIn.newKanbanQuantity != null
              ? `Locked in: kanban ${kanbanAmount(line.lockedIn.previousKanbanQuantity ?? 0, k, line)} → ${kanbanAmount(line.lockedIn.newKanbanQuantity, k, line)}`
              : "Dismissed"}
            {line.lockedIn.queuedOrder ? " · put on the order" : ""}
          </span>
          {line.lockedIn.by && <span className="text-muted-foreground">by {line.lockedIn.by}</span>}
          {canLock && (
            <button onClick={() => undo.mutate({ changeId, ingredientId: line.ingredientId })} disabled={busy}
              className="px-2.5 py-1.5 rounded-lg border border-border text-sm font-medium flex items-center gap-1 hover:bg-secondary/50 disabled:opacity-50">
              <RotateCcw className="w-3.5 h-3.5" /> Undo
            </button>
          )}
        </div>
      ) : canLock && (
        <div className="flex flex-wrap items-center gap-2">
          {k ? (
            <>
              <label className="flex items-center gap-2 text-sm">
                <span>Kanban level (now {kanbanAmount(k.current, k, line)}):</span>
                <input type="number" inputMode="decimal" min={0} step={packUnit ? 1 : "any"} value={amount} onChange={e => setAmount(e.target.value)}
                  className="w-24 px-2.5 py-2 rounded-lg border-2 border-border bg-background text-base tabular-nums" aria-label={`New kanban level for ${line.name}`} />
                <span className="text-muted-foreground">{packUnit ? (n === 1 ? line.packName : packsText(2, line.packName).slice(2)) : line.unit}</span>
              </label>
              <label className="flex items-center gap-1.5 text-sm cursor-pointer">
                <input type="checkbox" checked={orderNow} onChange={e => setOrderNow(e.target.checked)} className="w-4 h-4 accent-primary" />
                Put on today's order
              </label>
              <button onClick={() => lock.mutate({ changeId, ingredientId: line.ingredientId, kanbanQuantity: n, orderNow })} disabled={busy || !amountOk}
                className="px-3 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-semibold flex items-center gap-1.5 disabled:opacity-50">
                {lock.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />} Lock in
              </button>
            </>
          ) : null}
          {/* Not a problem, or already ordered: off the list for this change. */}
          <button onClick={() => lock.mutate({ changeId, ingredientId: line.ingredientId })} disabled={busy}
            title="Not a problem, or already ordered — take it off the list for this change"
            className="min-h-10 px-3 py-2 rounded-xl border-2 border-border text-sm font-semibold flex items-center gap-1.5 hover:bg-secondary/50 disabled:opacity-50">
            {lock.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <X className="w-4 h-4" />} Dismiss
          </button>
        </div>
      )}
      {err && <p className="text-sm text-destructive">{err.message}</p>}
      </div>
    </li>
  );
}

function Card({ advice, canLock }: { advice: ChangeAdvice; canLock: boolean }) {
  const c = advice.change;
  const open = advice.lines.filter(l => !l.lockedIn).length;
  // Dismissed lines drop out of sight; kanban levels locked in stay listed.
  const isDismissed = (l: ChangeAdvice["lines"][number]) => l.lockedIn != null && l.lockedIn.action !== "kanban";
  const dismissed = advice.lines.filter(isDismissed).length;
  const [showDismissed, setShowDismissed] = useState(false);
  const shown = advice.lines.filter(l => showDismissed || !isDismissed(l));
  return (
    <section className={cn("rounded-2xl border-2 bg-card p-4", open > 0 ? "border-amber-500" : "border-border")}>
      <div className="flex items-start gap-2">
        <ChefHat className="w-5 h-5 text-primary flex-shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <h3 className="text-base font-semibold">
            {KIND_LABEL[c.kind]}: <Link href={`/recipes?edit=${c.recipeId}`} className="text-primary underline-offset-2 hover:underline">{c.recipeName}</Link>
          </h3>
          <p className="text-sm text-muted-foreground">
            {c.kind === "retire"
              ? `Last production ${dayText(c.productionFrom)} · last delivery ${dayText(c.deliveryFrom)}`
              : `Production from ${dayText(c.productionFrom)} · delivery from ${dayText(c.deliveryFrom)}`}
            {` · estimated ${c.batchesPerProduction} batches a production day`}
            {c.kind === "drop" && c.productionDays ? ` for ${c.productionDays} days` : ""}
          </p>
        </div>
        <WhatsThis explainer="menu-change-advice" className="flex-shrink-0" />
      </div>
      {advice.lines.length === 0 ? (
        <p className="text-sm text-muted-foreground mt-2">Nothing unusual to order for this one — every ingredient is already in normal use.</p>
      ) : (
        <>
        <div className="hidden lg:grid lg:grid-cols-[minmax(11rem,1fr)_minmax(0,1.6fr)_minmax(0,1.6fr)_minmax(0,1.8fr)] lg:gap-x-5 mt-3 pb-2 border-b border-border text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <span>Ingredient</span><span>What changes</span><span>What to do</span><span>Kanban / done</span>
        </div>
        <ul className="mt-1 lg:mt-0 divide-y divide-border">
          {shown.map(l => <Line key={l.ingredientId} changeId={c.id} line={l} canLock={canLock} />)}
        </ul>
        {shown.length === 0 && <p className="text-sm text-muted-foreground py-3">Everything here has been dismissed.</p>}
        {dismissed > 0 && (
          <button type="button" onClick={() => setShowDismissed(v => !v)}
            className="mt-2 min-h-10 px-3 py-2 rounded-xl border border-dashed border-border text-sm font-medium text-muted-foreground flex items-center gap-1.5 hover:bg-secondary/40">
            {showDismissed ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            {showDismissed ? `Hide the ${dismissed} dismissed` : `Show ${dismissed} dismissed`}
          </button>
        )}
        </>
      )}
      <p className="text-xs text-muted-foreground mt-2">Suggestions only, worked out from the estimated batches. Nothing changes until it is locked in.</p>
    </section>
  );
}

export function MenuChangeOrdersAdvice({ canLock }: { canLock: boolean }) {
  const { data } = useMenuChangeAdvice();
  const changes = data?.changes ?? [];
  if (changes.length === 0) return null;
  return (
    // Full width of the page, one change under another (Graeme, 9 Dec 2026).
    <div className="grid gap-3 grid-cols-1">
      {changes.map(a => <Card key={a.change.id} advice={a} canLock={canLock} />)}
    </div>
  );
}
