// "Average order margin" on Numbers (Graeme, 4 Dec 2026; Objective I): "for
// the time period selected, the average gross margin on all orders … I don't
// want to recalculate it. It can be found at the top of the orders page."
//
// So nothing here is new arithmetic. The figure is the Average row of Every
// order (lib/order-averages over the same costed orders, same query), the
// colour is the Margin cell's (lib/order-margin-shade), and the target is
// the one saved setting the orders page edits (target_order_margin) — one
// number, wherever it's changed: there, or in Numbers' Targets menu
// (OrderMarginTargetRow). The pencil on the panel opens that menu.
//
// Every order is costed one by one, so the server takes at most 93 days; a
// longer period shows a dash and says why, never a made-up figure.
import { useMemo } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { useFounderArea } from "@/hooks/use-founder-area";
import { marginShade } from "@/lib/order-margin-shade";
import { orderAverages } from "@/lib/order-averages";
import { useTargetsEditor } from "@/components/revenue-targets/edit-targets-dialog";
import { fetchPrediction, fetchTrackerSettings, pct, saveTrackerSetting, type TrackerSettings } from "./profit-tracker-api";
import { PriceField } from "./tracker-calibration";

const MAX_DAYS = 93;
const SETTINGS_KEY = ["pnl-tracker-settings"];

function daysInclusive(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

/** The one saved target order margin (%), shared with the orders page. */
function useOrderMarginTarget(enabled = true) {
  const settings = useQuery({ queryKey: SETTINGS_KEY, queryFn: fetchTrackerSettings, enabled });
  return settings.data?.target_order_margin;
}

export function OrderMarginTile({ from, to, label, empty }: { from: string; to: string; label: string; empty: boolean }) {
  const { canNumbers } = useFounderArea();
  const tooLong = !empty && daysInclusive(from, to) > MAX_DAYS;
  const { data, isLoading, error } = useQuery({
    // The same query as Every order, so the two share one answer.
    queryKey: ["pnl-tracker-predict", from, to],
    queryFn: () => fetchPrediction(from, to),
    staleTime: 5 * 60 * 1000,
    enabled: canNumbers && !empty && !tooLong,
    retry: false,
  });
  const target = useOrderMarginTarget(canNumbers);
  const targets = useTargetsEditor();
  const avg = useMemo(() => (data ? orderAverages(data.orders) : null), [data]);
  const shade = marginShade(avg?.margin, target);

  if (!canNumbers) return null;
  return (
    <div className="glass-panel p-5 rounded-2xl overflow-hidden flex flex-col gap-3">
      <div
        className={cn("-mx-5 -mt-5 mb-1 px-5 py-3", shade ? (shade.darkBackground ? "text-white" : "text-stone-900") : "bg-secondary text-foreground")}
        style={shade ? { backgroundColor: shade.hex } : undefined}
      >
        <div className="flex items-start justify-between gap-2">
          <p className="text-lg font-display font-bold leading-tight">Average Order Margin — {label}</p>
          {targets.canEdit && (
            <button type="button" onClick={targets.open} aria-label="Change the target order margin"
              className="p-1 -m-1 rounded hover:bg-black/10 flex-shrink-0">
              <Pencil className="w-4 h-4" />
            </button>
          )}
        </div>
        {target != null && <p className="text-sm font-semibold opacity-90 tabular-nums mt-0.5">Target {target}%</p>}
      </div>
      {empty || tooLong ? (
        <>
          <p className="text-3xl font-display font-bold text-muted-foreground">—</p>
          <p className="text-xs text-muted-foreground">{empty ? "No days in this period yet." : "Pick 3 months or less — every order is costed one by one."}</p>
        </>
      ) : error ? (
        <p className="text-sm text-destructive">{error instanceof Error ? error.message : "Couldn't cost the orders"}</p>
      ) : isLoading || !avg ? (
        <Skeleton className="h-9 w-28" />
      ) : (
        <>
          <p className="text-3xl font-display font-bold tabular-nums">{pct(avg.margin)}</p>
          <p className="text-xs text-muted-foreground">
            {avg.count === 0
              ? "No orders in this period."
              : <>Average of {avg.count.toLocaleString("en-GB")} order{avg.count === 1 ? "" : "s"} — the Average row on{" "}
                  <Link href="/founder/orders" className="underline font-semibold text-foreground">Every order</Link>.</>}
          </p>
        </>
      )}
      {targets.element}
    </div>
  );
}

/** The target order margin, in Numbers' Targets menu. Saves as it's typed
 *  out of; the orders page reads the same setting, so both always agree. */
export function OrderMarginTargetRow() {
  const qc = useQueryClient();
  const target = useOrderMarginTarget();
  const save = useMutation({
    mutationFn: (v: number) => saveTrackerSetting("target_order_margin", v),
    onSuccess: (s: TrackerSettings) => qc.setQueryData(SETTINGS_KEY, s),
  });
  if (target == null) return null;
  return (
    <section className="rounded-xl border border-border p-4 space-y-2">
      <p className="font-semibold">Order margin <span className="text-xs text-muted-foreground font-normal">· %</span></p>
      <PriceField label="Target margin — the same one as on the orders page" unit="%" value={target} onSave={(v) => save.mutateAsync(v)} />
    </section>
  );
}
