/**
 * Campaign builder (Graeme, 11 Dec 2026), mounted at
 * /api/marketing-calendar/campaigns. Objectives I (emails that fit the
 * calendar and each other) and F (every step recorded with who and when).
 *
 * From a phase or a product drop (both are marketing events) someone fills
 * in a short brief and presses Generate: the Planner plans the series,
 * writes it as one story, and keeps it HERE as drafts to read, edit and
 * check. Only when someone presses "Create drafts in Klaviyo" does
 * anything leave the Planner — and then only as Klaviyo drafts. Nothing in
 * this file schedules or sends an email.
 *
 * Reversible throughout: every Generate keeps the version before it (a
 * restore makes a new version from an old one), a removed email can be put
 * back, and a Klaviyo draft the Planner made can be removed again while it
 * is still a draft (lib/campaign-klaviyo.ts holds those guards).
 *
 * Who can SEE and PLAN: anyone with Sales & Marketing (founder.sales).
 * Who can CREATE / REMOVE Klaviyo drafts and change the rules & defaults:
 * the founder, or someone he granted "marketing.build_campaigns" — checked
 * on every request.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import {
  db, marketingEventsTable, marketingCampaignSettingsTable, marketingCampaignSetsTable, marketingCampaignEmailsTable,
  marketingCampaignHistoryTable, usersTable, type MarketingCampaignEmail, type MarketingCampaignSet,
} from "@workspace/db";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { FOUNDER_FEATURES } from "@workspace/feature-registry";
import {
  CAMPAIGN_TYPES, campaignLink, checkCampaignEmail, checksPass, defaultCampaignSettings, emptyBrief, londonDayOf, londonToIso,
  mergeCampaignSettings, planCampaignEmails,
  type CampaignBrief, type CampaignCheck, type CampaignSettings, type CheckableEmail, type ProductFact,
} from "@workspace/marketing-calendar";
import { validate } from "../middleware/validate";
import { requireFounderArea } from "../middleware/founder-area-access";
import { userCan } from "../lib/feature-access";
import { isClaudeConfigured } from "../lib/ai/claude";
import { getSurveysKlaviyoKey } from "../lib/klaviyo";
import { klaviyoUrlFor } from "../lib/klaviyo-campaign-map";
import { framePreviewHtml, tidyUnrenderedTags } from "../lib/klaviyo-email-preview-rules";
import { DEFAULT_CAMPAIGN_RULEBOOK } from "../lib/campaigns-default-rulebook";
import { gatherCampaignFacts, productChoices, productFacts, recentSends } from "../lib/campaign-facts";
import { writeCampaignEmails } from "../lib/campaign-writer";
import { emailHtml, loadGeneralTemplate, pushDraft, pushFingerprint, removeDraft } from "../lib/campaign-klaviyo";

const router: IRouter = Router();
router.use(requireFounderArea("founder.sales"));

const londonToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function sessionUser(req: Request): Promise<{ id: number; name: string }> {
  const id = req.session.userId!;
  const [u] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, id));
  return { id, name: u?.name ?? "Someone" };
}

const canBuild = (req: Request) => userCan(req.session.userId, "viewer", FOUNDER_FEATURES.buildCampaigns);

async function requireBuild(req: Request, res: Response): Promise<boolean> {
  if (await canBuild(req)) return true;
  res.status(403).json({ error: "Only Graeme, or someone he has given \"Build Klaviyo campaigns\" to, can do this." });
  return false;
}

// ── Settings: the rules and defaults, all editable ─────────────────────────
async function loadSettings(): Promise<CampaignSettings> {
  const [row] = await db.select().from(marketingCampaignSettingsTable).where(eq(marketingCampaignSettingsTable.id, 1));
  return mergeCampaignSettings(defaultCampaignSettings(DEFAULT_CAMPAIGN_RULEBOOK), row?.settings as Partial<CampaignSettings> | undefined);
}

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Dates are YYYY-MM-DD");
const TIME = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Times are HH:MM");
const AUDIENCE_ID = z.string().trim().regex(/^[A-Za-z0-9]{4,32}$/, "That isn't a Klaviyo list or segment id");
const HTTPS_OR_BLANK = z.string().trim().max(1000).refine(v => v === "" || /^https:\/\/\S+$/.test(v), "Links start with https://");
const PATH = z.string().trim().max(300).refine(v => v === "" || (v.startsWith("/") && !/\s/.test(v)), "A page on the website starts with / (for example /collections/all)");

const StepSchema = z.object({
  key: z.string().trim().regex(/^[a-z0-9_]{1,40}$/),
  label: z.string().trim().min(1).max(60),
  timing: z.object({ anchor: z.enum(["start", "middle", "end"]), offsetDays: z.number().int().min(-60).max(60), time: TIME }),
  included: z.array(AUDIENCE_ID).max(20),
  excluded: z.array(AUDIENCE_ID).max(20),
  purpose: z.string().trim().max(600),
});
const TypeSchema = z.object({ label: z.string().trim().min(1).max(60), tag: z.string().trim().max(80), steps: z.array(StepSchema).min(1).max(8) });
const SettingsSchema = z.object({
  rulebook: z.string().max(60_000),
  siteUrl: z.string().trim().regex(/^https:\/\/[a-z0-9.-]+\/?$/i, "The website address starts with https://"),
  defaultLandingPath: PATH,
  senderName: z.string().trim().min(1).max(80),
  senderEmail: z.string().trim().max(200).refine(v => v === "" || /^\S+@\S+\.\S+$/.test(v), "That isn't an email address"),
  generalTemplateId: z.string().trim().regex(/^[A-Za-z0-9]{4,32}$/),
  namePrefix: z.string().max(30),
  audiences: z.array(z.object({ id: AUDIENCE_ID, name: z.string().trim().min(1).max(120) })).max(60),
  types: z.object({ offer: TypeSchema, product_launch: TypeSchema, restock: TypeSchema, test_box: TypeSchema }),
});

router.get("/settings", async (req: Request, res: Response) => {
  const [row] = await db.select().from(marketingCampaignSettingsTable).where(eq(marketingCampaignSettingsTable.id, 1));
  res.json({
    settings: await loadSettings(),
    updatedByName: row?.updatedByName ?? null,
    updatedAt: row?.updatedAt.toISOString() ?? null,
    canBuild: await canBuild(req),
    klaviyoReady: (await getSurveysKlaviyoKey()) != null,
    writerReady: isClaudeConfigured(),
  });
});

router.put("/settings", validate(SettingsSchema), async (req: Request, res: Response) => {
  if (!(await requireBuild(req, res))) return;
  const settings = SettingsSchema.parse(req.body);
  const user = await sessionUser(req);
  await db.insert(marketingCampaignSettingsTable)
    .values({ id: 1, settings, updatedById: user.id, updatedByName: user.name })
    .onConflictDoUpdate({ target: marketingCampaignSettingsTable.id, set: { settings, updatedById: user.id, updatedByName: user.name, updatedAt: new Date() } });
  res.json({ ok: true });
});

/** Tommy's rulebook as it first arrived, to go back to. */
router.get("/settings/original-rulebook", (_req: Request, res: Response) => { res.json({ rulebook: DEFAULT_CAMPAIGN_RULEBOOK }); });

// ── Products to choose from (Shopify, read-only; kept 5 minutes) ───────────
let productsCache: { at: number; products: ProductFact[] } | null = null;
router.get("/products", async (_req: Request, res: Response) => {
  try {
    if (!productsCache || Date.now() - productsCache.at > 5 * 60_000) productsCache = { at: Date.now(), products: await productChoices() };
    res.json({ products: productsCache.products });
  } catch (err) {
    res.status(502).json({ error: `Couldn't read the products from Shopify: ${errText(err)}` });
  }
});

// A product drop is opened as the menu change, not as its phase: this finds
// the phase it belongs to, which is what a campaign hangs off.
router.get("/event-for-menu-change/:id", async (req: Request, res: Response) => {
  const id = Number(req.params["id"]);
  if (!Number.isInteger(id) || id <= 0) { res.json({ eventId: null }); return; }
  const [e] = await db.select({ id: marketingEventsTable.id }).from(marketingEventsTable)
    .where(and(eq(marketingEventsTable.menuChangeId, id), isNull(marketingEventsTable.deletedAt)));
  res.json({ eventId: e?.id ?? null });
});

// ── One phase's campaign ───────────────────────────────────────────────────
const BriefSchema = z.object({
  type: z.enum(CAMPAIGN_TYPES),
  campaignName: z.string().trim().max(120),
  sellingPoint: z.string().max(2000),
  offerText: z.string().max(500),
  discountCode: z.string().trim().max(60).regex(/^[A-Za-z0-9_-]*$/, "A discount code is letters, numbers, - and _ only"),
  landingPath: PATH,
  productIds: z.array(z.number().int().positive()).max(12),
  startDate: DATE,
  endDate: DATE,
  heroImageUrl: HTTPS_OR_BLANK,
  reviewQuote: z.string().max(400),
  reviewName: z.string().max(80),
  tag: z.string().trim().max(80),
  facts: z.string().max(2000),
  skippedSteps: z.array(z.string().max(40)).max(20),
}).refine(b => b.endDate >= b.startDate, "The end date is before the start date");

async function findEvent(eventId: number) {
  if (!Number.isInteger(eventId) || eventId <= 0) return null;
  const [e] = await db.select().from(marketingEventsTable).where(and(eq(marketingEventsTable.id, eventId), isNull(marketingEventsTable.deletedAt)));
  return e ?? null;
}

async function findSet(eventId: number): Promise<MarketingCampaignSet | null> {
  const [s] = await db.select().from(marketingCampaignSetsTable).where(eq(marketingCampaignSetsTable.eventId, eventId));
  return s ?? null;
}

const currentEmails = (set: MarketingCampaignSet) => db.select().from(marketingCampaignEmailsTable)
  .where(and(eq(marketingCampaignEmailsTable.setId, set.id), eq(marketingCampaignEmailsTable.generation, set.generation)))
  .orderBy(asc(marketingCampaignEmailsTable.sendAt), asc(marketingCampaignEmailsTable.position));

function emailJson(e: MarketingCampaignEmail, settings: CampaignSettings) {
  return {
    id: e.id, stepKey: e.stepKey, stepLabel: e.stepLabel, sendAt: e.sendAt.toISOString(), name: e.name,
    subject: e.subject, previewText: e.previewText, headline: e.headline, caption: e.caption, body: e.body,
    heroAlt: e.heroAlt, heroImageUrl: e.heroImageUrl, reviewQuote: e.reviewQuote, reviewName: e.reviewName,
    linkUrl: e.linkUrl, included: e.included, excluded: e.excluded, tag: e.tag, edited: e.edited,
    removed: e.removedAt != null,
    klaviyo: e.klaviyoCampaignId ? {
      campaignId: e.klaviyoCampaignId,
      url: klaviyoUrlFor(e.klaviyoCampaignId, "Draft"),
      pushedAt: e.klaviyoPushedAt?.toISOString() ?? null,
      // The Planner has changes Klaviyo doesn't have yet.
      behind: e.klaviyoPushedHash !== pushFingerprint(e, settings),
    } : null,
  };
}

async function addHistory(setId: number, user: { id: number; name: string }, action: string, summary: string) {
  await db.insert(marketingCampaignHistoryTable).values({ setId, userId: user.id, userName: user.name, action, summary: summary.slice(0, 1000) });
}

router.get("/sets/:eventId", async (req: Request, res: Response) => {
  const event = await findEvent(Number(req.params["eventId"]));
  if (!event) { res.status(404).json({ error: "That phase isn't on the calendar any more." }); return; }
  const [settings, set] = await Promise.all([loadSettings(), findSet(event.id)]);
  const starter = emptyBrief(event.startDate, event.endDate, event.name, event.offers.join("; "));
  // A product drop or a test box starts on its own type.
  if (event.menuChangeId != null) starter.type = "product_launch";
  if (event.testBoxId != null) starter.type = "test_box";
  const emails = set ? await currentEmails(set) : [];
  const generations = set ? await db.select({
    generation: marketingCampaignEmailsTable.generation,
    emails: sql<number>`count(*) filter (where ${marketingCampaignEmailsTable.removedAt} is null)::int`,
    madeAt: sql<Date>`min(${marketingCampaignEmailsTable.createdAt})`,
  }).from(marketingCampaignEmailsTable).where(eq(marketingCampaignEmailsTable.setId, set.id))
    .groupBy(marketingCampaignEmailsTable.generation).orderBy(desc(marketingCampaignEmailsTable.generation)) : [];
  const history = set ? await db.select().from(marketingCampaignHistoryTable)
    .where(eq(marketingCampaignHistoryTable.setId, set.id)).orderBy(desc(marketingCampaignHistoryTable.id)).limit(40) : [];
  res.json({
    event: { id: event.id, name: event.name, startDate: event.startDate, endDate: event.endDate, offers: event.offers },
    brief: set ? { ...starter, ...(set.brief as Partial<CampaignBrief>) } : starter,
    saved: set != null,
    generation: set?.generation ?? 0,
    emails: emails.map(e => emailJson(e, settings)),
    generations: generations.map(g => ({ generation: g.generation, emails: g.emails, madeAt: new Date(g.madeAt).toISOString() })),
    history: history.map(h => ({ id: h.id, action: h.action, summary: h.summary, userName: h.userName, at: h.createdAt.toISOString() })),
    canBuild: await canBuild(req),
    klaviyoReady: (await getSurveysKlaviyoKey()) != null,
    writerReady: isClaudeConfigured(),
  });
});

async function saveBrief(eventId: number, brief: CampaignBrief, user: { name: string }): Promise<MarketingCampaignSet> {
  const [set] = await db.insert(marketingCampaignSetsTable)
    .values({ eventId, brief, createdByName: user.name, updatedByName: user.name })
    .onConflictDoUpdate({ target: marketingCampaignSetsTable.eventId, set: { brief, updatedByName: user.name, updatedAt: new Date() } })
    .returning();
  return set;
}

// The brief saves as it's typed (no history line per keystroke: Generate records it).
router.put("/sets/:eventId/brief", validate(BriefSchema), async (req: Request, res: Response) => {
  const event = await findEvent(Number(req.params["eventId"]));
  if (!event) { res.status(404).json({ error: "That phase isn't on the calendar any more." }); return; }
  await saveBrief(event.id, BriefSchema.parse(req.body), await sessionUser(req));
  res.json({ ok: true });
});

type NewEmail = typeof marketingCampaignEmailsTable.$inferInsert;

/**
 * Make `rows` the live version. The version before stays in the table.
 * Klaviyo drafts follow their step: a new email takes over the draft its
 * step already had, and a draft whose step is no longer in the series is
 * carried along as a removed email, so it can still be seen and removed
 * from Klaviyo instead of being forgotten there.
 */
async function installGeneration(set: MarketingCampaignSet, rows: Array<Omit<NewEmail, "setId" | "generation" | "position">>): Promise<number> {
  return db.transaction(async tx => {
    const live = await tx.select().from(marketingCampaignEmailsTable)
      .where(and(eq(marketingCampaignEmailsTable.setId, set.id), eq(marketingCampaignEmailsTable.generation, set.generation)));
    const [{ max }] = await tx.select({ max: sql<number>`coalesce(max(${marketingCampaignEmailsTable.generation}), 0)::int` })
      .from(marketingCampaignEmailsTable).where(eq(marketingCampaignEmailsTable.setId, set.id));
    const generation = max + 1;
    const drafts = new Map(live.filter(e => e.klaviyoCampaignId).map(e => [e.stepKey, e]));
    const next: NewEmail[] = rows.map((r, i) => {
      const d = r.removedAt ? undefined : drafts.get(r.stepKey);
      if (d) drafts.delete(r.stepKey);
      return {
        ...r, setId: set.id, generation, position: i,
        klaviyoCampaignId: d?.klaviyoCampaignId ?? null, klaviyoMessageId: d?.klaviyoMessageId ?? null,
        klaviyoPushedAt: d?.klaviyoPushedAt ?? null, klaviyoPushedHash: d?.klaviyoPushedHash ?? null,
      };
    });
    for (const d of drafts.values()) {
      const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = d;
      next.push({ ...rest, generation, position: next.length, removedAt: d.removedAt ?? new Date() });
    }
    if (next.length) await tx.insert(marketingCampaignEmailsTable).values(next);
    await tx.update(marketingCampaignSetsTable).set({ generation, updatedAt: new Date() }).where(eq(marketingCampaignSetsTable.id, set.id));
    return generation;
  });
}

// Generate / regenerate: plan the series from the brief and write it.
router.post("/sets/:eventId/generate", validate(BriefSchema), async (req: Request, res: Response) => {
  const event = await findEvent(Number(req.params["eventId"]));
  if (!event) { res.status(404).json({ error: "That phase isn't on the calendar any more." }); return; }
  if (!isClaudeConfigured()) { res.status(503).json({ error: "The writer (AI) isn't set up on this server." }); return; }
  const brief: CampaignBrief = BriefSchema.parse(req.body);
  if (!brief.campaignName) { res.status(400).json({ error: "Give the campaign a name first." }); return; }
  const settings = await loadSettings();
  const planned = planCampaignEmails(settings, brief);
  if (planned.length === 0) { res.status(400).json({ error: "No emails fall inside these dates with the steps switched on. Check the dates and the steps." }); return; }
  const user = await sessionUser(req);
  try {
    const set = await saveBrief(event.id, brief, user);
    const before = await currentEmails(set);
    const [products, recent] = await Promise.all([
      productFacts(brief.productIds),
      recentSends(londonToday(), new Set(before.flatMap(e => e.klaviyoCampaignId ? [e.klaviyoCampaignId] : []))),
    ]);
    const written = await writeCampaignEmails({ settings, brief, planned, products, phaseName: event.name, phaseOffers: event.offers, recent, today: londonToday() });
    const hero = brief.heroImageUrl || products.find(p => p.imageUrl)?.imageUrl || "";
    const generation = await installGeneration(set, planned.map(p => ({
      stepKey: p.stepKey, stepLabel: p.stepLabel, sendAt: new Date(p.sendAt), name: p.name,
      ...written.emails.get(p.stepKey)!,
      heroImageUrl: hero, reviewQuote: brief.reviewQuote.trim(), reviewName: brief.reviewName.trim(),
      linkUrl: p.linkUrl, included: p.included, excluded: p.excluded, tag: p.tag,
    })));
    await addHistory(set.id, user, "generated",
      `${before.length ? "Rewrote" : "Wrote"} ${planned.length} email${planned.length === 1 ? "" : "s"} (version ${generation}): ${planned.map(p => p.stepLabel).join(", ")}.${written.narrative ? ` The story: ${written.narrative}` : ""}${recent == null ? " Klaviyo's recent emails couldn't be read, so they weren't taken into account." : ""}`);
    res.json({ ok: true, generation, narrative: written.narrative });
  } catch (err) {
    console.error("[marketing-campaigns] generate failed:", errText(err));
    res.status(502).json({ error: `Couldn't write the emails: ${errText(err)}. Nothing was changed.` });
  }
});

// Go back to an earlier version (it becomes a NEW version; nothing is lost).
const RestoreBody = z.object({ generation: z.number().int().positive() });
router.post("/sets/:eventId/restore", validate(RestoreBody), async (req: Request, res: Response) => {
  const set = await findSet(Number(req.params["eventId"]));
  const { generation } = RestoreBody.parse(req.body);
  if (!set || generation === set.generation) { res.status(400).json({ error: "That is already the version showing." }); return; }
  const old = await db.select().from(marketingCampaignEmailsTable)
    .where(and(eq(marketingCampaignEmailsTable.setId, set.id), eq(marketingCampaignEmailsTable.generation, generation), isNull(marketingCampaignEmailsTable.removedAt)))
    .orderBy(asc(marketingCampaignEmailsTable.position));
  if (old.length === 0) { res.status(404).json({ error: "That version has no emails in it." }); return; }
  const made = await installGeneration(set, old.map(({ id: _id, setId: _s, generation: _g, position: _p, createdAt: _c, updatedAt: _u,
    klaviyoCampaignId: _kc, klaviyoMessageId: _km, klaviyoPushedAt: _kp, klaviyoPushedHash: _kh, ...rest }) => rest));
  await addHistory(set.id, await sessionUser(req), "restored", `Went back to version ${generation} (now version ${made}).`);
  res.json({ ok: true, generation: made });
});

// ── One email ──────────────────────────────────────────────────────────────
async function liveEmail(id: number): Promise<{ email: MarketingCampaignEmail; set: MarketingCampaignSet } | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const [row] = await db.select({ email: marketingCampaignEmailsTable, set: marketingCampaignSetsTable })
    .from(marketingCampaignEmailsTable)
    .innerJoin(marketingCampaignSetsTable, eq(marketingCampaignSetsTable.id, marketingCampaignEmailsTable.setId))
    .where(eq(marketingCampaignEmailsTable.id, id));
  // Only the version that is showing can be changed.
  return row && row.email.generation === row.set.generation ? row : null;
}

const EmailPatch = z.object({
  name: z.string().trim().min(1).max(200),
  subject: z.string().max(200),
  previewText: z.string().max(300),
  headline: z.string().max(120),
  caption: z.string().max(200),
  body: z.string().max(6000),
  heroAlt: z.string().max(300),
  heroImageUrl: HTTPS_OR_BLANK,
  reviewQuote: z.string().max(400),
  reviewName: z.string().max(80),
  linkUrl: z.string().trim().max(1000).regex(/^https:\/\/\S+$/, "Links start with https://"),
  included: z.array(AUDIENCE_ID).max(20),
  excluded: z.array(AUDIENCE_ID).max(20),
  tag: z.string().trim().max(80),
  sendDay: DATE,
  sendTime: TIME,
}).partial();

router.patch("/emails/:id", validate(EmailPatch), async (req: Request, res: Response) => {
  const found = await liveEmail(Number(req.params["id"]));
  if (!found) { res.status(404).json({ error: "That email isn't in the version showing any more. Reload and try again." }); return; }
  const { sendDay, sendTime, ...fields } = EmailPatch.parse(req.body);
  const patch: Partial<NewEmail> = { ...fields };
  if (sendDay || sendTime) {
    const now = found.email.sendAt.toISOString();
    const time = sendTime ?? new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(found.email.sendAt);
    patch.sendAt = new Date(londonToIso(sendDay ?? londonDayOf(now), time));
  }
  if (Object.keys(patch).length === 0) { res.json({ ok: true }); return; }
  await db.update(marketingCampaignEmailsTable).set({ ...patch, edited: true, updatedAt: new Date() }).where(eq(marketingCampaignEmailsTable.id, found.email.id));
  res.json({ ok: true });
});

// Take an email out of the series / put it back. Its Klaviyo draft (if any)
// is NOT touched by this: that has its own button.
const NoBody = z.object({});
for (const action of ["remove", "restore"] as const) {
  router.post(`/emails/:id/${action}`, validate(NoBody), async (req: Request, res: Response) => {
    const found = await liveEmail(Number(req.params["id"]));
    if (!found) { res.status(404).json({ error: "That email isn't in the version showing any more." }); return; }
    await db.update(marketingCampaignEmailsTable).set({ removedAt: action === "remove" ? new Date() : null, updatedAt: new Date() })
      .where(eq(marketingCampaignEmailsTable.id, found.email.id));
    await addHistory(found.set.id, await sessionUser(req), action === "remove" ? "removed" : "restored",
      `${action === "remove" ? "Took out" : "Put back"} "${found.email.name}".`);
    res.json({ ok: true });
  });
}

// The email as it will look, in TCK's template — built here, not in Klaviyo.
router.get("/emails/:id/preview", async (req: Request, res: Response) => {
  const found = await liveEmail(Number(req.params["id"]));
  if (!found) { res.json({ state: "deleted" }); return; }
  try {
    const settings = await loadSettings();
    const { html } = emailHtml(await loadGeneralTemplate(settings.generalTemplateId), found.email, settings);
    res.json({ state: "ok", versions: [{ label: null, html: framePreviewHtml(tidyUnrenderedTags(html)), rendered: false }] });
  } catch (err) {
    console.error("[marketing-campaigns] preview failed:", errText(err));
    res.json({ state: /isn't connected/.test(errText(err)) ? "not_connected" : "error" });
  }
});

// ── The checks ─────────────────────────────────────────────────────────────
const checkable = (e: MarketingCampaignEmail): CheckableEmail => ({
  subject: e.subject, previewText: e.previewText, headline: e.headline, caption: e.caption, body: e.body, heroAlt: e.heroAlt,
  sendAt: e.sendAt.toISOString(), linkUrl: e.linkUrl, heroImageUrl: e.heroImageUrl, included: e.included, excluded: e.excluded, tag: e.tag,
});

async function runChecks(set: MarketingCampaignSet, settings: CampaignSettings) {
  const brief = set.brief as CampaignBrief;
  const emails = (await currentEmails(set)).filter(e => e.removedAt == null);
  const facts = await gatherCampaignFacts(settings, brief);
  const briefLink = campaignLink(settings.siteUrl, brief.landingPath || settings.defaultLandingPath, brief.discountCode);
  const series = emails.map(checkable);
  const now = new Date().toISOString();
  const checks = new Map<number, CampaignCheck[]>(emails.map((e, i) => [e.id, checkCampaignEmail({
    email: series[i], brief, series, now,
    // The link that was tested is the campaign's own; a link changed by hand on one email wasn't.
    facts: e.linkUrl === briefLink ? facts : { ...facts, link: null },
  })]));
  return { emails, facts, checks };
}

router.get("/sets/:eventId/checks", async (req: Request, res: Response) => {
  const set = await findSet(Number(req.params["eventId"]));
  if (!set) { res.json({ checkedAt: new Date().toISOString(), problems: [], products: [], discount: null, link: null, emails: [] }); return; }
  const { facts, checks } = await runChecks(set, await loadSettings());
  res.json({
    checkedAt: new Date().toISOString(), problems: facts.problems, products: facts.products, discount: facts.discount, link: facts.link,
    emails: [...checks].map(([id, list]) => ({ id, pass: checksPass(list), checks: list })),
  });
});

// ── Klaviyo: create drafts / remove drafts ─────────────────────────────────
// `confirm` must be sent as true: the screen asks first, and a stray call
// without it does nothing. Never schedules, never sends.
const PushBody = z.object({ emailIds: z.array(z.number().int().positive()).max(20).optional(), confirm: z.literal(true), allowFailedChecks: z.boolean().optional() });

router.post("/sets/:eventId/klaviyo/push", validate(PushBody), async (req: Request, res: Response) => {
  if (!(await requireBuild(req, res))) return;
  const set = await findSet(Number(req.params["eventId"]));
  if (!set) { res.status(404).json({ error: "There are no emails to create yet." }); return; }
  const apiKey = await getSurveysKlaviyoKey();
  if (!apiKey) { res.status(503).json({ error: "The Planner's Klaviyo write key isn't set up, so it can't create drafts." }); return; }
  const body = PushBody.parse(req.body);
  const settings = await loadSettings();
  const user = await sessionUser(req);
  try {
    const { emails, checks } = await runChecks(set, settings);
    const chosen = emails.filter(e => !body.emailIds || body.emailIds.includes(e.id));
    if (chosen.length === 0) { res.status(400).json({ error: "No emails chosen." }); return; }
    const failing = chosen.filter(e => !checksPass(checks.get(e.id) ?? []));
    if (failing.length && !body.allowFailedChecks) {
      res.status(409).json({
        error: "Some emails have failed checks.",
        failed: failing.map(e => ({ id: e.id, name: e.name, checks: (checks.get(e.id) ?? []).filter(c => c.state === "fail") })),
      });
      return;
    }
    const results: Array<{ id: number; name: string; result: string; reason?: string }> = [];
    // One at a time: Klaviyo's campaign endpoints allow only a few calls a second.
    for (const e of chosen) {
      try {
        const out = await pushDraft(apiKey, e, settings);
        if (out.result === "left_alone") { results.push({ id: e.id, name: e.name, result: "left_alone", reason: out.reason }); continue; }
        await db.update(marketingCampaignEmailsTable).set({
          klaviyoCampaignId: out.campaignId, klaviyoMessageId: out.messageId, klaviyoPushedAt: new Date(), klaviyoPushedHash: pushFingerprint(e, settings),
        }).where(eq(marketingCampaignEmailsTable.id, e.id));
        results.push({ id: e.id, name: e.name, result: out.result });
      } catch (err) {
        console.error("[marketing-campaigns] push failed:", e.name, errText(err));
        results.push({ id: e.id, name: e.name, result: "failed", reason: errText(err) });
      }
    }
    const done = results.filter(r => r.result === "created" || r.result === "updated");
    await addHistory(set.id, user, "pushed",
      `Klaviyo drafts: ${done.length} of ${results.length} done (${results.map(r => `${r.name}: ${r.result.replace("_", " ")}`).join("; ")}).${failing.length ? ` Created with failed checks on: ${failing.map(e => e.name).join(", ")}.` : ""} Nothing was scheduled.`);
    res.json({ results });
  } catch (err) {
    console.error("[marketing-campaigns] push failed:", errText(err));
    res.status(502).json({ error: errText(err) });
  }
});

const RemoveBody = z.object({ emailIds: z.array(z.number().int().positive()).max(40).optional(), confirm: z.literal(true) });

router.post("/sets/:eventId/klaviyo/remove", validate(RemoveBody), async (req: Request, res: Response) => {
  if (!(await requireBuild(req, res))) return;
  const set = await findSet(Number(req.params["eventId"]));
  if (!set) { res.status(404).json({ error: "Nothing to remove." }); return; }
  const apiKey = await getSurveysKlaviyoKey();
  if (!apiKey) { res.status(503).json({ error: "The Planner's Klaviyo write key isn't set up." }); return; }
  const body = RemoveBody.parse(req.body);
  // Removed emails included: a draft left behind by a dropped step is exactly what this clears.
  const chosen = (await currentEmails(set)).filter(e => e.klaviyoCampaignId && (!body.emailIds || body.emailIds.includes(e.id)));
  const results: Array<{ id: number; name: string; result: string; reason?: string }> = [];
  for (const e of chosen) {
    try {
      const out = await removeDraft(apiKey, e.klaviyoCampaignId!);
      if (out.result === "left_alone") { results.push({ id: e.id, name: e.name, result: "left_alone", reason: out.reason }); continue; }
      await db.update(marketingCampaignEmailsTable).set({ klaviyoCampaignId: null, klaviyoMessageId: null, klaviyoPushedAt: null, klaviyoPushedHash: null })
        .where(eq(marketingCampaignEmailsTable.id, e.id));
      results.push({ id: e.id, name: e.name, result: out.result });
    } catch (err) {
      console.error("[marketing-campaigns] remove failed:", e.name, errText(err));
      results.push({ id: e.id, name: e.name, result: "failed", reason: errText(err) });
    }
  }
  await addHistory(set.id, await sessionUser(req), "unpushed",
    `Removed Klaviyo drafts: ${results.map(r => `${r.name}: ${r.result.replace("_", " ")}`).join("; ") || "none to remove"}.`);
  res.json({ results });
});

export default router;
