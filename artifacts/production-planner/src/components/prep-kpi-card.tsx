/**
 * The prep KPI (Graeme, 1 Dec 2026). Objectives C and E.
 *
 * One % for the prep team's day: the STANDARD time for everything they
 * prepped (learned from the silent open → tick timing: set-up + minutes per
 * kg for each item), against every paid hour on the Planday Prep + Mixing
 * Prep shifts. 100% = a typical day. Prep done by people from other stations
 * is shown as help, not scored; a day where most of the prep was help isn't
 * scored. Server: GET /api/prep-kpi (services/prep-kpi.ts, lib/prep-kpi.ts).
 *
 *   PrepKpiCard    Analytics → Production KPIs
 *   PrepScoreLive  the prep screens — today so far, with a lean nudge
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { ChefHat, Loader2, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import { BAND_BG, type Band } from "@/components/room-kpi-card";
import { KpiTrendChart } from "@/components/kpis/kpi-trend-chart";
import { toast } from "@/hooks/use-toast";

const BASE = import.meta.env.BASE_URL?.replace(/\/$/, "") ?? "";
const KEY = ["prep-kpi"] as const;

export interface PrepKpiDay {
  date: string;
  preps: number;
  fallbackPreps: number;
  earnedHours: number;
  paidHours: number;
  people: number;
  pending: boolean;
  helpPreps: number;
  helpHours: number;
  noScoreReason?: "mostly_help" | "no_shift" | null;
  score: number | null;
  band: Band;
  live?: boolean;
}

interface PrepKpiResponse {
  days: PrepKpiDay[];
  today: PrepKpiDay | null;
  standards: Array<{ itemKey: string; name: string; standard: string; sessions: number; kind: string }>;
  positions: string[];
  standardRatio: number | null;
  setOn: string;
  fallbackMinutes: number;
  canEdit: boolean;
}

const day = (d: string) => format(parseISO(d), "EEE d MMM");
const h = (n: number) => `${n.toFixed(1)} h`;

function noScoreText(d: PrepKpiDay): string {
  if (d.noScoreReason === "mostly_help") return "Not scored — most of the prep was done by other stations";
  if (d.noScoreReason === "no_shift") return "Not scored — nobody on a prep shift";
  return "";
}

function workLine(d: PrepKpiDay): string {
  const help = d.helpPreps > 0 ? ` · ${d.helpPreps} helped by other stations (${h(d.helpHours)})` : "";
  return `${d.preps} preps worth ${h(d.earnedHours)} · ${h(d.paidHours)} paid${d.people ? `, ${d.people} ${d.people === 1 ? "person" : "people"}` : ""}${help}`;
}

export function usePrepKpi() {
  return useQuery<PrepKpiResponse>({
    queryKey: KEY,
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/prep-kpi`, { credentials: "include" });
      if (!res.ok) throw new Error("Couldn't load the prep score");
      return res.json();
    },
    staleTime: 5 * 60_000,
  });
}

export function PrepKpiCard() {
  const qc = useQueryClient();
  const { data, isLoading, isError } = usePrepKpi();
  const recal = useMutation({
    mutationFn: async () => {
      const res = await fetch(`${BASE}/api/prep-kpi/recalibrate`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: "{}" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Couldn't reset");
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: KEY }); toast({ title: "Prep standards and 100% reset from the timing so far" }); },
    onError: (e: Error) => toast({ title: "Not reset", description: e.message, variant: "destructive" }),
  });
  const latest = data?.today?.score != null ? data.today : data?.days.find(d => d.score != null) ?? null;

  return (
    <section className="rounded-3xl border-2 border-border bg-card p-5 lg:p-6 space-y-4 shadow-sm md:col-span-2 2xl:col-span-3">
      <div className="flex items-start gap-3">
        <span className="w-12 h-12 rounded-2xl bg-[#7cb342]/15 text-[#558b2f] flex items-center justify-center shrink-0"><ChefHat className="w-6 h-6" /></span>
        <div className="min-w-0 flex-1">
          <h2 className="text-2xl font-display font-extrabold">Prep</h2>
          <p className="text-muted-foreground">Everything the prep team prepped, at its standard time, against every paid hour on the {data?.positions.join(" and ") ?? "Prep and Mixing Prep"} shifts. 100% = a typical day.</p>
        </div>
      </div>

      {isLoading ? (
        <p className="text-muted-foreground flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Working out the prep score…</p>
      ) : isError || !data ? (
        <p className="text-muted-foreground">Couldn't load the prep score.</p>
      ) : (
        <>
          {latest && (
            <div className="flex flex-wrap items-stretch gap-4">
              <div className={cn("rounded-2xl px-6 py-4 min-w-[10rem] text-center flex flex-col justify-center", BAND_BG[latest.band])}>
                <span className="text-sm font-semibold opacity-90">{latest.live ? "Today so far" : day(latest.date)}</span>
                <span className="text-5xl font-display font-extrabold tabular-nums leading-tight">{latest.score != null ? `${latest.score}%` : "—"}</span>
              </div>
              <div className="flex-1 min-w-[16rem] space-y-1.5 text-base">
                <p className="font-semibold">{workLine(latest)}</p>
                <p className="text-sm text-muted-foreground">
                  Each item's standard is learned from the timing (opened → ticked, breaks and pauses taken out): a few minutes to get going plus minutes per kg, so small jobs aren't judged per kg.
                  {latest.pending ? " Hours are an estimate until Planday approves the shifts." : ""}
                  {` Standards and 100% set ${day(data.setOn)}.`}
                </p>
              </div>
            </div>
          )}

          <KpiTrendChart
            rows={data.days.filter(d => d.score != null).map(d => ({ date: d.date, value: d.score, note: workLine(d) }))}
            unit="% of a typical day" format={n => `${Number.isInteger(n) ? n : n.toFixed(1)}%`}
            bands={{ stretch: 110, standard: 100, close: 90 }} bandLabels={{ standard: "Typical day" }}
          />

          <details className="group rounded-2xl border border-border">
            <summary className="cursor-pointer px-4 py-3 font-semibold">Day by day, newest first</summary>
            <div className="divide-y divide-border border-t border-border">
              {data.days.map(d => (
                <div key={d.date} className="flex items-center gap-3 px-4 py-2">
                  <span className={cn("rounded-lg px-2.5 py-1 font-display font-extrabold tabular-nums min-w-[4rem] text-center", BAND_BG[d.band])}>
                    {d.score != null ? `${d.score}%` : "—"}
                  </span>
                  <div className="min-w-0">
                    <p className="font-semibold">{day(d.date)}{d.pending ? " · estimate until Planday approves the shifts" : ""}</p>
                    <p className="text-sm text-muted-foreground">{d.score == null && d.noScoreReason ? `${noScoreText(d)} · ` : ""}{workLine(d)}</p>
                  </div>
                </div>
              ))}
            </div>
          </details>

          <details className="group rounded-2xl border border-border">
            <summary className="cursor-pointer px-4 py-3 font-semibold">The standard for each item ({data.standards.length})</summary>
            <div className="border-t border-border px-4 py-3 space-y-1">
              <p className="text-sm text-muted-foreground pb-2">An item never timed counts as a typical prep ({data.fallbackMinutes.toFixed(1)} min).</p>
              <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-x-6 gap-y-1">
                {data.standards.map(s => (
                  <p key={s.itemKey} className="text-sm flex justify-between gap-3">
                    <span className="font-medium truncate">{s.name}</span>
                    <span className="tabular-nums text-muted-foreground whitespace-nowrap">{s.standard} <span className="text-xs">({s.sessions})</span></span>
                  </p>
                ))}
              </div>
            </div>
          </details>

          {data.canEdit && (
            <div className="flex justify-end">
              <button
                type="button" onClick={() => recal.mutate()} disabled={recal.isPending}
                className="inline-flex items-center gap-2 min-h-[44px] px-4 rounded-xl border-2 border-border font-semibold hover:bg-secondary/50 disabled:opacity-50"
              >
                {recal.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
                Reset standards and 100% from the timing so far
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** Same rotating lean nudge as the other stations: remove waste, never "go faster". */
function leanNudge(): string {
  const messages = [
    "Lean thinking: have the next item's tubs, knife and scales out before you finish this one.",
    "Don't speed up — remove waste. What's one walk to the fridge you could cut?",
    "Open the item before you start and tick it when you finish — that's how your time is counted.",
    "Had to stop? That's not lost pace, it's a problem worth flagging — drop it in Quick Idea.",
  ];
  return messages[new Date().getHours() % messages.length];
}

/** The prep team's score today so far, for the prep screens. */
export function PrepScoreLive({ className }: { className?: string }) {
  const { data, isError } = useQuery<PrepKpiDay | null>({
    queryKey: ["prep-kpi", "today"],
    queryFn: async () => {
      const res = await fetch(`${BASE}/api/prep-kpi/today`, { credentials: "include" });
      if (!res.ok) throw new Error("Couldn't load the prep score");
      return ((await res.json()) as { today: PrepKpiDay | null }).today;
    },
    refetchInterval: 3 * 60_000,
    staleTime: 60_000,
  });
  const band: Band = data?.band ?? "neutral";
  return (
    <div className={cn("rounded-xl px-4 py-2.5 flex flex-col sm:flex-row sm:items-center gap-x-4 gap-y-1", BAND_BG[band], className)}
      aria-label={data?.score != null ? `Prep ${data.score}% of a typical day` : "Prep score not available yet"}>
      <div className="flex items-baseline gap-2">
        <span className="text-3xl font-extrabold tabular-nums leading-none">{data?.score != null ? `${data.score}%` : "—"}</span>
        <span className="text-sm font-semibold uppercase tracking-wide">Prep today</span>
      </div>
      <span className="text-sm opacity-90 leading-snug flex-1 min-w-0">
        {data
          ? data.score != null
            ? `${data.preps} preps worth ${h(data.earnedHours)} · ${h(data.paidHours)} on shift so far${data.pending ? " (estimate)" : ""}`
            : noScoreText(data) || "Working it out…"
          : isError ? "Couldn't reach Planday just now" : data === null ? "No prep shift yet today" : "Working it out…"}
        <span className="block text-xs italic opacity-90">{leanNudge()}</span>
      </span>
    </div>
  );
}
