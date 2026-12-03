/**
 * Big-week packaging check — data hooks (Graeme, 2 Dec 2026).
 * Server: api-server routes/despatch-packaging.ts.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export type BoxUse = "small" | "large" | "every";

export interface PackagingItemForecast {
  ingredientId: number;
  name: string;
  unit: string;
  supplierName: string | null;
  box: BoxUse;
  iceRule: boolean;
  status: "ok" | "kanban_covers" | "on_order_covers" | "order_early" | "not_counted";
  stock: number | null;
  basis: { countedQty: number; countedOn: string; receivedSince: number; usedSince: number; ordersSince: number } | null;
  need: number;
  inboundDue: number;
  onOrder: number;
  runsOutOn: string | null;
  shortBy: number;
  orderBy: string | null;
  urgency: "now" | "today" | "last_chance" | "plenty" | null;
  cardPulled: boolean;
  suggestedOrder: string | null;
}

export interface DespatchPackagingForecast {
  setUp: boolean;
  today: string;
  week: { booked: number; usual: number; busy: boolean } | null;
  days: Array<{ date: string; booked: number; usual: number }>;
  icePacks: { small: number; large: number } | null;
  ordersFresh: boolean;
  items: PackagingItemForecast[];
}

export interface PackagingSupply {
  ingredientId: number;
  name: string;
  unit: string;
  supplierName: string | null;
  box: BoxUse | null;
  perOrder: number;
  iceRule: boolean;
}

export type PackagingLink = Pick<PackagingSupply, "box" | "perOrder" | "iceRule">;

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${url}`, { credentials: "include", ...init });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
  return body as T;
}

export const FORECAST_KEY = ["despatch-packaging-forecast"] as const;
export const SUPPLIES_KEY = ["despatch-packaging-supplies"] as const;

/** Managers and admins only — the server refuses everyone else. */
export function usePackagingForecast(enabled: boolean) {
  return useQuery({
    queryKey: FORECAST_KEY,
    queryFn: () => json<DespatchPackagingForecast>("/api/despatch-packaging/forecast"),
    enabled,
    staleTime: 5 * 60_000,
  });
}

export function usePackagingSupplies(enabled: boolean) {
  return useQuery({
    queryKey: SUPPLIES_KEY,
    queryFn: () => json<{ supplies: PackagingSupply[] }>("/api/despatch-packaging/supplies"),
    enabled,
  });
}

export function useSavePackagingLink() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { ingredientId: number; link: PackagingLink }) =>
      json<{ ok: true; name: string }>(`/api/despatch-packaging/supplies/${v.ingredientId}`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(v.link),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: FORECAST_KEY }),
  });
}
