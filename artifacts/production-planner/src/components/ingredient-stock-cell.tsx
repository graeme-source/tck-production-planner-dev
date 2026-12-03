/**
 * "In stock" on the Ingredients and Supplies tables (Graeme, 3 Dec 2026):
 * the stock level, and tap it to type a new count. Objective C.
 *
 * The figure is the last count worked forward (deliveries in, usage out).
 * Typing a number records a count exactly like the Orders page stock box.
 * It saves when you press Enter or leave the box, with the save state shown.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAutosave } from "@/hooks/use-autosave";
import { SaveChip } from "@/components/save-chip";
import { ingredientStockQueryKey, saveIngredientCount, type IngredientStockLevel } from "@/hooks/use-ingredient-stock";
import { countedLabel, formatStock, parseCount } from "@/lib/ingredient-stock-cell";

export function IngredientStockCell({ ingredientId, name, unit, level, loading, canEdit }: {
  ingredientId: number;
  name: string;
  unit: string;
  level: IngredientStockLevel | undefined;
  loading: boolean;
  canEdit: boolean;
}) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const auto = useAutosave(async (quantity: number) => {
    const saved = await saveIngredientCount(ingredientId, quantity);
    qc.setQueryData<Map<number, IngredientStockLevel>>(ingredientStockQueryKey, prev => {
      const next = new Map(prev ?? []);
      next.set(ingredientId, saved);
      return next;
    });
    setEditing(false);
  });

  const stock = level?.stock ?? null;
  const counted = countedLabel(level?.countedAt ?? null);
  const invalid = editing && text.trim() !== "" && parseCount(text) == null;

  const commit = () => {
    const n = parseCount(text);
    if (text.trim() === "") { setEditing(false); return; }
    if (n == null) return;
    auto.schedule(n);
    void auto.flush();
  };

  if (editing) {
    return (
      <div className="flex flex-col items-end gap-1">
        <div className="flex items-center gap-1.5">
          <input
            autoFocus
            inputMode="decimal"
            value={text}
            onChange={e => setText(e.target.value)}
            onFocus={e => e.currentTarget.select()}
            onBlur={commit}
            onKeyDown={e => {
              if (e.key === "Enter") { e.preventDefault(); commit(); }
              if (e.key === "Escape") { auto.discard(); setEditing(false); }
            }}
            aria-label={`Stock of ${name} in ${unit}`}
            aria-invalid={invalid}
            className={`w-24 h-9 rounded-lg border bg-background px-2 text-right text-sm tabular-nums ${invalid ? "border-destructive" : "border-border"}`}
          />
          <span className="text-xs text-muted-foreground">{unit}</span>
        </div>
        {invalid ? <span className="text-xs text-destructive">Type a number</span> : <SaveChip state={auto.state} error={auto.error} onRetry={() => void auto.flush()} />}
      </div>
    );
  }

  const figure = loading && !level
    ? <span className="text-muted-foreground opacity-40">…</span>
    : stock == null
    ? <span className="text-muted-foreground opacity-60">Not counted</span>
    : <span className="font-medium">{formatStock(stock)} <span className="text-xs font-normal text-muted-foreground">{unit}</span></span>;

  const body = (
    <>
      <span className="block tabular-nums whitespace-nowrap">{figure}</span>
      {counted && <span className="block text-[11px] text-muted-foreground whitespace-nowrap">{counted}</span>}
      {auto.state === "saved" && <span className="block"><SaveChip state={auto.state} /></span>}
    </>
  );

  if (!canEdit) return <div className="text-right">{body}</div>;
  return (
    <button
      type="button"
      onClick={() => { setText(stock == null ? "" : String(stock)); setEditing(true); }}
      title="Type a new count"
      className="block w-full text-right rounded-lg px-2 py-1 -mx-2 hover:bg-secondary/50 focus:outline-none focus:ring-2 focus:ring-primary/40"
    >
      {body}
    </button>
  );
}
