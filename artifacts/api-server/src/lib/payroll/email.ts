// Sends the monthly payroll report (objective B) through the app's normal
// mailer (lib/email.ts sendEmail → Resend, which is the only provider that
// carries attachments). Message building is a pure helper so it can be
// tested without sending anything.

import { sendEmail, FROM_EMAIL, type EmailPayload } from "../email";
import { shouldSkipSideEffect, logSkippedSideEffect } from "../app-env";

export interface PayrollEmailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

export interface PayrollEmailInput {
  to: string[];
  periodLabel: string;
  pdf: Buffer;
  attachments: PayrollEmailAttachment[];
  note?: string;
  sentByName: string;
  /** Hourly rate changes this period — shown in bold near the top so the
   *  accountant doesn't miss them (Graeme, 2026-11-27). */
  rateChanges?: Array<{ name: string; previousRate: number; newRate: number; effectiveFrom: string }>;
  /** Month-end adjustment lines for the body (month-end-report.ts). */
  monthEndLines?: string[];
  /** The month-end history as a CSV — only when the sender ticks it. */
  historyCsv?: { filename: string; content: Buffer } | null;
}

const escapeHtml = (t: string) =>
  t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const money = (n: number) => `£${n.toFixed(2)}`;
/** "2026-11-03" → "Tue 3 Nov 2026" */
const emailDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).replace(",", "");

/** One line per change: "Sam Smith: £12.21 → £12.71 an hour, from Tue 3 Nov 2026". */
export function rateChangeLines(changes: NonNullable<PayrollEmailInput["rateChanges"]>): string[] {
  return changes.map(c => `${c.name}: ${money(c.previousRate)} → ${money(c.newRate)} an hour, from ${emailDay(c.effectiveFrom)}`);
}

/** "October 2026" → "tck-payroll-october-2026.pdf" */
export function payrollPdfFilename(periodLabel: string): string {
  const slug = periodLabel.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `tck-payroll-${slug || "report"}.pdf`;
}

/** Pure: the full message, ready for sendEmail. The first address is the
 *  main recipient, the rest are copied (sendEmail takes one `to`). */
export function buildPayrollEmail(input: PayrollEmailInput): EmailPayload {
  const recipients = [...new Set(input.to.map(a => a.trim()).filter(Boolean))];
  if (recipients.length === 0) throw new Error("No recipients for the payroll email");

  const subject = `TCK payroll report — ${input.periodLabel}`;
  const note = input.note?.trim();
  const extras = input.attachments.length;

  const rates = rateChangeLines(input.rateChanges ?? []);
  const rateHeading = `Pay rate change${rates.length === 1 ? "" : "s"} this period — please update ${rates.length === 1 ? "this rate" : "these rates"}:`;
  const bold = new Set(rates.length ? [rateHeading, ...rates] : []);

  const lines = [
    "Hello,",
    "",
    `Attached is The Calzone Kitchen payroll report for ${input.periodLabel}` +
      (extras ? `, plus ${extras} starter form${extras === 1 ? "" : "s"}.` : "."),
    ...(rates.length ? ["", rateHeading, ...rates] : []),
    ...(input.monthEndLines?.length ? ["", ...input.monthEndLines] : []),
    ...(note ? ["", note] : []),
    "",
    "Thanks,",
    input.sentByName,
    "The Calzone Kitchen",
  ];
  const text = lines.join("\n");
  const html = lines.map(l => (l === "" ? "<br>"
    : bold.has(l) ? `<p style="margin:0"><strong>${escapeHtml(l)}</strong></p>`
    : `<p style="margin:0">${escapeHtml(l)}</p>`)).join("\n");

  return {
    to: recipients[0]!,
    ...(recipients.length > 1 ? { cc: recipients.slice(1) } : {}),
    fromName: "The Calzone Kitchen",
    fromEmail: FROM_EMAIL,
    subject,
    text,
    html,
    attachments: [
      { filename: payrollPdfFilename(input.periodLabel), content: input.pdf.toString("base64"), contentType: "application/pdf" },
      ...input.attachments.map(a => ({
        filename: a.filename,
        content: a.content.toString("base64"),
        contentType: a.contentType,
      })),
      ...(input.historyCsv ? [{ filename: input.historyCsv.filename, content: input.historyCsv.content.toString("base64"), contentType: "text/csv" }] : []),
    ],
  };
}

export async function sendPayrollEmail(input: PayrollEmailInput): Promise<{ ok: boolean; error?: string }> {
  let payload: EmailPayload;
  try {
    payload = buildPayrollEmail(input);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  return deliverWithAttachments(payload, "sendPayrollEmail", "the payroll report");
}

/** Send a payroll email that carries attachments — the monthly report and
 *  the new-starter paperwork (starter-send.ts) both go through here, so the
 *  environment switch and the Resend check live in one place. */
export async function deliverWithAttachments(payload: EmailPayload, operation: string, what: string): Promise<{ ok: boolean; error?: string }> {
  if (shouldSkipSideEffect()) {
    logSkippedSideEffect(operation, { to: payload.to, cc: payload.cc, subject: payload.subject });
    return { ok: false, error: `Outbound email is switched off in this environment — ${what} was not sent.` };
  }
  // Attachments only travel via Resend; without it sendEmail would just log.
  if (!process.env["RESEND_API_KEY"]) {
    return { ok: false, error: `No email provider configured (RESEND_API_KEY) — ${what} was not sent.` };
  }

  try {
    await sendEmail(payload);
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[payroll-email] ${operation} failed:`, message);
    return { ok: false, error: message };
  }
}

// ── The month-end report on its own (Graeme, 1 Dec 2026) ───────────────────

export interface MonthEndEmailInput {
  to: string[];
  /** "November 2026" */
  label: string;
  pdf: Buffer;
  /** monthEndEmailLines() — the two figures in a sentence. */
  summaryLines: string[];
  note?: string;
  sentByName: string;
  historyCsv?: { filename: string; content: Buffer } | null;
}

/** "November 2026" → "tck-month-end-november-2026.pdf" */
export function monthEndPdfFilename(label: string): string {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `tck-month-end-${slug || "report"}.pdf`;
}

/** Pure: the month-end report email, ready for sendEmail. */
export function buildMonthEndEmail(input: MonthEndEmailInput): EmailPayload {
  const recipients = [...new Set(input.to.map(a => a.trim()).filter(Boolean))];
  if (recipients.length === 0) throw new Error("No recipients for the month-end email");
  const note = input.note?.trim();
  const lines = [
    "Hello,",
    "",
    `Attached is The Calzone Kitchen month-end report for ${input.label}: wages for the 25th to the month end, and sales paid but not yet sent out at the month end.`,
    ...(input.summaryLines.length ? ["", ...input.summaryLines] : []),
    ...(note ? ["", note] : []),
    "",
    "Thanks,",
    input.sentByName,
    "The Calzone Kitchen",
  ];
  return {
    to: recipients[0]!,
    ...(recipients.length > 1 ? { cc: recipients.slice(1) } : {}),
    fromName: "The Calzone Kitchen",
    fromEmail: FROM_EMAIL,
    subject: `TCK month-end report — ${input.label}`,
    text: lines.join("\n"),
    html: lines.map(l => (l === "" ? "<br>" : `<p style="margin:0">${escapeHtml(l)}</p>`)).join("\n"),
    attachments: [
      { filename: monthEndPdfFilename(input.label), content: input.pdf.toString("base64"), contentType: "application/pdf" },
      ...(input.historyCsv ? [{ filename: input.historyCsv.filename, content: input.historyCsv.content.toString("base64"), contentType: "text/csv" }] : []),
    ],
  };
}

export async function sendMonthEndEmail(input: MonthEndEmailInput): Promise<{ ok: boolean; error?: string }> {
  let payload: EmailPayload;
  try {
    payload = buildMonthEndEmail(input);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  return deliverWithAttachments(payload, "sendMonthEndEmail", "the month-end report");
}
