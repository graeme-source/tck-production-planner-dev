// The month-end report on its own — PDF, email, and the automatic send on the
// 1st (Graeme, 1 Dec 2026). The workings are unchanged (month-end-load.ts);
// this puts them in their own report, separate from the payroll report that
// left them out on 27 Nov. Sends are logged in payroll_report_sends, so they
// show in the page's Sent list. Objective I.
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { getMonthEnd, getMonthEndHistory } from "./month-end-load";
import { buildSection, historyPdf, labourWindowLabel, monthEndPdf, summariseMonthEnd, type MonthEndSection } from "./month-end-report";
import { groupByFinancialYear, historyCsv, previousMonthEnd, type FinancialYearGroup, type HistoryRow } from "./month-end";
import { renderMonthEndReportPdf } from "./pdf";
import { sendMonthEndEmail } from "./email";
import { getAccountantEmail } from "./starter-send";
import { londonDateString } from "../london-time";
import { monthEndDueNow } from "./month-end-auto-rules";

export const AUTO_SEND_KEY = "payroll_month_end_auto_send";
const AUTO_SENDER = "Automatic month-end send";
const PDF_PREFIX = "TCK month-end";

/** This month end plus the one before (opening, closing, movement). */
export async function monthEndSection(monthEnd: string, opts: { force?: boolean; by?: string | null } = {}): Promise<MonthEndSection> {
  const before = previousMonthEnd(monthEnd);
  // One after the other: both may read Shopify and Planday.
  const cur = await getMonthEnd(monthEnd, { force: opts.force, computedByName: opts.by ?? null });
  const prev = await getMonthEnd(before, { computedByName: opts.by ?? null }).catch(() => null);
  return buildSection(summariseMonthEnd(cur), prev ? summariseMonthEnd(prev) : null);
}

export async function monthEndHistory(): Promise<{ first: string; last: string; rows: HistoryRow[]; years: FinancialYearGroup[] }> {
  const h = await getMonthEndHistory();
  return { ...h, years: groupByFinancialYear(h.rows) };
}

/** The labour figure in a sentence for the email body — labour only, no
 *  deferred income (Graeme, 1 Dec 2026). */
export function labourEmailLines(sec: MonthEndSection): string[] {
  const l = sec.current.labour;
  if (!l) return [`Wages for the 25th to the month end couldn't be worked out: ${sec.current.labourError ?? "unknown error"}.`];
  const money = (n: number) => `£${n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const hours = Math.round(l.hours * 100) / 100;
  return [`Wages for ${labourWindowLabel(sec.current.monthEnd)}: ${money(l.pay)} (${hours} hours) — worked in ${sec.current.label}, paid in the next pay period. Details in the PDF.`];
}

const generatedAt = () => new Date().toLocaleString("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
export const monthEndPdfName = (monthEnd: string) => `${PDF_PREFIX} ${monthEnd}.pdf`;

export async function monthEndReportPdf(monthEnd: string, withHistory: boolean, opts: { force?: boolean; by?: string | null } = {}) {
  const section = await monthEndSection(monthEnd, opts);
  let history = null as ReturnType<typeof historyPdf> | null;
  let csv: { filename: string; content: Buffer } | null = null;
  if (withHistory) {
    const h = await monthEndHistory();
    history = historyPdf(h.rows, h.years);
    csv = { filename: `TCK month-end adjustments ${h.first} to ${h.last}.csv`, content: Buffer.from(historyCsv(h.rows), "utf8") };
  }
  const pdf = await renderMonthEndReportPdf({ label: section.current.label, generatedAt: generatedAt(), monthEnd: monthEndPdf(section), history });
  return { section, pdf, csv };
}

/** Build and email the month-end report, and log it either way. */
export async function sendMonthEndReport(input: {
  monthEnd: string; to: string[]; note?: string | null; includeHistory: boolean; sentByName: string; userId: number | null; force?: boolean;
}): Promise<{ ok: boolean; error: string | null; attached: string[] }> {
  let ok = false, error: string | null = null, attached: string[] = [];
  try {
    const r = await monthEndReportPdf(input.monthEnd, input.includeHistory, { force: input.force, by: input.sentByName });
    attached = [monthEndPdfName(input.monthEnd), ...(r.csv ? [r.csv.filename] : [])];
    const sent = await sendMonthEndEmail({
      to: input.to, label: r.section.current.label, pdf: r.pdf, summaryLines: labourEmailLines(r.section),
      note: input.note ?? undefined, sentByName: input.sentByName, historyCsv: r.csv,
    });
    ok = sent.ok; error = sent.error ?? null;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  const from = `${input.monthEnd.slice(0, 8)}25`;
  await db.execute(sql`
    INSERT INTO payroll_report_sends (period_from, period_to, sent_to, attachments, sent_by, sent_by_name, ok, error)
    VALUES (${from}, ${input.monthEnd}, ${`{${input.to.map(e => `"${e.replace(/"/g, "")}"`).join(",")}}`}::text[],
            ${`{${attached.map(a => `"${a.replace(/"/g, "")}"`).join(",")}}`}::text[], ${input.userId}, ${input.sentByName}, ${ok}, ${error})
  `);
  return { ok, error, attached };
}

// ── Automatic send on the 1st ──────────────────────────────────────────────

export async function getMonthEndAutoSend(): Promise<boolean> {
  const r = await db.execute<{ value: string }>(sql`SELECT value FROM app_settings WHERE key = ${AUTO_SEND_KEY}`);
  return r.rows[0]?.value === "on";
}

export async function setMonthEndAutoSend(on: boolean): Promise<void> {
  await db.execute(sql`
    INSERT INTO app_settings (key, value, updated_at) VALUES (${AUTO_SEND_KEY}, ${on ? "on" : "off"}, NOW())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
  `);
}

/** Month ends already sent successfully (by hand or automatically). */
async function sentMonthEnds(): Promise<Set<string>> {
  const r = await db.execute<{ month_end: string }>(sql`
    SELECT DISTINCT to_char(period_to, 'YYYY-MM-DD') AS month_end FROM payroll_report_sends
     WHERE ok AND EXISTS (SELECT 1 FROM unnest(attachments) a WHERE a LIKE ${`${PDF_PREFIX}%`})
  `);
  return new Set(r.rows.map(x => x.month_end));
}

/** Last time the automatic send tried a month end that hasn't gone yet, so
 *  a failure retries hourly but doesn't email the error every hour. */
async function lastAutoTry(monthEnd: string): Promise<{ at: Date; error: string | null } | null> {
  const r = await db.execute<{ sent_at: Date; error: string | null }>(sql`
    SELECT sent_at, error FROM payroll_report_sends
     WHERE sent_by_name = ${AUTO_SENDER} AND period_to = ${monthEnd} ORDER BY sent_at DESC LIMIT 1
  `);
  const row = r.rows[0];
  return row ? { at: new Date(row.sent_at), error: row.error } : null;
}

export async function runMonthEndAutoSend(now = new Date()): Promise<void> {
  if (!(await getMonthEndAutoSend())) return;
  const today = londonDateString(now);
  const hour = Number(now.toLocaleString("en-GB", { timeZone: "Europe/London", hour: "2-digit", hourCycle: "h23" }));
  const sent = await sentMonthEnds();
  const due = monthEndDueNow(today, hour, (me) => sent.has(me));
  if (!due) return;
  const tried = await lastAutoTry(due);
  if (tried && now.getTime() - tried.at.getTime() < 55 * 60_000) return;
  const to = await getAccountantEmail();
  if (!to) {
    if (!tried) await db.execute(sql`
      INSERT INTO payroll_report_sends (period_from, period_to, sent_to, attachments, sent_by, sent_by_name, ok, error)
      VALUES (${`${due.slice(0, 8)}25`}, ${due}, '{}'::text[], '{}'::text[], NULL, ${AUTO_SENDER}, false, 'Not sent: set the accountant''s email on Finance → Payroll')
    `);
    return;
  }
  const r = await sendMonthEndReport({ monthEnd: due, to: [to], includeHistory: false, sentByName: AUTO_SENDER, userId: null, force: true });
  console.log(`[payroll/month-end] automatic send for ${due}: ${r.ok ? "sent" : `failed — ${r.error}`}`);
}

const INTERVAL_MS = 15 * 60_000;
export function startMonthEndAutoSendScheduler(): void {
  const tick = () => void runMonthEndAutoSend().catch(err => console.error("[payroll/month-end] automatic send failed:", err));
  setTimeout(tick, 2 * 60_000).unref();
  setInterval(tick, INTERVAL_MS).unref();
}
