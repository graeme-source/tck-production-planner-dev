// Weekly leftover-filling report (Graeme, 10 Dec 2026; Objectives C and F).
// Opens from the Monday to-do. For each recipe: what was weighed as leftover,
// the filling that went into extra packs, the filling we were short by, the
// total — and what to change in the recipe so about 100 g is left each day.
// All sums are the server's (api-server lib/filling-balance.ts).
import { useState } from "react";
import { Link, useSearch } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

interface Day {
  date: string; batchesTarget: number; plannedPortions: number; builtPortions: number;
  extraPortions: number; shortPortions: number; extraFillingG: number; shortFillingG: number;
  leftoverG: number | null; totalG: number | null; leftoverMissing: boolean; comment: string | null;
}
interface Recipe {
  recipeId: number; name: string; fillingGramsPerPortion: number; mixExtraG: number; days: Day[];
  week: { leftoverG: number; extraG: number; shortG: number; totalG: number; daysMade: number; daysWeighed: number };
  advice: { kind: "not-enough-days" | "about-right" | "make-less" | "make-more" | "inconsistent"; words: string[] };
}
interface Report {
  weekStart: string; weekEnd: string; targetG: number;
  totals: { leftoverG: number; extraG: number; shortG: number; totalG: number; recipeDays: number; notWeighed: number };
  recipes: Recipe[];
}

const weight = (n: number) => (Math.abs(n) >= 1000 ? `${(n / 1000).toFixed(2).replace(/\.?0+$/, "")} kg` : `${Math.round(n)} g`);
const signed = (n: number) => (n > 0 ? `+${weight(n)}` : n < 0 ? `−${weight(-n)}` : "0 g");
const dayLabel = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const shiftWeek = (iso: string, days: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const ADVICE_STYLE: Record<Recipe["advice"]["kind"], { label: string; className: string }> = {
  "make-less": { label: "Make less", className: "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200" },
  "make-more": { label: "Make more", className: "bg-red-100 text-red-900 dark:bg-red-900/40 dark:text-red-200" },
  "inconsistent": { label: "Up and down", className: "bg-purple-100 text-purple-900 dark:bg-purple-900/40 dark:text-purple-200" },
  "about-right": { label: "About right", className: "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-200" },
  "not-enough-days": { label: "Not enough days", className: "bg-secondary text-muted-foreground" },
};

function Tile({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "bad" | "warn" }) {
  return (
    <div className="rounded-2xl border bg-card px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={cn("text-2xl font-bold tabular-nums", tone === "bad" && "text-red-600", tone === "warn" && "text-amber-600")}>{value}</div>
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

function RecipeCard({ r }: { r: Recipe }) {
  const [open, setOpen] = useState(false);
  const style = ADVICE_STYLE[r.advice.kind];
  return (
    <div className="rounded-2xl border bg-card">
      <div className="px-4 py-3 flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="flex-1 min-w-[14rem]">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/recipes?edit=${r.recipeId}`} className="font-semibold underline decoration-dotted underline-offset-2">{r.name}</Link>
            <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", style.className)}>{style.label}</span>
          </div>
          <div className="text-xs text-muted-foreground">
            {r.fillingGramsPerPortion} g filling a calzone · Mix +g {weight(r.mixExtraG)} a day · made {r.week.daysMade} day{r.week.daysMade === 1 ? "" : "s"}
            {r.week.daysWeighed < r.week.daysMade && ` · leftover not weighed on ${r.week.daysMade - r.week.daysWeighed}`}
          </div>
        </div>
        <dl className="grid grid-cols-4 gap-x-4 text-right tabular-nums text-sm">
          <div><dt className="text-xs text-muted-foreground">Leftover</dt><dd className="font-semibold">{weight(r.week.leftoverG)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">In extras</dt><dd className="font-semibold">{weight(r.week.extraG)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Short</dt><dd className={cn("font-semibold", r.week.shortG > 0 && "text-red-600")}>{weight(r.week.shortG)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Total</dt><dd className={cn("font-bold", r.week.totalG < 0 && "text-red-600")}>{signed(r.week.totalG)}</dd></div>
        </dl>
      </div>
      <div className="px-4 pb-3 space-y-1 text-sm max-w-prose">
        {r.advice.words.map((w, i) => (
          <p key={i} className={cn(/Mix \+g .*→/.test(w) && "pl-3 font-semibold tabular-nums")}>{w}</p>
        ))}
      </div>
      <button onClick={() => setOpen(o => !o)} className="w-full border-t px-4 py-2 text-left text-xs font-semibold text-muted-foreground hover:bg-secondary/50 inline-flex items-center gap-1 rounded-b-2xl">
        <ChevronDown className={cn("w-4 h-4 transition-transform", open && "rotate-180")} /> Day by day
      </button>
      {open && (
        <div className="overflow-x-auto border-t">
          <table className="w-full text-sm tabular-nums">
            <thead className="bg-secondary/50 text-xs">
              <tr>
                <th className="px-3 py-2 text-left">Day</th>
                <th className="px-3 py-2 text-right">Planned</th>
                <th className="px-3 py-2 text-right">Built</th>
                <th className="px-3 py-2 text-right">Leftover</th>
                <th className="px-3 py-2 text-right">In extras</th>
                <th className="px-3 py-2 text-right">Short</th>
                <th className="px-3 py-2 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {r.days.map(d => (
                <tr key={d.date} className="border-t">
                  <td className="px-3 py-2 whitespace-nowrap">{dayLabel(d.date)}{d.comment && <span className="block text-xs text-muted-foreground">“{d.comment}”</span>}</td>
                  <td className="px-3 py-2 text-right">{d.plannedPortions}</td>
                  <td className="px-3 py-2 text-right">{d.builtPortions}</td>
                  <td className="px-3 py-2 text-right">{d.leftoverG == null ? <span className="text-muted-foreground">not weighed</span> : weight(d.leftoverG)}</td>
                  <td className="px-3 py-2 text-right">{d.extraPortions > 0 ? `${weight(d.extraFillingG)} (${d.extraPortions})` : "—"}</td>
                  <td className={cn("px-3 py-2 text-right", d.shortPortions > 0 && "text-red-600")}>{d.shortPortions > 0 ? `${weight(d.shortFillingG)} (${d.shortPortions})` : "—"}</td>
                  <td className={cn("px-3 py-2 text-right font-semibold", (d.totalG ?? 0) < 0 && "text-red-600")}>{d.totalG == null ? "?" : signed(d.totalG)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function FillingReportPage() {
  const week = new URLSearchParams(useSearch()).get("week") ?? "";
  const { data, isLoading, error } = useQuery({
    queryKey: ["filling-report", week],
    queryFn: async (): Promise<Report> => {
      const res = await fetch(`${BASE}/api/filling-report${week ? `?week=${week}` : ""}`, { credentials: "include" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((body as { error?: string }).error ?? "Couldn't load the filling report");
      return body as Report;
    },
  });

  return (
    <div className="p-4 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-[14rem]">
          <h1 className="text-2xl font-bold">Leftover filling report</h1>
          {data && <p className="text-sm text-muted-foreground">{dayLabel(data.weekStart)} to {dayLabel(data.weekEnd)} · goal: {data.targetG} g left of every recipe, every day</p>}
        </div>
        {data && (
          <div className="flex items-center gap-2">
            <Link href={`/filling-report?week=${shiftWeek(data.weekStart, -7)}`} className="inline-flex items-center gap-1 rounded-xl border px-3 h-10 text-sm font-semibold hover:bg-secondary"><ChevronLeft className="w-4 h-4" /> Week before</Link>
            <Link href={`/filling-report?week=${shiftWeek(data.weekStart, 7)}`} className="inline-flex items-center gap-1 rounded-xl border px-3 h-10 text-sm font-semibold hover:bg-secondary">Week after <ChevronRight className="w-4 h-4" /></Link>
          </div>
        )}
      </div>

      {isLoading && <Skeleton className="h-40 w-full rounded-2xl" />}
      {error && <p className="rounded-2xl border border-red-300 bg-red-50 dark:bg-red-950/30 px-4 py-3 text-sm text-red-700 dark:text-red-300">{(error as Error).message}</p>}

      {data && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Tile label="Leftover weighed" value={weight(data.totals.leftoverG)} hint={data.totals.notWeighed > 0 ? `not weighed ${data.totals.notWeighed} of ${data.totals.recipeDays} times` : `weighed all ${data.totals.recipeDays} times`} tone={data.totals.notWeighed > 0 ? "warn" : undefined} />
            <Tile label="Filling in extra packs" value={weight(data.totals.extraG)} hint="made over the plan" />
            <Tile label="Short" value={weight(data.totals.shortG)} hint="filling for calzones not made" tone={data.totals.shortG > 0 ? "bad" : undefined} />
            <Tile label="Total over the plan" value={signed(data.totals.totalG)} hint="leftover + extras − short" />
          </div>
          {data.recipes.length === 0 && <p className="text-sm text-muted-foreground">Nothing with a filling mix was built this week.</p>}
          <div className="grid gap-3 2xl:grid-cols-2">
            {data.recipes.map(r => <RecipeCard key={r.recipeId} r={r} />)}
          </div>
          <p className="text-xs text-muted-foreground max-w-prose">
            Suggestions use the last four weeks and aim for the day that three days in four beat, so one unusual day doesn't change a recipe. Filling per calzone is the recipe as it stands today. Nothing is changed for you: edit Mix +g on the recipe when you agree.
          </p>
        </>
      )}
    </div>
  );
}
