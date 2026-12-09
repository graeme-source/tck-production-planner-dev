/**
 * Bulk order changes — "What's been done": every run, newest first, with
 * each order it touched (Graeme, 9 Dec 2026: "record what we've done and
 * when we've done it"). Objective C.
 */
import { Loader2 } from "lucide-react";
import { shortDate, useBulkHistory } from "./api";

const when = (iso: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" }).format(new Date(iso));

export function BulkHistory() {
  const { data, isLoading, error } = useBulkHistory(true);
  if (isLoading) return <div className="flex items-center gap-2 text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>;
  if (error) return <div className="text-red-700">{(error as Error).message}</div>;
  const runs = data?.runs ?? [];
  if (runs.length === 0) return <p className="text-muted-foreground">Nothing has been done with this tool in the last 60 days.</p>;
  return (
    <div className="space-y-3">
      {runs.map(run => (
        <details key={run.runId} className="rounded-xl border-2 border-border bg-card p-4">
          <summary className="cursor-pointer">
            <span className="font-bold">
              {run.action === "email_only" ? `Emailed ${run.emailed} customer${run.emailed === 1 ? "" : "s"}` : `Moved ${run.moved} order${run.moved === 1 ? "" : "s"} to ${run.toDate ? shortDate(run.toDate) : "—"}`}
            </span>
            <span className="text-sm text-muted-foreground">
              {" "}· {when(run.at)}{run.byName ? ` · ${run.byName}` : ""}
              {run.action !== "email_only" && ` · ${run.emailed} emailed`}
              {run.skipped > 0 && ` · ${run.skipped} left alone`}
              {run.failed > 0 && <b className="text-red-700"> · {run.failed} failed</b>}
            </span>
            <div className="text-sm text-muted-foreground">Search: {run.searchSummary || "—"}{run.emailSubject ? ` · “${run.emailSubject}”` : ""}</div>
          </summary>
          <ul className="mt-3 divide-y divide-border text-sm">
            {run.orders.map(o => (
              <li key={o.id} className="py-1.5 flex flex-wrap gap-x-3">
                <a href={o.adminUrl} target="_blank" rel="noreferrer" className="font-semibold underline">{o.name}</a>
                <span className="text-muted-foreground">{o.postcode ?? ""}</span>
                <span>
                  {o.outcome === "moved" && `moved${o.fromDate ? ` from ${shortDate(o.fromDate)}` : ""}${o.emailed ? ", emailed" : o.emailError ? ` — email not sent: ${o.emailError}` : ", no email"}`}
                  {o.outcome === "emailed" && "emailed"}
                  {o.outcome === "skipped" && `left alone — ${o.detail ?? ""}`}
                  {o.outcome === "failed" && <span className="text-red-700">failed — {o.detail ?? ""}</span>}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ))}
    </div>
  );
}
