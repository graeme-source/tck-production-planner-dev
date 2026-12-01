/**
 * /api/payroll/month-end — the month-end adjustments on Finance → Payroll
 * (Graeme, 27 Oct 2026). Mounted inside routes/payroll.ts, behind its
 * Finance guard (the founder and the accountants). Objective I.
 *
 *   GET  /?from&to | ?monthEnd   the pay period's month end: deferred
 *                                income + 25th → month-end labour, with the
 *                                previous month end (opening) and movement
 *   GET  /lines.csv?monthEnd     that month end's deferred orders
 *   GET  /history                every month end from 31 Mar 2025, grouped
 *                                by financial year
 *   GET  /history.csv            the same as a CSV
 *   POST /recalculate            { monthEnd } — ignore the stored result
 *
 * Shopify and Planday are read-only here; lib/payroll/month-end*.ts does
 * the work.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { sql } from "drizzle-orm";
import * as z from "zod";
import { db } from "@workspace/db";
import { validate, validateQuery } from "../middleware/validate";
import { londonDateString } from "../lib/london-time";
import { getMonthEnd } from "../lib/payroll/month-end-load";
import {
  getMonthEndAutoSend, monthEndHistory, monthEndPdfName, monthEndReportPdf, monthEndSection, sendMonthEndReport, setMonthEndAutoSend,
} from "../lib/payroll/month-end-send";
import { getAccountantEmail } from "../lib/payroll/starter-send";
import { requireFounder } from "../middleware/founder-access";
import { isFounderEmail } from "../lib/founder-email";
import { deferredLinesCsv, historyCsv, lastDayOfMonth, monthEndInPeriod, shortDay } from "../lib/payroll/month-end";
import { payPeriodFor, previousPayPeriods } from "../lib/payroll/period";

const router: IRouter = Router();
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const MONTH_END = DATE.refine(d => lastDayOfMonth(d) === d, "Not the last day of a month");

/** The month end inside a pay period; the default period is the one that
 *  has just ended, as on the report. */
export function monthEndForPeriod(from?: string, to?: string): string {
  const p = from && to ? { from, to } : previousPayPeriods(londonDateString(), 1)[0] ?? payPeriodFor(londonDateString());
  const me = monthEndInPeriod(p.from, p.to);
  if (!me) throw new Error(`${p.from} to ${p.to} holds no month end.`);
  return me;
}

async function userName(req: Request): Promise<string | null> {
  const r = await db.execute<{ name: string }>(sql`SELECT name FROM app_users WHERE id = ${req.session.userId ?? 0}`);
  return r.rows[0]?.name ?? null;
}

const sectionQuery = z.object({ from: DATE.optional(), to: DATE.optional(), monthEnd: MONTH_END.optional() });

router.get("/", validateQuery(sectionQuery), async (_req: Request, res: Response) => {
  const q = res.locals["query"] as z.infer<typeof sectionQuery>;
  try {
    const me = q.monthEnd ?? monthEndForPeriod(q.from, q.to);
    res.json(await monthEndSection(me));
  } catch (err) {
    console.error("[payroll/month-end] failed:", err);
    res.status(502).json({ error: "Couldn't work out the month-end adjustments — try again" });
  }
});

const monthEndQuery = z.object({ monthEnd: MONTH_END });

router.get("/lines.csv", validateQuery(monthEndQuery), async (_req: Request, res: Response) => {
  const q = res.locals["query"] as z.infer<typeof monthEndQuery>;
  try {
    const r = await getMonthEnd(q.monthEnd);
    if (!r.deferred) { res.status(502).json({ error: r.deferredError ?? "No deferred income for that month end" }); return; }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="TCK deferred orders at ${q.monthEnd}.csv"`);
    res.send(deferredLinesCsv(r.deferred));
  } catch (err) {
    console.error("[payroll/month-end] lines csv failed:", err);
    res.status(502).json({ error: "Couldn't make the CSV — try again" });
  }
});

router.get("/history", async (_req: Request, res: Response) => {
  try {
    res.json(await monthEndHistory());
  } catch (err) {
    console.error("[payroll/month-end] history failed:", err);
    res.status(502).json({ error: "Couldn't work out the month-end history — try again" });
  }
});

router.get("/history.csv", async (_req: Request, res: Response) => {
  try {
    const h = await monthEndHistory();
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="TCK month-end adjustments ${h.first} to ${h.last}.csv"`);
    res.send(historyCsv(h.rows));
  } catch (err) {
    console.error("[payroll/month-end] history csv failed:", err);
    res.status(502).json({ error: "Couldn't make the CSV — try again" });
  }
});

const recalcBody = z.object({ monthEnd: MONTH_END });

router.post("/recalculate", validate(recalcBody), async (req: Request, res: Response) => {
  const b = req.body as z.infer<typeof recalcBody>;
  try {
    res.json(await monthEndSection(b.monthEnd, { force: true, by: await userName(req) }));
  } catch (err) {
    console.error("[payroll/month-end] recalculate failed:", err);
    res.status(502).json({ error: `Couldn't recalculate ${shortDay(b.monthEnd)} — try again` });
  }
});

// ── The month-end report on its own (Graeme, 1 Dec 2026) ───────────────────
// Its own PDF and email (the payroll report leaves it out since 27 Nov), and
// an automatic send to the accountant on the 1st (lib/payroll/month-end-send.ts).

const reportQuery = z.object({ monthEnd: MONTH_END, history: z.enum(["1"]).optional() });

router.get("/pdf", validateQuery(reportQuery), async (_req: Request, res: Response) => {
  const q = res.locals["query"] as z.infer<typeof reportQuery>;
  try {
    const r = await monthEndReportPdf(q.monthEnd, q.history === "1");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${monthEndPdfName(q.monthEnd)}"`);
    res.send(r.pdf);
  } catch (err) {
    console.error("[payroll/month-end] pdf failed:", err);
    res.status(502).json({ error: "Couldn't make the PDF — try again" });
  }
});

const sendBody = z.object({
  monthEnd: MONTH_END,
  emails: z.array(z.string().trim().email()).min(1).max(10),
  note: z.string().trim().max(1000).nullish(),
  includeHistory: z.boolean().default(false),
});

router.post("/email", validate(sendBody), async (req: Request, res: Response) => {
  const b = req.body as z.infer<typeof sendBody>;
  const r = await sendMonthEndReport({
    monthEnd: b.monthEnd, to: b.emails, note: b.note, includeHistory: b.includeHistory,
    sentByName: (await userName(req)) ?? "TCK", userId: req.session.userId ?? null,
  });
  if (!r.ok) { res.status(502).json({ error: r.error ?? "Couldn't send the email" }); return; }
  res.json({ ok: true, attached: r.attached });
});

async function canEditAuto(req: Request): Promise<boolean> {
  const r = await db.execute<{ addr: string }>(sql`SELECT email AS addr FROM app_users WHERE id = ${req.session.userId ?? 0}`);
  return isFounderEmail(r.rows[0]?.addr ?? "");
}

async function autoState(canEdit: boolean) {
  return { on: await getMonthEndAutoSend(), accountantEmail: await getAccountantEmail(), canEdit };
}

router.get("/auto", async (req: Request, res: Response) => {
  res.json(await autoState(await canEditAuto(req)));
});

const autoBody = z.object({ on: z.boolean() });

router.put("/auto", requireFounder, validate(autoBody), async (req: Request, res: Response) => {
  await setMonthEndAutoSend((req.body as z.infer<typeof autoBody>).on);
  res.json(await autoState(true));
});

export default router;
