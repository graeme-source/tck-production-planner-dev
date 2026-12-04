import { Loader2 } from "lucide-react";

/**
 * The day's total batches and packs, shown on a checklist item that asks
 * "have you got enough for it?" (issue #419, Dave Bewsey — the ovens
 * panibois checks). Server side: api-server lib/plan-production-totals.ts.
 *
 * When there is no plan (or nothing on it) it SAYS so — a zero would read
 * as "nothing needed" (Graeme, 4 Dec 2026). Objective F.
 */
export const PLAN_PRODUCTION_TYPES = ["next_day_production", "todays_production"] as const;

export function isPlanProductionType(type: string): boolean {
  return (PLAN_PRODUCTION_TYPES as readonly string[]).includes(type);
}

interface Figure {
  which?: "next" | "today";
  planFound?: boolean;
  planDate?: string | null;
  hasProduction?: boolean;
  batches?: number;
  packs?: number;
  byCategory?: Array<{ category: string; batches: number; packs: number }>;
}

export function PlanProductionDisplay({ type, data, loading }: { type: string; data: unknown[]; loading: boolean }) {
  const isNext = type === "next_day_production";
  if (loading) {
    return (
      <div className="mb-4 p-3 bg-secondary/30 rounded-lg flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="w-4 h-4 animate-spin" /> Checking {isNext ? "the next day's" : "today's"} plan…
      </div>
    );
  }
  const fig = data[0] as Figure | undefined;
  // Shape guard — never trust a payload meant for another check.
  if (!fig || typeof fig.batches !== "number" || typeof fig.packs !== "number") {
    return <div className="mb-4 p-3 bg-secondary/30 rounded-lg text-sm text-muted-foreground">The plan couldn't be loaded.</div>;
  }
  const dayLabel = fig.planDate
    ? new Date(`${fig.planDate}T00:00:00`).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" })
    : null;
  if (!fig.planFound || !fig.hasProduction) {
    return (
      <div className="mb-4 p-4 rounded-xl border-2 bg-amber-50 border-amber-200 dark:bg-amber-950/30 dark:border-amber-800" data-testid="plan-production-none">
        <p className="text-lg font-bold">
          {isNext ? "No plan yet for the next production day" : "No plan yet for today"}
        </p>
        <p className="text-sm mt-1">
          {fig.planFound && dayLabel ? `${dayLabel}'s plan has nothing on it yet. ` : ""}
          Ask whoever makes the plan before you decide how much you need.
        </p>
      </div>
    );
  }
  const byCategory = Array.isArray(fig.byCategory) ? fig.byCategory : [];
  return (
    <div className="mb-4 p-4 rounded-xl border-2 bg-emerald-50 border-emerald-200 dark:bg-emerald-950/30 dark:border-emerald-800" data-testid="plan-production-totals">
      <p className="text-sm font-semibold text-muted-foreground">
        {isNext ? "Next production day" : "Today's production"}{dayLabel ? ` · ${dayLabel}` : ""}
      </p>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-6 gap-y-1">
        <p className="text-4xl font-display font-bold tabular-nums">
          {fig.batches} <span className="text-base font-semibold">batch{fig.batches === 1 ? "" : "es"}</span>
        </p>
        <p className="text-4xl font-display font-bold tabular-nums">
          {fig.packs} <span className="text-base font-semibold">pack{fig.packs === 1 ? "" : "s"}</span>
        </p>
      </div>
      {byCategory.length > 1 && (
        <ul className="mt-2 space-y-0.5 text-sm">
          {byCategory.map(c => (
            <li key={c.category} className="tabular-nums">
              <span className="font-semibold">{c.category}:</span> {c.batches} batch{c.batches === 1 ? "" : "es"}, {c.packs} pack{c.packs === 1 ? "" : "s"}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
