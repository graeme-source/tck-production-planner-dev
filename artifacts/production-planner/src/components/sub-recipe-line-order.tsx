/**
 * Unlock-and-reorder for a sub-recipe's lines (Graeme, 11 Dec 2026;
 * Objective B): put the lines in the order they go into the recipe. Used on
 * the make checklist at the stations and in the sub-recipe editor; the order
 * is saved straight away, on its own, and is the order from then on.
 *
 * Managers and admins only (the server refuses anyone else).
 * Server: GET/PUT /api/sub-recipes/:id/line-order. Rules: lib/line-order.ts.
 */
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, GripVertical, Lock, LockOpen } from "lucide-react";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/auth-context";
import { SaveChip } from "@/components/save-chip";
import { applyLineOrder, moveLine } from "@/lib/line-order";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const url = (id: number) => `${BASE}/api/sub-recipes/${id}/line-order`;

export interface OrderableLine {
  /** `ing-<row id>` or `comp-<row id>` — the make checklist's own keys. */
  key: string;
  label: string;
  /** Right-hand text, e.g. the amount. */
  detail?: string;
}

/**
 * The saved order for a sub-recipe's lines, and a way to change it.
 * `lineKeys` are the lines on screen: they are part of the cache key, so a
 * recipe edit (which gives every line a new id) fetches the order afresh.
 */
export function useSubRecipeLineOrder(subRecipeId: number | null | undefined, lineKeys: readonly string[]) {
  const qc = useQueryClient();
  const { state } = useAuth();
  const role = state.status === "authenticated" ? state.user.role : null;
  const fingerprint = useMemo(() => [...lineKeys].sort().join(","), [lineKeys]);
  const queryKey = useMemo(() => ["sub-recipe-line-order", subRecipeId ?? null, fingerprint], [subRecipeId, fingerprint]);

  const q = useQuery({
    queryKey,
    enabled: subRecipeId != null && lineKeys.length > 0,
    queryFn: async () => {
      const res = await fetch(url(subRecipeId!), { credentials: "include" });
      if (!res.ok) throw new Error(`Couldn't load the order (${res.status})`);
      return ((await res.json()) as { order: string[] }).order;
    },
  });

  const save = useMutation({
    mutationFn: async (order: string[]) => {
      const res = await fetch(url(subRecipeId!), {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Couldn't save the order (${res.status})`);
      }
    },
    // Show the move at once; put it back if the save is refused.
    onMutate: async (order: string[]) => {
      await qc.cancelQueries({ queryKey });
      const before = qc.getQueryData<string[]>(queryKey);
      qc.setQueryData(queryKey, order);
      return { before };
    },
    onError: (_e, _order, ctx) => { qc.setQueryData(queryKey, ctx?.before); },
  });

  return {
    order: q.data ?? null,
    canReorder: (role === "admin" || role === "manager") && subRecipeId != null && q.isSuccess,
    save,
  };
}

/** The small lock button: "Reorder" when locked, "Done" when unlocked. */
export function LineOrderLockButton({ unlocked, onToggle, className }: { unlocked: boolean; onToggle: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={unlocked}
      className={cn(
        "inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg border text-sm font-semibold transition-colors",
        unlocked
          ? "border-primary bg-primary text-primary-foreground hover:bg-primary/90"
          : "border-border text-muted-foreground hover:bg-secondary/60",
        className,
      )}
    >
      {unlocked ? <><LockOpen className="w-4 h-4" /> Done reordering</> : <><Lock className="w-4 h-4" /> Reorder</>}
    </button>
  );
}

/** One row of the unlocked list: drag it by the grip, or use the arrows. */
function SortableRow({ line, index, last, onMove }: { line: OrderableLine; index: number; last: boolean; onMove: (delta: -1 | 1) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: line.key });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("flex items-center gap-2 pl-1 pr-3 py-2 rounded-xl border-2 border-border bg-background", isDragging && "relative z-10 shadow-xl border-primary")}
    >
      {/* The grip is the handle. touch-none on it alone: a finger on the grip
          drags the row; a finger anywhere else still scrolls the page. */}
      <button type="button" {...attributes} {...listeners} aria-label={`Drag ${line.label} to move it`}
        className="w-11 h-11 flex items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary/60 cursor-grab active:cursor-grabbing touch-none flex-shrink-0">
        <GripVertical className="w-6 h-6" />
      </button>
      <span className="w-6 text-center text-sm font-bold tabular-nums text-muted-foreground flex-shrink-0">{index + 1}</span>
      <span className="flex-1 min-w-0 font-medium text-base">
        {line.label}
        {line.detail && <span className="ml-2 text-sm font-normal text-muted-foreground tabular-nums">{line.detail}</span>}
      </span>
      <button type="button" onClick={() => onMove(-1)} disabled={index === 0} aria-label={`Move ${line.label} up`}
        className="w-11 h-11 flex items-center justify-center rounded-lg border border-border hover:bg-secondary/60 disabled:opacity-30">
        <ArrowUp className="w-5 h-5" />
      </button>
      <button type="button" onClick={() => onMove(1)} disabled={last} aria-label={`Move ${line.label} down`}
        className="w-11 h-11 flex items-center justify-center rounded-lg border border-border hover:bg-secondary/60 disabled:opacity-30">
        <ArrowDown className="w-5 h-5" />
      </button>
    </div>
  );
}

/** The unlocked list: drag a row to where it belongs (Graeme, 11 Dec 2026:
 *  "I just want to be able to drag and drop"), or nudge it with the arrows.
 *  Each move saves. */
export function LineOrderEditor({ lines, save }: {
  /** Already in the current order. */
  lines: OrderableLine[];
  save: ReturnType<typeof useSubRecipeLineOrder>["save"];
}) {
  const keys = lines.map(l => l.key);
  const sensors = useSensors(
    // Mouse and finger alike; a small move starts the drag, so a tap isn't mistaken for one.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const move = (index: number, delta: -1 | 1) => {
    const next = moveLine(keys, index, delta);
    if (next.join() !== keys.join()) save.mutate(next);
  };
  const dropped = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = keys.indexOf(String(e.active.id));
    const to = keys.indexOf(String(e.over.id));
    if (from >= 0 && to >= 0) save.mutate(arrayMove(keys, from, to));
  };
  const chip = save.isPending ? "saving" : save.isError ? "error" : save.isSuccess ? "saved" : null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <span>Drag each one by its grip into the order they go in. This is the order from now on.</span>
        {chip && <SaveChip state={chip} error={save.error?.message} onRetry={() => save.variables && save.mutate(save.variables)} />}
      </div>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={dropped}>
        <SortableContext items={keys} strategy={verticalListSortingStrategy}>
          {lines.map((line, i) => (
            <SortableRow key={line.key} line={line} index={i} last={i === lines.length - 1} onMove={delta => move(i, delta)} />
          ))}
        </SortableContext>
      </DndContext>
    </div>
  );
}

/**
 * The editor's panel: the lines in their saved order, locked until
 * "Reorder" is pressed. Saves on its own — no need to press Save changes.
 */
export function SubRecipeLineOrderPanel({ subRecipeId, lines }: { subRecipeId: number; lines: OrderableLine[] }) {
  const { order, canReorder, save } = useSubRecipeLineOrder(subRecipeId, lines.map(l => l.key));
  const [unlocked, setUnlocked] = useState(false);
  const ordered = applyLineOrder(lines, order);
  if (lines.length < 2) return null;
  return (
    <div className="rounded-2xl border-2 border-border bg-secondary/10 p-4 space-y-3 mb-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-base font-bold">Order on the make checklist</p>
          <p className="text-sm text-muted-foreground">The order the team sees when they make this.{!canReorder && " A manager can change it."}</p>
        </div>
        {canReorder && <LineOrderLockButton unlocked={unlocked} onToggle={() => setUnlocked(u => !u)} />}
      </div>
      {unlocked && canReorder ? (
        <LineOrderEditor lines={ordered} save={save} />
      ) : (
        <ol className="text-sm space-y-0.5 list-decimal list-inside">
          {ordered.map(l => (
            <li key={l.key}>{l.label}{l.detail && <span className="text-muted-foreground tabular-nums"> · {l.detail}</span>}</li>
          ))}
        </ol>
      )}
    </div>
  );
}
