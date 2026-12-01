/**
 * Month-end report on Finance → Payroll (Graeme, 1 Dec 2026): the calendar
 * month's adjustments — wages for the 25th to the month end (worked this
 * month, paid next pay period) and sales paid but not yet sent out — as their
 * own report, PDF and email, separate from the payroll report (which left
 * them out on 27 Nov). A switch sends it to the accountant on the 1st of
 * each month by itself. API: /api/payroll/month-end. Objective I.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Download, Loader2, Mail } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/switch";
import { PayrollMonthEnd, PayrollMonthEndHistory } from "@/components/payroll-month-end";
import { recentMonthEnds } from "@/lib/payroll-month-ends";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${BASE}/api/payroll/month-end${path}`, { credentials: "include", headers: { "Content-Type": "application/json" }, ...init });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${r.status}`);
  return body as T;
}

/** London today, YYYY-MM-DD. */
function londonToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

const monthName = (monthEnd: string) => new Date(`${monthEnd}T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

interface Auto { on: boolean; accountantEmail: string | null; canEdit: boolean }

export function PayrollMonthEndReport() {
  const qc = useQueryClient();
  const ends = recentMonthEnds(londonToday());
  const [monthEnd, setMonthEnd] = useState(ends[0]);
  const auto = useQuery({ queryKey: ["payroll-month-end-auto"], queryFn: () => api<Auto>("/auto") });
  const setAuto = useMutation({
    mutationFn: (on: boolean) => api<Auto>("/auto", { method: "PUT", body: JSON.stringify({ on }) }),
    onSuccess: (r) => qc.setQueryData(["payroll-month-end-auto"], r),
    onError: (e: Error) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });
  const [emails, setEmails] = useState<string | null>(null);
  const shownEmails = emails ?? auto.data?.accountantEmail ?? "";
  const emailList = shownEmails.split(/[,;\s]+/).filter(Boolean);
  const emailsOk = emailList.length > 0 && emailList.every(e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
  const [note, setNote] = useState("");
  const [withHistory, setWithHistory] = useState(false);
  const send = useMutation({
    mutationFn: () => api<{ ok: true; attached: string[] }>("/email", { method: "POST", body: JSON.stringify({ monthEnd, emails: emailList, note: note.trim() || null, includeHistory: withHistory }) }),
    onSuccess: () => { toast({ title: `Month-end report for ${monthName(monthEnd)} sent` }); void qc.invalidateQueries({ queryKey: ["payroll-sends"] }); },
    onError: (e: Error) => { toast({ title: "Didn't send", description: e.message, variant: "destructive" }); void qc.invalidateQueries({ queryKey: ["payroll-sends"] }); },
  });
  const a = auto.data;
  const autoSaving = setAuto.isPending;

  return (
    <div className="space-y-5">
      {/* Automatic send on the 1st */}
      <section className="rounded-3xl border-2 border-border bg-card p-4 space-y-2">
        <div className="flex items-center gap-3 flex-wrap">
          <CalendarClock className="w-5 h-5 text-primary" />
          <p className="font-bold text-lg flex-1 min-w-[14rem]">Send it to the accountant on the 1st of each month</p>
          <Switch checked={!!a?.on} disabled={!a?.canEdit || autoSaving} onCheckedChange={(on) => setAuto.mutate(on)} aria-label="Send the month-end report automatically" />
          <span className="text-sm font-semibold w-24">{autoSaving ? "Saving…" : a?.on ? "On" : "Off"}</span>
        </div>
        <p className="text-sm text-muted-foreground">
          {a?.on
            ? a.accountantEmail
              ? <>At 8am on the 1st, last month's report goes to <b>{a.accountantEmail}</b>. If Planday or Shopify can't be read, it tries again every hour until the 3rd. Each send shows under Sent on the payroll report.</>
              : <span className="text-amber-700 dark:text-amber-300 font-semibold">On, but there's no accountant's email set — add it on the payroll report and it will go.</span>
            : "Off — send it by hand below."}
          {a && !a.canEdit && " Only Graeme can switch this."}
        </p>
      </section>

      {/* Which month end */}
      <div className="flex flex-wrap gap-2">
        {ends.slice(0, 6).map(me => (
          <button key={me} type="button" onClick={() => setMonthEnd(me)}
            className={cn("h-11 px-4 rounded-xl border-2 font-semibold", me === monthEnd ? "border-primary bg-primary/10 text-primary" : "border-border hover:bg-secondary")}>
            {monthName(me)}
          </button>
        ))}
        <select value={ends.slice(0, 6).includes(monthEnd) ? "" : monthEnd} onChange={(e) => e.target.value && setMonthEnd(e.target.value)}
          className="h-11 px-3 rounded-xl border-2 border-border bg-background font-semibold" aria-label="An earlier month">
          <option value="">Earlier…</option>
          {ends.slice(6).map(me => <option key={me} value={me}>{monthName(me)}</option>)}
        </select>
      </div>

      <PayrollMonthEnd monthEnd={monthEnd} />

      {/* Download or send */}
      <section className="rounded-3xl border-2 border-border bg-card p-4 space-y-3">
        <p className="font-bold text-lg">Month-end report for {monthName(monthEnd)}</p>
        <div className="flex flex-wrap gap-2">
          <a href={`${BASE}/api/payroll/month-end/pdf?monthEnd=${monthEnd}${withHistory ? "&history=1" : ""}`}
            className="h-11 px-4 rounded-xl border-2 border-border font-semibold inline-flex items-center gap-2 hover:bg-secondary">
            <Download className="w-4 h-4" /> Download PDF
          </a>
        </div>
        <div className="space-y-2">
          <label className="block text-sm font-semibold">Email to</label>
          <input value={shownEmails} onChange={e => setEmails(e.target.value)} placeholder="accountant@example.com, …" className="w-full h-11 px-3 rounded-xl border-2 border-border bg-background" />
          <label className="block text-sm font-semibold">Note (optional)</label>
          <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} className="w-full px-3 py-2 rounded-xl border-2 border-border bg-background" />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={withHistory} onChange={e => setWithHistory(e.target.checked)} className="w-5 h-5" />
            Add every month end since 31 Mar 2025 (PDF appendix + spreadsheet)
          </label>
          <button type="button" disabled={!emailsOk || send.isPending} onClick={() => send.mutate()}
            className="h-12 px-5 rounded-xl bg-primary text-primary-foreground font-semibold inline-flex items-center gap-2 disabled:opacity-50">
            {send.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mail className="w-4 h-4" />} Send the month-end report
          </button>
        </div>
      </section>

      <PayrollMonthEndHistory />
    </div>
  );
}
