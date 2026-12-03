import { useQuery } from "@tanstack/react-query";

/** Stock per ingredient / supply for the Ingredients and Supplies tables
 *  (3 Dec 2026). Server: api-server routes/ingredient-stock.ts. */
export interface IngredientStockLevel { ingredientId: number; stock: number | null; countedAt: string | null; workedOut: boolean }

export const ingredientStockQueryKey = ["ingredient-stock"] as const;

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export function useIngredientStock() {
  return useQuery<Map<number, IngredientStockLevel>>({
    queryKey: ingredientStockQueryKey,
    staleTime: 60_000,
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/ingredient-stock`, { credentials: "include" });
      if (!res.ok) throw new Error("Couldn't load stock");
      const j = await res.json() as { items: IngredientStockLevel[] };
      return new Map(j.items.map(i => [i.ingredientId, i]));
    },
  });
}

/** Record a count, in the item's own unit. */
export async function saveIngredientCount(ingredientId: number, quantity: number): Promise<IngredientStockLevel> {
  const res = await fetch(`${BASE}/api/ingredient-stock/${ingredientId}`, {
    method: "PUT",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ quantity }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(res.status === 403 ? "Managers only" : res.status === 423 ? "PIN needed — unlock and try again" : body.error ?? `Couldn't save (${res.status})`);
  }
  return res.json() as Promise<IngredientStockLevel>;
}
