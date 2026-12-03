/**
 * The Monday question, at the top of the fried chicken planner (Graeme,
 * 3 Dec 2026): how many weeks of sales is in the freezer now, how many there
 * would be after this run, and whether the run is needed at all. Numbers and
 * the verdict come from the server (lib/fried-chicken-cover.ts). Objective C.
 */
import { Loader2, Snowflake } from "lucide-react";
import { cn } from "@/lib/utils";
import { useFriedChickenCover, type FriedChickenCover } from "./api";

const weeksText = (w: number | null) => (w == null ? "Not selling" : `${w} week${w === 1 ? "" : "s"}`);

function verdictLine(c: FriedChickenCover): { title: string; detail: string; tone: string } {
  const s = c.shortestNow;
  if (c.verdict === "no_sales" || !s) {
    return { title: "No sales to judge by yet", detail: "Nothing has sold in the sales window, so there's no weeks figure.", tone: "border-border bg-secondary/30" };
  }
  if (c.verdict === "can_skip") {
    return {
      title: "You don't need to make fried chicken next week",
      detail: `The shortest is ${s.name} with ${weeksText(s.weeks)} of normal sales in the freezer — more than the ${c.minWeeks} weeks to hold before a run is needed.`,
      tone: "border-emerald-300 bg-emerald-50 dark:bg-emerald-950/30",
    };
  }
  return {
    title: "Make fried chicken next week",
    detail: `${s.name} is the shortest with ${weeksText(s.weeks)} of normal sales left — under the ${c.minWeeks} weeks to hold.`,
    tone: "border-amber-300 bg-amber-50 dark:bg-amber-950/30",
  };
}

export function FriedChickenCoverReport({ rawKg, enabled }: { rawKg: number | null; enabled: boolean }) {
  const { data, isLoading, error } = useFriedChickenCover(rawKg, enabled);
  if (isLoading) {
    return <div className="rounded-2xl border border-border p-4 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Checking the freezer…</div>;
  }
  if (error || !data) {
    return <div className="rounded-2xl border border-border p-4 text-sm text-muted-foreground">Couldn't work out how long the freezer stock will last just now.</div>;
  }
  if (data.variants.length === 0) return null;
  const v = verdictLine(data);
  const tone = (w: number | null) => (w == null ? "text-muted-foreground" : w < data.minWeeks ? "text-amber-600" : "text-emerald-700 dark:text-emerald-400");

  return (
    <section className="space-y-3" aria-label="How long the fried chicken will last">
      <div className={cn("rounded-2xl border-2 p-4", v.tone)}>
        <p className="text-lg font-bold flex items-center gap-2"><Snowflake className="w-5 h-5 text-sky-600 shrink-0" /> {v.title}</p>
        <p className="text-sm mt-1">{v.detail}</p>
        {data.shortestAfterRun && data.totalRunPacks > 0 && (
          <p className="text-sm mt-1">
            If you make a {data.rawKg} kg run, the shortest becomes{" "}
            <span className="font-semibold">{data.shortestAfterRun.name} with {weeksText(data.shortestAfterRun.weeks)}</span>.
          </p>
        )}
      </div>

      <div className="rounded-2xl border border-border overflow-hidden">
        <div className="grid grid-cols-[1fr_auto_auto] gap-x-4 px-4 py-2 bg-secondary/30 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <span>Product</span>
          <span className="text-right w-24">Now</span>
          <span className="text-right w-28">If you make it</span>
        </div>
        {data.variants.map(row => (
          <div key={row.recipeId} className="grid grid-cols-[1fr_auto_auto] gap-x-4 px-4 py-3 border-t border-border/60 items-center">
            <div className="min-w-0">
              <p className="font-semibold truncate">{row.name}</p>
              <p className="text-xs text-muted-foreground">
                {row.stockPacks} in the freezer · sells about {row.weeklySales} a week
              </p>
            </div>
            <div className="text-right w-24">
              <p className={cn("text-lg font-bold tabular-nums", tone(row.weeksNow))}>{weeksText(row.weeksNow)}</p>
            </div>
            <div className="text-right w-28">
              <p className={cn("text-lg font-bold tabular-nums", tone(row.weeksAfterRun))}>{weeksText(row.weeksAfterRun)}</p>
              <p className="text-xs text-muted-foreground">{row.runPacks > 0 ? `+${row.runPacks} bags → ${row.stockAfterRun}` : "none made"}</p>
            </div>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Weeks of normal sales: {data.stockSource === "on_hand" ? "Shopify's on-hand count" : "Shopify's available count"} ÷ the average week over the last {data.windowDays} days.
        "If you make it" adds the bags a {data.rawKg} kg run would make to today's stock.
        {data.unmapped.length > 0 && <> Not linked to Shopify, so not counted: {data.unmapped.join(", ")}.</>}
      </p>
    </section>
  );
}
