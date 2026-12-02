/**
 * The Business → Investor report (Graeme, 2 Dec 2026): the quarterly report
 * to the crowdfunding investors, built from the Planner's numbers in the
 * design of his InDesign reports, edited page by page with a live preview,
 * then sent through Klaviyo like "Investor Report July 26". Founder only.
 *
 *   GET    /                    reports, and the period the next one should cover
 *   POST   /                    start one (pages from the last report, numbers read)
 *   GET    /:id                 one report with its numbers, highlights and checks
 *   PATCH  /:id                 autosave (pages, notes, period) — version-checked
 *   POST   /:id/refresh         read the numbers again
 *   POST   /:id/preview         the draft PDF + pages that run over + checks
 *   POST   /:id/suggest         AI: what to include/leave out, a draft per page
 *   POST   /:id/finalise        the final PDF, frozen with its numbers, and its link
 *   POST   /:id/reopen          back to draft (not once sent)
 *   GET    /:id/pdf             the final PDF
 *   POST   /:id/klaviyo         a DRAFT campaign in Klaviyo — Graeme sends it there
 *   POST   /:id/klaviyo/check   has Klaviyo sent it yet?
 *   GET    /photos              photos uploaded for covers and final notes
 *   POST   /photos              upload one (JPEG/PNG; the page converts others)
 *   GET    /photos/:id          one photo
 *   DELETE /:id                 a draft that's no longer wanted
 *
 * The investors' download link is public: routes/public-investor-report.ts.
 * Objective I.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import multer from "multer";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  BACKGROUNDS, STAT_KEYS, highlights, isMonthKey, monthsBetween, nextReportPeriod, periodFinished, LAST_MONTH_REPORTED_BEFORE_PLANNER, nextReportSections, firstReportSections,
  periodLabel, reportNumbers, reportProblems, sectionText, sectionTitle, suggestedTiles,
  type Period, type ReportFacts, type Section,
} from "@workspace/investor-report";
import { requireFounder } from "../middleware/founder-access";
import { rawBody, validate } from "../middleware/validate";
import { loadReportFacts } from "../lib/investor-report-facts";
import { renderInvestorReport, reportFileName, type PhotoSource } from "../pdf/investor-report-pdf";
import { suggestForReport, type Suggestions } from "../lib/investor-report-ai";
import { isClaudeConfigured } from "../lib/ai/claude";
import { londonDateString } from "../lib/london-time";
import { assignTemplateToMessage, createCampaignForAudience, createEmailTemplate, getSurveysKlaviyoKey, klaviyoFetch } from "../lib/klaviyo";
import { investorEmailHtml, INVESTOR_EMAIL } from "../lib/investor-report-email";

const router: IRouter = Router();
router.use(requireFounder);

// ── Shapes ──────────────────────────────────────────────────────────────────

const Bg = z.enum(BACKGROUNDS);
const base = { id: z.string().min(1).max(60), include: z.boolean(), carriedOver: z.boolean().optional() };
const words = z.string().max(20_000);
const line = z.string().max(300);
const SectionSchema = z.discriminatedUnion("kind", [
  z.object({ ...base, kind: z.literal("cover"), title: line, photoId: z.number().int().nullable() }),
  z.object({ ...base, kind: z.literal("letter"), heading: line, greeting: line, body: words, signOff: line, name: line, role: line, signature: z.boolean() }),
  z.object({ ...base, kind: z.literal("pnl"), range: z.enum(["period", "year"]), showTotal: z.boolean(), sideHeading: line, sideBody: words }),
  z.object({ ...base, kind: z.literal("stats"), heading: line, body: words, tiles: z.array(z.enum(STAT_KEYS)).max(4), compareTo: z.enum(["previous", "last_year"]), background: Bg, bgPhotoId: z.number().int().nullable().optional() }),
  z.object({ ...base, kind: z.literal("text"), layout: z.enum(["panel", "tab"]), background: Bg, panels: z.array(z.object({ heading: line, body: words })).min(1).max(2), bgPhotoId: z.number().int().nullable().optional() }),
  z.object({ ...base, kind: z.literal("final_note"), heading: line, body: words, photoId: z.number().int().nullable() }),
  z.object({ ...base, kind: z.literal("contact"), lead: words, name: line, email: line, website: line }),
]);
const Month = z.string().refine(isMonthKey, "YYYY-MM");

const CreateBody = z.object({ from: Month, to: Month });
const PatchBody = z.object({
  version: z.number().int(),
  sections: z.array(z.unknown()).max(30).optional(),
  notes: z.string().max(20_000).optional(),
  dismissed: z.array(z.string().max(100)).max(200).optional(),
  from: Month.optional(),
  to: Month.optional(),
});
const SuggestBody = z.object({ notes: z.string().max(20_000).optional() });

// ── Rows ────────────────────────────────────────────────────────────────────

interface Row {
  [k: string]: unknown;
  id: number;
  period_from: string;
  period_to: string;
  status: "draft" | "final" | "sent";
  sections: Section[];
  facts: ReportFacts | null;
  notes: string;
  suggestions: Suggestions | null;
  dismissed: string[];
  pdf_made_at: string | null;
  public_token: string | null;
  klaviyo_campaign_id: string | null;
  klaviyo_status: string | null;
  sent_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  has_pdf: boolean;
}

async function load(id: number): Promise<Row | null> {
  const r = await db.execute<Row>(sql`
    SELECT id, period_from, period_to, status, sections, facts, notes, suggestions, dismissed, pdf_made_at, public_token,
           klaviyo_campaign_id, klaviyo_status, sent_at, version, created_at, updated_at, (pdf IS NOT NULL) AS has_pdf
      FROM investor_reports WHERE id = ${id}`);
  return r.rows[0] ?? null;
}

const periodOf = (r: Pick<Row, "period_from" | "period_to">): Period => ({ from: r.period_from, to: r.period_to });

function publicUrl(token: string | null, p: Period): string | null {
  if (!token) return null;
  const origin = (process.env["APP_URL"] ?? "").replace(/\/$/, "");
  return `${origin}/api/public/investor-report/${token}/${encodeURIComponent(reportFileName(p).replace(/ /g, "-"))}`;
}

function present(r: Row, overflow: Array<{ sectionId: string; pages: number }> = []) {
  const p = periodOf(r);
  const numbers = r.facts ? reportNumbers(r.facts, p) : null;
  return {
    id: r.id,
    period: p,
    label: periodLabel(p.from, p.to),
    status: r.status,
    sections: r.sections,
    notes: r.notes,
    suggestions: r.suggestions,
    dismissed: r.dismissed,
    version: r.version,
    updatedAt: r.updated_at,
    numbersReadAt: r.facts?.readAt ?? null,
    numbers,
    highlights: numbers ? highlights(numbers, p) : [],
    suggestedTiles: numbers ? suggestedTiles(numbers, p) : [],
    problems: reportProblems({ sections: r.sections, period: p, today: londonDateString(), numbers, overflow }),
    pdfMadeAt: r.pdf_made_at,
    hasPdf: r.has_pdf,
    publicUrl: publicUrl(r.public_token, p),
    fileName: reportFileName(p),
    klaviyo: r.klaviyo_campaign_id ? { campaignId: r.klaviyo_campaign_id, status: r.klaviyo_status, url: `https://www.klaviyo.com/campaign/${r.klaviyo_campaign_id}/wizard` } : null,
    sentAt: r.sent_at,
    aiAvailable: isClaudeConfigured(),
  };
}

const idOf = (req: Request) => Number(req.params["id"]);

async function photosFor(sections: readonly Section[]): Promise<Map<number, PhotoSource>> {
  const ids = sections.flatMap(s => (s.kind === "cover" || s.kind === "final_note") && s.photoId != null ? [s.photoId]
    : (s.kind === "stats" || s.kind === "text") && s.bgPhotoId != null ? [s.bgPhotoId] : []);
  const out = new Map<number, PhotoSource>();
  if (ids.length === 0) return out;
  const r = await db.execute<{ id: number; mime: string; data: Buffer }>(sql`
    SELECT id, mime, data FROM investor_report_photos WHERE id IN (${sql.join(ids.map(i => sql`${i}`), sql`, `)})`);
  for (const row of r.rows) out.set(row.id, { data: Buffer.from(row.data), format: row.mime === "image/png" ? "png" : "jpg" });
  return out;
}

async function readFacts(p: Period): Promise<{ facts: ReportFacts | null; error: string | null }> {
  try {
    return { facts: await loadReportFacts(p), error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[investor-report] reading the numbers failed:", msg);
    return { facts: null, error: `The numbers couldn't be read from QuickBooks (${msg.slice(0, 160)}). Try Refresh numbers in a minute.` };
  }
}

function lockedReply(res: Response, r: Row): boolean {
  if (r.status === "draft") return false;
  res.status(409).json({ error: r.status === "sent" ? "This report has been sent, so it can't change." : "This report is final. Reopen it to make changes." });
  return true;
}

// ── List / create ───────────────────────────────────────────────────────────

router.get("/", async (_req: Request, res: Response) => {
  const r = await db.execute<{ id: number; period_from: string; period_to: string; status: string; updated_at: string; sent_at: string | null; pdf_made_at: string | null }>(sql`
    SELECT id, period_from, period_to, status, updated_at, sent_at, pdf_made_at FROM investor_reports ORDER BY period_to DESC, id DESC`);
  const today = londonDateString();
  // The next report runs from the month after the last one that went out —
  // made final or sent; a draft doesn't count — for three full months.
  const done = r.rows.find(x => x.status !== "draft");
  const lastTo = done?.period_to ?? null;
  const next = nextReportPeriod(lastTo);
  const draft = r.rows.find(x => x.status === "draft" && x.period_from === next.from && x.period_to === next.to);
  res.json({
    reports: r.rows.map(x => ({ id: x.id, period: { from: x.period_from, to: x.period_to }, label: periodLabel(x.period_from, x.period_to), status: x.status, updatedAt: x.updated_at, sentAt: x.sent_at, pdfMadeAt: x.pdf_made_at })),
    next: {
      ...next,
      label: periodLabel(next.from, next.to),
      finished: periodFinished(next, today),
      draftId: draft?.id ?? null,
      lastReported: {
        to: lastTo ?? LAST_MONTH_REPORTED_BEFORE_PLANNER,
        // Reports made before the planner: the July 2026 one, made in InDesign.
        label: done ? periodLabel(done.period_from, done.period_to) : "the July 2026 report (made in InDesign)",
      },
    },
  });
});

router.post("/", validate(CreateBody), async (req: Request, res: Response) => {
  const { from, to } = req.body as z.infer<typeof CreateBody>;
  if (from > to || monthsBetween(from, to).length > 12) { res.status(400).json({ error: "Pick up to 12 months, first month first." }); return; }
  if (to >= londonDateString().slice(0, 7)) { res.status(400).json({ error: "A report covers finished months only." }); return; }
  const last = await db.execute<{ sections: Section[] }>(sql`SELECT sections FROM investor_reports ORDER BY period_to DESC, id DESC LIMIT 1`);
  const p = { from, to };
  const { facts, error } = await readFacts(p);
  let sections = last.rows[0] ? nextReportSections(last.rows[0].sections) : firstReportSections();
  // The number tiles worth showing this time.
  if (facts) {
    const tiles = suggestedTiles(reportNumbers(facts, p), p);
    sections = sections.map(s => (s.kind === "stats" ? { ...s, tiles } : s));
  }
  const ins = await db.execute<{ id: number }>(sql`
    INSERT INTO investor_reports (period_from, period_to, sections, facts, created_by)
    VALUES (${from}, ${to}, ${JSON.stringify(sections)}::jsonb, ${facts ? JSON.stringify(facts) : null}::jsonb, ${req.session.userId ?? null})
    RETURNING id`);
  const row = await load(ins.rows[0]!.id);
  res.status(201).json({ ...present(row!), warning: error });
});

// ── Photos (before /:id so "photos" isn't read as an id) ───────────────────

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024 } });

router.get("/photos", async (_req: Request, res: Response) => {
  const r = await db.execute<{ id: number; name: string; created_at: string }>(sql`SELECT id, name, created_at FROM investor_report_photos ORDER BY id DESC LIMIT 60`);
  res.json({ photos: r.rows });
});

router.post("/photos", upload.single("photo"), async (req: Request, res: Response) => {
  const f = req.file;
  if (!f) { res.status(400).json({ error: "No photo was sent." }); return; }
  if (f.mimetype !== "image/jpeg" && f.mimetype !== "image/png") { res.status(400).json({ error: "Photos must be JPEG or PNG." }); return; }
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO investor_report_photos (name, mime, data) VALUES (${(f.originalname || "photo").slice(0, 120)}, ${f.mimetype}, ${f.buffer}) RETURNING id`);
  res.status(201).json({ id: r.rows[0]!.id });
});

router.get("/photos/:photoId", async (req: Request, res: Response) => {
  const r = await db.execute<{ mime: string; data: Buffer }>(sql`SELECT mime, data FROM investor_report_photos WHERE id = ${Number(req.params["photoId"])}`);
  const row = r.rows[0];
  if (!row) { res.status(404).end(); return; }
  res.setHeader("Content-Type", row.mime);
  res.setHeader("Cache-Control", "private, max-age=86400");
  res.send(Buffer.from(row.data));
});

// ── One report ──────────────────────────────────────────────────────────────

router.get("/:id", async (req: Request, res: Response) => {
  const r = await load(idOf(req));
  if (!r) { res.status(404).json({ error: "Report not found" }); return; }
  res.json(present(r));
});

router.patch("/:id", validate(PatchBody), async (req: Request, res: Response) => {
  const id = idOf(req);
  const body = req.body as z.infer<typeof PatchBody>;
  const r = await load(id);
  if (!r) { res.status(404).json({ error: "Report not found" }); return; }
  if (lockedReply(res, r)) return;
  let sections: Section[] | undefined;
  if (body.sections) {
    // validate() keeps only what PatchBody names; the pages' own fields come from the raw body.
    const parsed = z.array(SectionSchema).safeParse(rawBody<{ sections: unknown }>(req).sections);
    if (!parsed.success) { res.status(400).json({ error: `A page couldn't be saved: ${parsed.error.issues[0]?.message ?? "bad shape"}` }); return; }
    sections = parsed.data as Section[];
  }
  const from = body.from ?? r.period_from;
  const to = body.to ?? r.period_to;
  if (from > to || monthsBetween(from, to).length > 12) { res.status(400).json({ error: "Pick up to 12 months, first month first." }); return; }
  const periodChanged = from !== r.period_from || to !== r.period_to;
  if (periodChanged && to >= londonDateString().slice(0, 7)) { res.status(400).json({ error: "A report covers finished months only." }); return; }
  const upd = await db.execute<{ version: number }>(sql`
    UPDATE investor_reports SET
      sections = COALESCE(${sections ? JSON.stringify(sections) : null}::jsonb, sections),
      notes = COALESCE(${body.notes ?? null}, notes),
      dismissed = COALESCE(${body.dismissed ? JSON.stringify(body.dismissed) : null}::jsonb, dismissed),
      period_from = ${from}, period_to = ${to},
      version = version + 1, updated_at = now()
    WHERE id = ${id} AND version = ${body.version}
    RETURNING version`);
  if (!upd.rows[0]) {
    const now = await load(id);
    res.status(409).json({ error: "This report was changed in another tab. Showing the latest.", report: now ? present(now) : null });
    return;
  }
  // New months (Graeme, 2 Dec 2026: change a report's months "rather than
  // deleting and redoing it"): the pages and words stay; the numbers are
  // read again for the new months.
  let warning: string | null | undefined;
  if (periodChanged) {
    const { facts, error } = await readFacts({ from, to });
    warning = facts ? undefined : error;
    await db.execute(sql`UPDATE investor_reports SET facts = ${facts ? JSON.stringify(facts) : null}::jsonb WHERE id = ${id}`);
  }
  const now = await load(id);
  res.json({ ...present(now!), warning });
});

router.post("/:id/refresh", async (req: Request, res: Response) => {
  const r = await load(idOf(req));
  if (!r) { res.status(404).json({ error: "Report not found" }); return; }
  if (lockedReply(res, r)) return;
  const { facts, error } = await readFacts(periodOf(r));
  if (!facts) { res.status(502).json({ error }); return; }
  await db.execute(sql`UPDATE investor_reports SET facts = ${JSON.stringify(facts)}::jsonb, version = version + 1, updated_at = now() WHERE id = ${r.id}`);
  res.json(present((await load(r.id))!));
});

router.post("/:id/preview", async (req: Request, res: Response) => {
  const r = await load(idOf(req));
  if (!r) { res.status(404).json({ error: "Report not found" }); return; }
  const p = periodOf(r);
  const out = await renderInvestorReport({
    period: p, sections: r.sections, numbers: r.facts ? reportNumbers(r.facts, p) : null,
    photos: await photosFor(r.sections), draft: r.status === "draft",
  });
  res.json({ pdf: out.pdf.toString("base64"), pages: out.pages, starts: out.starts, overflow: out.overflow, report: present(r, out.overflow) });
});

router.post("/:id/suggest", validate(SuggestBody), async (req: Request, res: Response) => {
  const r = await load(idOf(req));
  if (!r) { res.status(404).json({ error: "Report not found" }); return; }
  if (lockedReply(res, r)) return;
  if (!isClaudeConfigured()) { res.status(503).json({ error: "The AI isn't set up on this server." }); return; }
  if (!r.facts) { res.status(400).json({ error: "Read the numbers first (Refresh numbers)." }); return; }
  const notes = (req.body as z.infer<typeof SuggestBody>).notes ?? r.notes;
  const p = periodOf(r);
  const prev = await db.execute<{ sections: Section[]; period_from: string; period_to: string }>(sql`
    SELECT sections, period_from, period_to FROM investor_reports WHERE id <> ${r.id} AND period_to < ${r.period_from} AND status <> 'draft'
     ORDER BY period_to DESC LIMIT 1`);
  const last = prev.rows[0];
  const lastText = last
    ? `${periodLabel(last.period_from, last.period_to)}\n` + last.sections.filter(s => s.include && sectionText(s).trim()).map(s => `## ${sectionTitle(s)}\n${sectionText(s)}`).join("\n\n")
    : null;
  try {
    const suggestions = await suggestForReport({ period: p, numbers: reportNumbers(r.facts, p), sections: r.sections, notes, lastReportText: lastText });
    await db.execute(sql`UPDATE investor_reports SET suggestions = ${JSON.stringify(suggestions)}::jsonb, notes = ${notes}, updated_at = now() WHERE id = ${r.id}`);
    res.json(present((await load(r.id))!));
  } catch (err) {
    console.error("[investor-report] suggest failed:", err);
    res.status(502).json({ error: err instanceof Error ? err.message : "The AI couldn't draft this time. Try again." });
  }
});

router.post("/:id/finalise", async (req: Request, res: Response) => {
  const r = await load(idOf(req));
  if (!r) { res.status(404).json({ error: "Report not found" }); return; }
  if (lockedReply(res, r)) return;
  const p = periodOf(r);
  const numbers = r.facts ? reportNumbers(r.facts, p) : null;
  const out = await renderInvestorReport({ period: p, sections: r.sections, numbers, photos: await photosFor(r.sections), draft: false });
  const problems = reportProblems({ sections: r.sections, period: p, today: londonDateString(), numbers, overflow: out.overflow });
  const blocking = problems.filter(x => x.level === "block");
  if (blocking.length) { res.status(409).json({ error: "Fix these first.", problems: blocking, report: present(r, out.overflow) }); return; }
  const token = r.public_token ?? randomBytes(24).toString("base64url");
  await db.execute(sql`
    UPDATE investor_reports SET status = 'final', pdf = ${out.pdf}, pdf_made_at = now(), public_token = ${token},
           version = version + 1, updated_at = now()
     WHERE id = ${r.id} AND status = 'draft'`);
  res.json(present((await load(r.id))!));
});

router.post("/:id/reopen", async (req: Request, res: Response) => {
  const r = await load(idOf(req));
  if (!r) { res.status(404).json({ error: "Report not found" }); return; }
  if (r.status === "sent") { res.status(409).json({ error: "This report has been sent, so it can't change." }); return; }
  // The link stays the same; it shows the old final PDF until the next one is made.
  await db.execute(sql`UPDATE investor_reports SET status = 'draft', version = version + 1, updated_at = now() WHERE id = ${r.id} AND status = 'final'`);
  res.json(present((await load(r.id))!));
});

router.get("/:id/pdf", async (req: Request, res: Response) => {
  const r = await db.execute<{ pdf: Buffer | null; period_from: string; period_to: string }>(sql`SELECT pdf, period_from, period_to FROM investor_reports WHERE id = ${idOf(req)}`);
  const row = r.rows[0];
  if (!row?.pdf) { res.status(404).json({ error: "No final PDF yet." }); return; }
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${reportFileName({ from: row.period_from, to: row.period_to })}"`);
  res.send(Buffer.from(row.pdf));
});

router.delete("/:id", async (req: Request, res: Response) => {
  const r = await load(idOf(req));
  if (!r) { res.status(404).json({ error: "Report not found" }); return; }
  if (r.status !== "draft" || r.klaviyo_campaign_id) { res.status(409).json({ error: "Only a draft that hasn't gone to Klaviyo can be deleted." }); return; }
  await db.execute(sql`DELETE FROM investor_reports WHERE id = ${r.id} AND status = 'draft'`);
  res.json({ ok: true });
});

// ── Klaviyo ─────────────────────────────────────────────────────────────────

router.post("/:id/klaviyo", async (req: Request, res: Response) => {
  const r = await load(idOf(req));
  if (!r) { res.status(404).json({ error: "Report not found" }); return; }
  if (r.status !== "final" || !r.public_token) { res.status(409).json({ error: "Make the final PDF first." }); return; }
  if (r.klaviyo_campaign_id) { res.json(present(r)); return; }
  const key = await getSurveysKlaviyoKey();
  if (!key) { res.status(503).json({ error: "Klaviyo isn't connected for sending (the surveys key)." }); return; }
  const p = periodOf(r);
  const name = `Investor Report ${reportFileName(p).replace(/^Investor Report /, "").replace(/\.pdf$/, "")}`;
  try {
    const templateId = await createEmailTemplate(key, name, investorEmailHtml(publicUrl(r.public_token, p)!));
    const { campaignId, messageId } = await createCampaignForAudience(key, {
      name,
      label: name,
      audienceId: INVESTOR_EMAIL.listId,
      subject: INVESTOR_EMAIL.subject,
      previewText: INVESTOR_EMAIL.previewText,
      fromEmail: INVESTOR_EMAIL.fromEmail,
      fromLabel: INVESTOR_EMAIL.fromLabel,
      sendAt: null,
      // Every investor gets it, however recently they were emailed.
      smartSending: false,
    });
    await assignTemplateToMessage(key, messageId, templateId);
    await db.execute(sql`UPDATE investor_reports SET klaviyo_campaign_id = ${campaignId}, klaviyo_status = 'Draft', updated_at = now() WHERE id = ${r.id}`);
    res.json(present((await load(r.id))!));
  } catch (err) {
    console.error("[investor-report] Klaviyo draft failed:", err);
    res.status(502).json({ error: `Klaviyo said no: ${err instanceof Error ? err.message.slice(0, 200) : "unknown error"}` });
  }
});

router.post("/:id/klaviyo/check", async (req: Request, res: Response) => {
  const r = await load(idOf(req));
  if (!r?.klaviyo_campaign_id) { res.status(404).json({ error: "No Klaviyo campaign yet." }); return; }
  const key = await getSurveysKlaviyoKey();
  if (!key) { res.status(503).json({ error: "Klaviyo isn't connected." }); return; }
  try {
    const c = await klaviyoFetch<{ data: { attributes: { status?: string; send_time?: string | null } } }>(key, `/api/campaigns/${r.klaviyo_campaign_id}`);
    const status = c.data.attributes.status ?? null;
    const sent = status === "Sent" || status === "Sending";
    await db.execute(sql`
      UPDATE investor_reports SET klaviyo_status = ${status},
             status = CASE WHEN ${sent}::boolean THEN 'sent' ELSE status END,
             sent_at = CASE WHEN ${sent}::boolean AND sent_at IS NULL THEN COALESCE(${c.data.attributes.send_time ?? null}::timestamptz, now()) ELSE sent_at END
       WHERE id = ${r.id}`);
    res.json(present((await load(r.id))!));
  } catch (err) {
    if (err instanceof Error && /Klaviyo 404/.test(err.message)) {
      // Deleted in Klaviyo: let a new draft be made.
      await db.execute(sql`UPDATE investor_reports SET klaviyo_campaign_id = NULL, klaviyo_status = NULL WHERE id = ${r.id} AND status <> 'sent'`);
      res.json(present((await load(r.id))!));
      return;
    }
    res.status(502).json({ error: err instanceof Error ? err.message.slice(0, 200) : "Klaviyo check failed" });
  }
});

export default router;
