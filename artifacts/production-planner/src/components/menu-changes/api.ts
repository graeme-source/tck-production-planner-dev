/** Menu changes (product drops, launches, retirements) and their ordering advice. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { calApi, CAL_KEY } from "@/components/marketing-calendar/api";
import type { AdviceLineText, MenuChangeKind } from "@/lib/menu-change-text";

export interface MenuChange {
  id: number;
  kind: MenuChangeKind;
  recipeId: number;
  recipeName: string;
  productionFrom: string;
  deliveryFrom: string;
  salesFrom: string | null;
  endDate: string | null;
  productionDays: number | null;
  batchesPerProduction: number;
}

export interface AdviceLine extends AdviceLineText {
  ingredientId: number;
  kanban: { current: number; suggested: number; unit: string } | null;
  hasStockCheck: boolean;
  lockedIn: { action: string; newKanbanQuantity: number | null; previousKanbanQuantity: number | null; queuedOrder: boolean; by: string | null; at: string } | null;
}

export interface ChangeAdvice { change: MenuChange; showFrom: string; showTo: string; lines: AdviceLine[] }

export const MENU_CHANGES_KEY = ["menu-changes"] as const;
export const MENU_ADVICE_KEY = ["menu-changes", "advice"] as const;

export function useMenuChanges() {
  return useQuery({ queryKey: MENU_CHANGES_KEY, queryFn: () => calApi<{ today: string; changes: MenuChange[] }>("/menu-changes") });
}

export function useMenuChangeAdvice() {
  return useQuery({
    queryKey: MENU_ADVICE_KEY,
    queryFn: () => calApi<{ today: string; changes: ChangeAdvice[] }>("/menu-changes/advice"),
    staleTime: 60_000,
  });
}

export type MenuChangeInput = Omit<MenuChange, "id" | "recipeName"> & { notes?: string | null };

function useRefresh() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: MENU_CHANGES_KEY });
    void qc.invalidateQueries({ queryKey: CAL_KEY });
  };
}

export function useCreateMenuChange() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (body: MenuChangeInput) => calApi<{ id: number }>("/menu-changes", { method: "POST", body: JSON.stringify(body) }),
    onSuccess: refresh,
  });
}

export function usePatchMenuChange(id: number) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (body: Partial<MenuChangeInput>) => calApi<{ ok: true }>(`/menu-changes/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
    onSuccess: refresh,
  });
}

export function useDeleteMenuChange() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (id: number) => calApi<{ ok: true }>(`/menu-changes/${id}`, { method: "DELETE" }),
    onSuccess: refresh,
  });
}

/** Lock in (or undo) one ingredient's suggestion; the order list re-reads. */
export function useLockAdvice() {
  const qc = useQueryClient();
  const after = () => {
    void qc.invalidateQueries({ queryKey: MENU_CHANGES_KEY });
    void qc.invalidateQueries({ queryKey: ["order-calculate"] });
    void qc.invalidateQueries({ queryKey: ["kanbans-ingredients-for-orders"] });
  };
  const lock = useMutation({
    mutationFn: (v: { changeId: number; ingredientId: number; kanbanQuantity?: number | null; orderNow?: boolean }) =>
      calApi<{ ok: true; alreadyQueued: boolean }>(`/menu-changes/${v.changeId}/lock`, {
        method: "POST", body: JSON.stringify({ ingredientId: v.ingredientId, kanbanQuantity: v.kanbanQuantity ?? null, orderNow: v.orderNow ?? false }),
      }),
    onSuccess: after,
  });
  const undo = useMutation({
    mutationFn: (v: { changeId: number; ingredientId: number }) =>
      calApi<{ ok: true; kanbanRestored: boolean }>(`/menu-changes/${v.changeId}/lock/${v.ingredientId}`, { method: "DELETE" }),
    onSuccess: after,
  });
  return { lock, undo };
}
