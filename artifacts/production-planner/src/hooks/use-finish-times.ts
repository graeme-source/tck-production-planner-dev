import { useEffect, useMemo, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  NO_TILE_FINISHES, TILE_STATION, finishedStations, tileFinished, tileFinishTimes,
  type FinishStation, type FinishTileKey, type FinishTimesFacts, type TileTime,
} from "@/lib/finish-times-view";
import { prepTasks, prepWork } from "@/lib/prep-work-left";
import { fetchPrepInputs } from "@/hooks/use-prep-progress";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

/**
 * The "Est. finish" time for each Core Production tile that has one
 * (Graeme, 3 Dec 2026; Objective G): prep at its standard rate; packing and
 * wrapping on one time, the shift's (orders, packs and deliveries at the
 * room's standards); sheeting, building and the ovens on one time, the
 * line's, at today's run rate. Sums: lib/finish-times-view.ts.
 *
 * Shown to everyone on the dashboard. (Graeme's alone while he checked the
 * numbers; opened to the team on 3 Dec 2026.)
 *
 * It also keeps the morning's record (Graeme, 3 Dec 2026: "keep a record
 * every morning of the estimated finish times before we start anything"):
 * while the server says a station's estimate for today hasn't been kept,
 * the dashboard sends the day's totals it already has. The server works the
 * estimate out and keeps the first of the day, so every screen sending is
 * harmless. The comparison is Analytics → KPIs → Finish times.
 *
 * Once a station's work is all done its tile shows the result instead
 * (Graeme, 3 Dec 2026): the time it finished, what the morning predicted,
 * and whether that was early or late.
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
}): Record<FinishTileKey, TileTime | null> {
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

  // Keep this morning's estimates: send the totals once per set of figures.
  const queryClient = useQueryClient();
  const keepMorning = useMutation({
    mutationFn: async (body: { planId: number | null; ordersTotal: number | null; packsTotal: number | null; prepBatches: number | null }) => {
      const res = await fetch(`${BASE}/api/finish-times/morning`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`morning finish times → ${res.status}`);
      return res.json() as Promise<{ open: boolean; recorded: string[] }>;
    },
    onSuccess: r => { if (r.recorded.length > 0) void queryClient.invalidateQueries({ queryKey: ["finish-times"] }); },
  });
  const sent = useRef("");
  const record = facts?.morningRecord;
  const recordDate = facts?.date;
  const recordWanted = !!record?.open && record.missing.length > 0;
  const { mutate: sendMorning } = keepMorning;
  useEffect(() => {
    if (!recordWanted || !recordDate) return;
    // Nothing the dashboard has loaded yet = nothing to send.
    if (todayPlanId == null && ordersTotal == null && packsTotal == null && prepBatches == null) return;
    const body = { planId: todayPlanId, ordersTotal, packsTotal, prepBatches };
    const key = `${recordDate}|${JSON.stringify(body)}`;
    if (sent.current === key) return;
    sent.current = key;
    sendMorning(body);
  }, [recordWanted, recordDate, todayPlanId, ordersTotal, packsTotal, prepBatches, sendMorning]);

  const { estimates, finished } = useMemo(() => {
    if (!facts) return { estimates: NO_TILE_FINISHES, finished: [] as FinishStation[] };
    const counts = { packsWrapped, packsTotal, ordersPacked, ordersTotal };
    const work = prepPlanId != null && prepInputs && facts.prep ? prepWork(prepTasks(prepInputs), facts.prep.standards) : null;
    const prep = prepPlanId != null && prepBatches != null && prepBatches > 0 && facts.prep ? { work, batches: prepBatches } : null;
    return { estimates: tileFinishTimes(facts, counts, prep), finished: finishedStations(facts, counts, work) };
  }, [facts, prepInputs, packsWrapped, packsTotal, ordersPacked, ordersTotal, prepPlanId, prepBatches]);

  // The finished stations' real finish time and the morning's prediction.
  const finishedKey = finished.join(",");
  const { data: results } = useQuery<{ stations: Partial<Record<FinishStation, { predictedMinutes: number | null; actualMinutes: number | null }>> }>({
    queryKey: ["finish-times", "finished", recordDate ?? "", finishedKey],
    enabled: finishedKey !== "",
    refetchInterval: 5 * 60_000,
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const res = await fetch(`${BASE}/api/finish-times/finished?stations=${finishedKey}`, { credentials: "include", signal });
      if (!res.ok) throw new Error(`finished times → ${res.status}`);
      return res.json();
    },
  });

  return useMemo(() => {
    if (finished.length === 0 || !results) return estimates;
    const out: Record<FinishTileKey, TileTime | null> = { ...estimates };
    for (const key of Object.keys(TILE_STATION) as FinishTileKey[]) {
      const station = TILE_STATION[key];
      if (finished.includes(station)) out[key] = tileFinished(results.stations[station]) ?? estimates[key];
    }
    return out;
  }, [estimates, finished, results]);
}
