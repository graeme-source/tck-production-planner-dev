import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { NO_TILE_FINISHES, tileFinishTimes, type FinishTileKey, type FinishTimesFacts, type TileFinish } from "@/lib/finish-times-view";
import { prepTasks, prepWork } from "@/lib/prep-work-left";
import { fetchPrepInputs } from "@/hooks/use-prep-progress";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

/**
 * The "Est. finish" time for each Core Production tile that has one
 * (Graeme, 3 Dec 2026; Objective G): prep, packing and wrapping at their
 * standard rates; sheeting, building and the ovens on one time, the line's,
 * at today's run rate. Sums: lib/finish-times-view.ts.
 *
 * Shown to everyone on the dashboard. (Graeme's alone while he checked the
 * numbers; opened to the team on 3 Dec 2026.)
 */
export function useTileFinishTimes(args: {
  /** Today's plan on the line, if any. */
  todayPlanId: number | null;
  /** Today's packs and orders, from the dashboard's own totals (null while loading). */
  packsWrapped: number | null;
  packsTotal: number | null;
  ordersPacked: number | null;
  ordersTotal: number | null;
  /** The plan being prepped for, and its calzone batches. */
  prepPlanId: number | null;
  prepBatches: number | null;
}): Record<FinishTileKey, TileFinish | null> {
  const { todayPlanId, packsWrapped, packsTotal, ordersPacked, ordersTotal, prepPlanId, prepBatches } = args;

  const { data: facts } = useQuery<FinishTimesFacts>({
    queryKey: ["finish-times", todayPlanId ?? 0],
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const res = await fetch(`${BASE}/api/finish-times/today${todayPlanId ? `?planId=${todayPlanId}` : ""}`, { credentials: "include", signal });
      if (!res.ok) throw new Error(`finish times → ${res.status}`);
      return res.json();
    },
  });
  // The prep sections' own task lists, with amounts — how much of the day is left.
  const { data: prepInputs } = useQuery({
    queryKey: ["prep-inputs", prepPlanId ?? 0],
    enabled: prepPlanId != null && prepPlanId > 0,
    refetchInterval: 60_000,
    staleTime: 30_000,
    queryFn: ({ signal }) => fetchPrepInputs(prepPlanId!, signal),
  });

  return useMemo(() => {
    if (!facts) return NO_TILE_FINISHES;
    const prep = prepPlanId != null && prepBatches != null && prepBatches > 0 && facts.prep
      ? { work: prepInputs ? prepWork(prepTasks(prepInputs), facts.prep.standards) : null, batches: prepBatches }
      : null;
    return tileFinishTimes(facts, { packsWrapped, packsTotal, ordersPacked, ordersTotal }, prep);
  }, [facts, prepInputs, packsWrapped, packsTotal, ordersPacked, ordersTotal, prepPlanId, prepBatches]);
}
