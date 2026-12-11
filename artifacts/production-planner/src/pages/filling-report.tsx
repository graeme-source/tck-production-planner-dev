// Weekly leftover-filling report (Graeme, 10 Dec 2026; Objectives C and F).
// Opens from the Monday to-do. For each recipe: what was weighed as leftover,
// the filling that went into extra packs, the filling we were short by, the
// total — and what to change in the recipe so about 100 g is left each day.
// All sums are the server's (api-server lib/filling-balance.ts).
import { Fragment, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

interface Day {
  date: string; batchesTarget: number; plannedPortions: number; builtPortions: number;
  extraPortions: number; shortPortions: number; extraFillingG: number; shortFillingG: number;
  leftoverG: number | null; totalG: number | null; leftoverMissing: boolean; comment: string | null;
}
interface Change { key?: string; name: string; currentG: number; suggestedG: number }
interface Recipe {
  recipeId: number; name: string; fillingGramsPerPortion: number; mixExtraG: number; days: Day[];
  week: { leftoverG: number; extraG: number; shortG: number; totalG: number; daysMade: number; daysWeighed: number };
  advice: { kind: "not-enough-days" | "about-right" | "make-less" | "make-more" | "inconsistent"; words: string[]; mixChanges: Change[] };
  lastChange: { on: string; byName: string | null; lines: Array<{ name: string; beforeG: number; afterG: number }> } | null;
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

/** The Mix +g changes for one recipe, one line each: "Beef Mince 300 g → 690 g". */
function ChangeList({ changes }: { changes: Change[] }) {
  return (
    <ul className="space-y-0.5">
      {changes.map((c, i) => (
        <li key={c.key ?? i} className="flex justify-between gap-3 tabular-nums">
          <span className="truncate">{c.name}</span>
          <span className="whitespace-nowrap font-semibold">{weight(c.currentG)} → {weight(c.suggestedG)}</span>
        </li>
      ))}
    </ul>
  );
}

function DayTable({ r }: { r: Recipe }) {
  return (
    <table className="w-full text-sm tabular-nums">
      <thead className="text-xs text-muted-foreground">
        <tr>
          <th className="px-3 py-1.5 text-left font-medium">Day</th>
          <th className="px-3 py-1.5 text-right font-medium">Planned</th>
          <th className="px-3 py-1.5 text-right font-medium">Built</th>
          <th className="px-3 py-1.5 text-right font-medium">Leftover</th>
          <th className="px-3 py-1.5 text-right font-medium">In extras</th>
          <th className="px-3 py-1.5 text-right font-medium">Short</th>
          <th className="px-3 py-1.5 text-right font-medium">Total</th>
        </tr>
      </thead>
      <tbody>
        {r.days.map(d => (
          <tr key={d.date} className="border-t border-border/60">
            <td className="px-3 py-1.5 whitespace-nowrap">{dayLabel(d.date)}{d.comment && <span className="block text-xs text-muted-foreground">“{d.comment}”</span>}</td>
            <td className="px-3 py-1.5 text-right">{d.plannedPortions}</td>
            <td className="px-3 py-1.5 text-right">{d.builtPortions}</td>
            <td className="px-3 py-1.5 text-right">{d.leftoverG == null ? <span className="text-muted-foreground">not weighed</span> : weight(d.leftoverG)}</td>
            <td className="px-3 py-1.5 text-right">{d.extraPortions > 0 ? `${weight(d.extraFillingG)} (${d.extraPortions})` : "—"}</td>
            <td className={cn("px-3 py-1.5 text-right", d.shortPortions > 0 && "text-red-600")}>{d.shortPortions > 0 ? `${weight(d.shortFillingG)} (${d.shortPortions})` : "—"}</td>
            <td className={cn("px-3 py-1.5 text-right font-semibold", (d.totalG ?? 0) < 0 && "text-red-600")}>{d.totalG == null ? "?" : signed(d.totalG)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const COLS = 8;

function RecipeRows({ r, onAction }: { r: Recipe; onAction: (r: Recipe) => void }) {
  const [open, setOpen] = useState(false);
  const style = ADVICE_STYLE[r.advice.kind];
  const changes = r.advice.mixChanges.filter(c => c.key);
  return (
    <Fragment>
      <tr className="border-t align-top">
        <td className="px-3 py-2">
          <button onClick={() => setOpen(o => !o)} className="inline-flex items-start gap-1 text-left font-semibold hover:text-primary" title="Show the reasoning and each day">
            <ChevronDown className={cn("w-4 h-4 mt-0.5 shrink-0 transition-transform", open && "rotate-180")} />
            {r.name}
          </button>
          <div className="pl-5 text-xs text-muted-foreground whitespace-nowrap">
            {r.fillingGramsPerPortion} g a calzone · {r.week.daysMade} day{r.week.daysMade === 1 ? "" : "s"}
            {r.week.daysWeighed < r.week.daysMade && <span className="text-amber-600"> · {r.week.daysMade - r.week.daysWeighed} not weighed</span>}
          </div>
        </td>
        <td className="px-3 py-2 whitespace-nowrap"><span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", style.className)}>{style.label}</span></td>
        <td className="px-3 py-2 text-right whitespace-nowrap">{weight(r.week.leftoverG)}</td>
        <td className="px-3 py-2 text-right whitespace-nowrap">{weight(r.week.extraG)}</td>
        <td className={cn("px-3 py-2 text-right whitespace-nowrap", r.week.shortG > 0 && "text-red-600")}>{weight(r.week.shortG)}</td>
        <td className={cn("px-3 py-2 text-right whitespace-nowrap font-bold", r.week.totalG < 0 && "text-red-600")}>{signed(r.week.totalG)}</td>
        <td className="px-3 py-2 min-w-[16rem]">
          {changes.length > 0 ? <ChangeList changes={changes} />
            : r.lastChange && r.advice.kind === "not-enough-days" ? <span className="text-xs text-muted-foreground">Changed {dayLabel(r.lastChange.on)}{r.lastChange.byName ? ` by ${r.lastChange.byName}` : ""} — waiting for results</span>
            : <span className="text-xs text-muted-foreground">{r.advice.kind === "about-right" ? "No change" : r.advice.kind === "inconsistent" ? "No recipe change — see why" : r.advice.kind === "make-less" ? "Not a Mix +g change — see why" : "—"}</span>}
        </td>
        <td className="px-3 py-2 text-right">
          {changes.length > 0 && (
            <button onClick={() => onAction(r)} className="inline-flex items-center gap-1 rounded-xl bg-primary px-3 h-10 text-sm font-semibold text-primary-foreground hover:bg-primary/90 whitespace-nowrap">
              Action these changes
            </button>
          )}
        </td>
      </tr>
      {open && (
        <tr className="bg-secondary/30">
          <td colSpan={COLS} className="px-3 py-3">
            <div className="grid gap-4 xl:grid-cols-2">
              <div className="space-y-1 text-sm max-w-prose">
                {r.advice.words.filter(w => !/Mix \+g .*→/.test(w)).map((w, i) => <p key={i}>{w}</p>)}
                <p className="text-xs text-muted-foreground">Mix +g today: {weight(r.mixExtraG)} a day. <Link href={`/recipes?edit=${r.recipeId}`} className="underline decoration-dotted underline-offset-2">Open the recipe</Link></p>
              </div>
              <div className="overflow-x-auto rounded-xl border bg-card"><DayTable r={r} /></div>
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

/** Confirm, then let the server change the recipe. Closable; scrolls inside. */
function ActionDialog({ recipe, weekStart, onClose }: { recipe: Recipe | null; weekStart: string; onClose: () => void }) {
  const qc = useQueryClient();
  const changes = recipe?.advice.mixChanges.filter(c => c.key) ?? [];
  const apply = useMutation({
    mutationFn: async () => {
      const res = await fetch(`${BASE}/api/filling-report/apply`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipeId: recipe!.recipeId, weekStart, changes: changes.map(c => ({ key: c.key, currentG: c.currentG, suggestedG: c.suggestedG })) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((body as { error?: string }).error ?? "Couldn't change the recipe. Nothing was changed.");
      return body as { changed: number };
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["filling-report"] }); },
  });
  const close = () => { apply.reset(); onClose(); };
  return (
    <Dialog open={recipe != null} onOpenChange={o => { if (!o) close(); }}>
      <DialogContent className="max-h-[92dvh] w-[min(92vw,32rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{apply.isSuccess ? "Recipe changed" : `Change ${recipe?.name ?? ""}?`}</DialogTitle>
          <DialogDescription>
            {apply.isSuccess
              ? `Mix +g is updated on ${apply.data.changed} line${apply.data.changed === 1 ? "" : "s"}. It applies from the next production plan's prep and mixing.`
              : "This sets Mix +g — the extra made each day — on these lines of the recipe. What goes in each calzone stays the same."}
          </DialogDescription>
        </DialogHeader>
        <div className="rounded-xl border px-3 py-2 text-sm"><ChangeList changes={changes} /></div>
        {apply.isError && <p className="rounded-xl border border-red-300 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-sm text-red-700 dark:text-red-300">{(apply.error as Error).message}</p>}
        <div className="flex justify-end gap-2">
          <button onClick={close} className="rounded-xl border px-4 h-11 text-sm font-semibold hover:bg-secondary">{apply.isSuccess ? "Done" : "Cancel"}</button>
          {!apply.isSuccess && (
            <button onClick={() => apply.mutate()} disabled={apply.isPending} className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 h-11 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-60">
              {apply.isPending ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving…</> : <><Check className="w-4 h-4" /> Change the recipe</>}
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The page: the week comes from the address, so the Monday to-do's link opens the right one. */
export default function FillingReportPage() {
  const week = new URLSearchParams(useSearch()).get("week") ?? "";
  const [, setLocation] = useLocation();
  return <div className="p-4 sm:p-6"><FillingReportView week={week} onWeek={w => setLocation(`/filling-report?week=${w}`)} /></div>;
}

/** The same report inside Reports → Leftover Filling (Graeme, 11 Dec 2026):
 *  it opens on last week and keeps its own place as the weeks are stepped. */
export function FillingReportEmbedded() {
  const [week, setWeek] = useState("");
  return (
    <div className="space-y-6">
      <FillingReportView week={week} onWeek={setWeek} heading="Weekly report" />
      <h2 className="text-lg font-bold">Leftover weighed, for the dates picked above</h2>
    </div>
  );
}

function FillingReportView({ week, onWeek, heading = "Leftover filling report" }: { week: string; onWeek: (week: string) => void; heading?: string }) {
  const [acting, setActing] = useState<Recipe | null>(null);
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
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-[14rem]">
          <h1 className="text-2xl font-bold">{heading}</h1>
          {data && <p className="text-sm text-muted-foreground">{dayLabel(data.weekStart)} to {dayLabel(data.weekEnd)} · goal: {data.targetG} g left of every recipe, every day</p>}
        </div>
        {data && (
          <div className="flex items-center gap-2">
            <button onClick={() => onWeek(shiftWeek(data.weekStart, -7))} className="inline-flex items-center gap-1 rounded-xl border px-3 h-10 text-sm font-semibold hover:bg-secondary"><ChevronLeft className="w-4 h-4" /> Week before</button>
            <button onClick={() => onWeek(shiftWeek(data.weekStart, 7))} className="inline-flex items-center gap-1 rounded-xl border px-3 h-10 text-sm font-semibold hover:bg-secondary">Week after <ChevronRight className="w-4 h-4" /></button>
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
          {data.recipes.length === 0 ? <p className="text-sm text-muted-foreground">Nothing with a filling mix was built this week.</p> : (
            <div className="overflow-x-auto rounded-2xl border bg-card">
              <table className="w-full text-sm tabular-nums">
                <thead className="bg-secondary/50 text-xs">
                  <tr>
                    <th className="px-3 py-2 text-left font-semibold">Recipe</th>
                    <th className="px-3 py-2 text-left font-semibold">Verdict</th>
                    <th className="px-3 py-2 text-right font-semibold">Leftover</th>
                    <th className="px-3 py-2 text-right font-semibold">In extras</th>
                    <th className="px-3 py-2 text-right font-semibold">Short</th>
                    <th className="px-3 py-2 text-right font-semibold">Total</th>
                    <th className="px-3 py-2 text-left font-semibold">Mix +g change (a day)</th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {data.recipes.map(r => <RecipeRows key={r.recipeId} r={r} onAction={setActing} />)}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-muted-foreground max-w-prose">
            Tap a recipe's name for the reasoning and each day. Suggestions use the last four weeks and aim for the day that three days in four beat, so one unusual day doesn't change a recipe. After a change is actioned, only days made since count towards the next suggestion.
          </p>
          <ActionDialog recipe={acting} weekStart={data.weekStart} onClose={() => setActing(null)} />
        </>
      )}
    </div>
  );
}
