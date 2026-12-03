/**
 * Finish times — the morning's estimate against the actual finish
 * (Analytics → KPIs → Finish times; Graeme, 3 Dec 2026; Objective G). One
 * row a day, one group of columns a station, and each station's average
 * over the range on top — the figure to correct a standard by when it stays
 * one side of zero. Record and sums: GET /api/finish-times/record. Words:
 * lib/finish-times-report.ts. Managers and admins.
 */
import { Fragment } from "react";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  RECORD_STATIONS, RECORD_STATION_NAMES, clockOrDash, differenceTone, differenceWords, summaryDetail, summaryHeadline,
  type DifferenceTone, type FinishTimeReport,
} from "@/lib/finish-times-report";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

const TONE: Record<DifferenceTone, string> = {
  later: "text-amber-700 dark:text-amber-400",
  earlier: "text-emerald-700 dark:text-emerald-400",
  "on-time": "text-foreground",
  none: "text-muted-foreground",
};

export function FinishTimesReport({ from, to }: { from: string; to: string }) {
  const { data, isLoading, error } = useQuery<FinishTimeReport>({
    queryKey: ["finish-times-record", from, to],
    enabled: !!from && !!to,
    staleTime: 60_000,
    placeholderData: prev => prev,
    queryFn: async ({ signal }) => {
      const r = await fetch(`${BASE}/api/finish-times/record?from=${from}&to=${to}`, { credentials: "include", signal });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((d as { error?: string }).error || "Couldn't load the finish times record.");
      return d as FinishTimeReport;
    },
  });

  if (isLoading) {
    return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>;
  }
  if (error || !data) {
    return <div className="rounded-2xl border border-dashed border-border p-8 text-center text-muted-foreground">{error instanceof Error ? error.message : "Couldn't load the finish times record."}</div>;
  }
  if (data.days.length === 0) {
    return <div className="rounded-2xl border border-dashed border-border p-8 text-center text-muted-foreground">No finish times were kept in these dates. Each morning's estimates are kept from 3 Dec 2026.</div>;
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-4 grid-cols-2 xl:grid-cols-4">
        {RECORD_STATIONS.map(s => {
          const sum = data.summary[s];
          return (
            <div key={s} className="rounded-2xl border border-border bg-card p-4">
              <p className="text-sm text-muted-foreground font-medium">{RECORD_STATION_NAMES[s]}</p>
              <p className={cn("text-xl font-bold mt-1 leading-tight", TONE[differenceTone(sum.averageDifference)])}>{summaryHeadline(sum)}</p>
              {summaryDetail(sum) && <p className="text-xs text-muted-foreground mt-1">{summaryDetail(sum)}</p>}
            </div>
          );
        })}
      </div>

      <div className="rounded-2xl border border-border bg-card overflow-x-auto">
        <table className="w-full text-sm whitespace-nowrap">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th className="text-left px-4 py-2.5 font-medium" rowSpan={2}>Day</th>
              {RECORD_STATIONS.map(s => (
                <th key={s} colSpan={3} className="text-center px-3 pt-2.5 pb-1 font-semibold text-foreground border-l border-border">{RECORD_STATION_NAMES[s]}</th>
              ))}
            </tr>
            <tr className="border-b border-border text-xs text-muted-foreground">
              {RECORD_STATIONS.map(s => (
                <Fragment key={s}>
                  <th className="text-right pl-3 pr-2 pb-2 font-medium border-l border-border">Estimate</th>
                  <th className="text-right px-2 pb-2 font-medium">Actual</th>
                  <th className="text-right pl-2 pr-3 pb-2 font-medium">Difference</th>
                </Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.days.map(d => (
              <tr key={d.date} className="border-b border-border last:border-0">
                <td className="px-4 py-2.5 font-medium">
                  {format(parseISO(d.date), "EEE d MMM")}
                  {d.today && <span className="ml-2 text-xs font-normal text-muted-foreground">today, so far</span>}
                </td>
                {RECORD_STATIONS.map(s => {
                  const st = d.stations[s];
                  return (
                    <Fragment key={s}>
                      <td className="pl-3 pr-2 py-2.5 text-right tabular-nums border-l border-border">{clockOrDash(st?.estimateMinutes)}</td>
                      <td className="px-2 py-2.5 text-right tabular-nums">{clockOrDash(st?.actualMinutes)}</td>
                      <td className={cn("pl-2 pr-3 py-2.5 text-right tabular-nums font-medium", TONE[differenceTone(st?.differenceMinutes)])}>{differenceWords(st?.differenceMinutes)}</td>
                    </Fragment>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="text-xs text-muted-foreground">
        Estimate: the whole day at the standard rate from the start time, kept each morning. Actual: the station's last tap. Clean-down comes after both.
      </p>
    </div>
  );
}
