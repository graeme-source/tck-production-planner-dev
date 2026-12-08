/**
 * Morning Meeting routes — the dashboard tile + slideshow.
 *
 * The "dashboard" endpoint here is the heavy one. It aggregates every
 * slide's data in a single round-trip so the slideshow can start
 * instantly without 10 parallel fetches:
 *   - today's special, plan, deliveries, open struggles + safety items
 *   - the last production day's KPIs + 7-production-day trend (KPI slide)
 *   - recent SOP updates
 *   - this week's lean lesson (rolls through the 12-week curriculum
 *     automatically, admin-overridable per week)
 *
 * Meeting state is kept in `morning_meetings` (one row per day). New
 * struggles and safety issues raised during the meeting POST into the
 * existing improvement_submissions / andon_issues tables so they show
 * up on the kaizen / problem-log boards the team already use.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import multer from "multer";
import {
  db,
  productionPlansTable,
  productionPlanItemsTable,
  recipesTable,
  purchaseOrdersTable,
  suppliersTable,
  improvementSubmissionsTable,
  andonIssuesTable,
  leanLessonsTable,
  leanPrinciplesTable,
  leanExamplesTable,
  meetingTemplatesTable,
  templateSlidesTable,
  meetingSlidesTable,
  meetingSlideBlocksTable,
  morningMeetingsTable,
  meetingGratitudeTable,
  usersTable,
  appSettingsTable,
} from "@workspace/db";
import { and, eq, gte, lte, desc, asc, sql, isNull, notInArray, inArray } from "drizzle-orm";
import { londonDateString } from "../lib/london-time";
import { z } from "zod";
import { validate } from "../middleware/validate";
import { assignLibraryPhotoQuietly } from "../services/gratitude-library";
import { getPreviousDispatchDayAsync, getNextDispatchDayAsync } from "./production-plans";
import { getClaudeClient, isClaudeConfigured, CLAUDE_MODELS } from "../lib/ai/claude";
import { aiMaxTokens, pickToolUse, strictTool, toolChoiceFor } from "../lib/ai/claude-calls";
import { leanCorpusPrompt } from "../lib/lean-corpus";
import { followOnDetail, plannedWeek } from "../lib/lean-week-follow-on";
import { meetingDayTotals } from "../lib/meeting-day-totals";
import { loadLastProductionKpis } from "../services/last-production-kpis";
import { separateKitchenPositions } from "@workspace/production-schedule";
import { parseSettings as parseTeamEfficiencySettings } from "../lib/team-efficiency-settings";
import { isSeparateKitchenPosition, meetingRotaStations, testProductPrepItems } from "../lib/meeting-scope";
import type Anthropic from "@anthropic-ai/sdk";

const router: IRouter = Router();

// Gratitude-slide photo upload. In-memory, 10MB image cap, stored as bytea on
// the meeting row (same approach as improvement attachments / SOP media).
const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const GRATITUDE_IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/heic", "image/heif"];

const ON_DEMAND_PRINCIPLE_TITLE = "On-demand lessons";

/** Monday (YYYY-MM-DD) of the week containing the given London date.
 *  Exported for the weekly lesson-review flow, which must stay in lockstep
 *  with the meeting's week. */
export function mondayOf(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const shift = (d.getUTCDay() + 6) % 7; // Mon=0 … Sun=6
  d.setUTCDate(d.getUTCDate() - shift);
  return d.toISOString().slice(0, 10);
}

/** Which principle is the focus for the week starting `weekStart`?
 *  An explicit row in lean_week_focus wins. After a pinned week the plan
 *  carries on from it (lib/lean-week-follow-on). Otherwise the active
 *  curriculum (minus the on-demand catch-all) is walked in weekPosition
 *  order from the anchor week. */
export async function getWeekFocusPrinciple(weekStart: string) {
  const [override] = await db.execute<{ principle_id: number }>(sql`
    SELECT principle_id FROM lean_week_focus WHERE week_start = ${weekStart}
  `).then(r => r.rows);
  if (override) {
    const [p] = await db.select().from(leanPrinciplesTable).where(eq(leanPrinciplesTable.id, override.principle_id));
    if (p) return { principle: p, planned: p, source: "override" as const, wrapped: false };
  }

  const actives = await db
    .select()
    .from(leanPrinciplesTable)
    .where(eq(leanPrinciplesTable.isActive, true))
    .orderBy(asc(leanPrinciplesTable.weekPosition));
  const [lastPin] = await db.execute<{ principle_id: number; week_start: string }>(sql`
    SELECT principle_id, to_char(week_start, 'YYYY-MM-DD') AS week_start FROM lean_week_focus
    WHERE week_start < ${weekStart} ORDER BY week_start DESC LIMIT 1
  `).then(r => r.rows);
  if (lastPin) {
    const lessons = await db
      .select({ principleId: leanExamplesTable.principleId, count: sql<number>`COUNT(*)::int` })
      .from(leanExamplesTable)
      .where(eq(leanExamplesTable.isActive, true))
      .groupBy(leanExamplesTable.principleId);
    const lessonCount = new Map(lessons.map(l => [l.principleId, Number(l.count)]));
    const plan = actives
      .filter(p => p.title !== ON_DEMAND_PRINCIPLE_TITLE)
      .map(p => ({ ...p, lessonCount: lessonCount.get(p.id) ?? 0 }));
    const weeksAfter = Math.round((new Date(`${weekStart}T00:00:00Z`).getTime() - new Date(`${lastPin.week_start}T00:00:00Z`).getTime()) / (7 * 86_400_000));
    const step = followOnDetail(plan, lastPin.principle_id, weeksAfter);
    const next = step?.week ?? null;
    // What the plan says comes next, even if it isn't written yet: the
    // founder's to-do asks for that one to be written.
    const planned = plannedWeek(plan, lastPin.principle_id, weeksAfter);
    // wrapped = it only got here by running off the end of the plan.
    if (next) return { principle: next, planned: planned ?? next, source: "curriculum" as const, wrapped: step!.wrapped };
  }

  // With no pin to follow, only LOCKED weeks are taught (migration 0057). A
  // week being written in the curriculum planner sits in the plan as a draft —
  // it must not reach a morning meeting, and it must not shift the rotation of
  // the weeks that are ready, which is why it's filtered out here rather than
  // at the edges.
  const rotation = actives.filter(p => p.title !== ON_DEMAND_PRINCIPLE_TITLE && p.status === "locked");
  if (rotation.length === 0) return { principle: null, planned: null, source: "curriculum" as const, wrapped: false };

  const [anchorRow] = await db
    .select({ value: appSettingsTable.value })
    .from(appSettingsTable)
    .where(eq(appSettingsTable.key, "lean_curriculum_start_date"))
    .limit(1);
  const anchorMonday = mondayOf(anchorRow?.value ?? londonDateString());
  const weeks = Math.max(0, Math.round(
    (new Date(`${weekStart}T00:00:00Z`).getTime() - new Date(`${anchorMonday}T00:00:00Z`).getTime()) / (7 * 86_400_000),
  ));
  const principle = rotation[weeks % rotation.length];
  return { principle, planned: principle, source: "curriculum" as const, wrapped: weeks >= rotation.length };
}

/** Picks today's default lesson — WEEKLY focus, daily variety.
 *  One principle is the theme for the whole week (Mon–Sun): either the
 *  host's explicit pick for that week (lean_week_focus — "next week we're
 *  doing Leave It Better Than You Found It") or the curriculum walked one
 *  principle per week from the anchor. Within the week, the principle's
 *  examples rotate by weekday so a rich theme still varies day to day —
 *  this deliberately replaces the every-example-daily rotation (which
 *  changed topic every morning) while avoiding the older repeat problem
 *  by cycling examples inside the theme. Host can still override a single
 *  day on the meeting slide via configJson.exampleId / the library picker. */
async function getTodayPrincipleAndExample(forDateIso?: string) {
  const todayIso = forDateIso ?? londonDateString();
  const weekStart = mondayOf(todayIso);
  const { principle } = await getWeekFocusPrinciple(weekStart);
  if (!principle) return { principle: null, example: null };

  const examples = await db
    .select()
    .from(leanExamplesTable)
    .where(and(eq(leanExamplesTable.principleId, principle.id), eq(leanExamplesTable.isActive, true)))
    .orderBy(asc(leanExamplesTable.orderPosition));
  if (examples.length === 0) return { principle, example: null };

  const dayIdx = (new Date(`${todayIso}T00:00:00Z`).getUTCDay() + 6) % 7; // Mon=0
  return { principle, example: examples[dayIdx % examples.length] };
}

/** Backwards-compat shim — returns the legacy lean_lessons-shaped row
 *  the dashboard already exposes. New code reads principle/example
 *  directly. */
async function getTodayLessonLegacy(forDateIso?: string) {
  const { principle, example } = await getTodayPrincipleAndExample(forDateIso);
  if (!principle || !example) return null;
  return {
    id: example.id,
    weekNumber: principle.weekPosition,
    title: example.title,
    summary: example.summary,
    explanationMd: example.explanationMd,
    whatToShowMd: example.whatToShowMd,
    deliveryNotesMd: example.deliveryNotesMd,
    videoUrl: example.videoUrl,
    diagram: example.diagram ?? null,
    imageUrl: example.imageUrl ?? null,
    principleId: principle.id,
    principleTitle: principle.title,
  };
}

/** Clones the default template's slide rows into a meeting. Idempotent:
 *  no-op if the meeting already has any slides. Returns the resulting
 *  slide list ordered by orderPosition. */
async function cloneTemplateSlidesIfEmpty(meetingId: number) {
  const existing = await db
    .select({ id: meetingSlidesTable.id })
    .from(meetingSlidesTable)
    .where(eq(meetingSlidesTable.meetingId, meetingId))
    .limit(1);
  if (existing.length > 0) return;

  const [defaultTpl] = await db
    .select({ id: meetingTemplatesTable.id })
    .from(meetingTemplatesTable)
    .where(eq(meetingTemplatesTable.isDefault, true))
    .limit(1);
  if (!defaultTpl) return;

  const tplSlides = await db
    .select()
    .from(templateSlidesTable)
    .where(eq(templateSlidesTable.templateId, defaultTpl.id))
    .orderBy(asc(templateSlidesTable.orderPosition));
  if (tplSlides.length === 0) return;

  await db.insert(meetingSlidesTable).values(
    tplSlides.map((s) => ({
      meetingId,
      kind: s.kind,
      title: s.title,
      orderPosition: s.orderPosition,
      contentMd: s.contentMd,
      configJson: s.configJson,
    })),
  );
}

/** The day's slides for the runner.
 *
 *  Columns are listed explicitly rather than `select()`-ing the row: slides
 *  now carry a photo as bytea (migration 0062), and a bare select would ship
 *  every image inline with the dashboard payload on every poll. The runner
 *  only needs to know a photo EXISTS — it loads the bytes from
 *  /slides/:id/photo, where the browser can cache them. */
async function fetchMeetingSlides(meetingId: number) {
  const slides = await db
    .select({
      id: meetingSlidesTable.id,
      meetingId: meetingSlidesTable.meetingId,
      kind: meetingSlidesTable.kind,
      title: meetingSlidesTable.title,
      orderPosition: meetingSlidesTable.orderPosition,
      contentMd: meetingSlidesTable.contentMd,
      configJson: meetingSlidesTable.configJson,
      hasPhoto: sql<boolean>`${meetingSlidesTable.photo} IS NOT NULL`,
      photoCaption: meetingSlidesTable.photoCaption,
      createdAt: meetingSlidesTable.createdAt,
      updatedAt: meetingSlidesTable.updatedAt,
    })
    .from(meetingSlidesTable)
    .where(eq(meetingSlidesTable.meetingId, meetingId))
    .orderBy(asc(meetingSlidesTable.orderPosition));

  // Presentation blocks ride along as metadata only (never the media
  // bytes — same rule as slide photos): the runner streams each block's
  // media lazily from /slide-blocks/:id/media.
  const blocksBySlide = new Map<number, Array<{ id: number; kind: string; content: string | null; mediaMime: string | null; position: number }>>();
  if (slides.length > 0) {
    const blocks = await db
      .select({
        id: meetingSlideBlocksTable.id,
        slideId: meetingSlideBlocksTable.slideId,
        kind: meetingSlideBlocksTable.kind,
        content: meetingSlideBlocksTable.content,
        mediaMime: meetingSlideBlocksTable.mediaMime,
        position: meetingSlideBlocksTable.position,
      })
      .from(meetingSlideBlocksTable)
      .where(inArray(meetingSlideBlocksTable.slideId, slides.map(s => s.id)))
      .orderBy(asc(meetingSlideBlocksTable.position), asc(meetingSlideBlocksTable.id));
    for (const b of blocks) {
      const list = blocksBySlide.get(b.slideId) ?? [];
      list.push({ id: b.id, kind: b.kind, content: b.content, mediaMime: b.mediaMime, position: b.position });
      blocksBySlide.set(b.slideId, list);
    }
  }
  return slides.map(s => ({ ...s, blocks: blocksBySlide.get(s.id) ?? [] }));
}

function isoDateMinusDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().split("T")[0];
}

/** Rota positions of lines made outside the main kitchen, from the team
 *  efficiency line-positions setting. Empty (nobody filtered) if unset. */
async function loadSeparateKitchenPositions(): Promise<Set<string>> {
  const r = await db.execute<{ key: string; value: unknown }>(sql`
    SELECT key, value FROM team_efficiency_settings WHERE key = 'line_positions'
  `);
  return separateKitchenPositions(parseTeamEfficiencySettings(r.rows).linePositions);
}

// ── "Who's On Today" — station assignments from the Planday rota ──────────
// Maps rota positions onto planner stations via the editable
// station_assignments_mapping setting; unmapped positions land in an
// "extras" footer so nobody disappears from the slide. Self-contained
// endpoint (not part of /dashboard) because Planday costs a few round
// trips — the slide fetches it lazily with its own spinner.
router.get("/station-assignments", async (req: Request, res: Response) => {
  const dateStr = typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
    ? req.query.date
    : new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());

  try {
    const { isPlandayConfigured, getPlandayShifts, getPlandayEmployees, getPlandayPositions } = await import("../services/planday");
    if (!isPlandayConfigured()) {
      res.json({ available: false, reason: "Planday is not configured on this server.", date: dateStr, stations: [], extras: [] });
      return;
    }

    const [shifts, employees, positions] = await Promise.all([
      getPlandayShifts(dateStr, dateStr),
      getPlandayEmployees(),
      getPlandayPositions(),
    ]);

    const empById = new Map(employees.map(e => [e.id, e]));
    const posById = new Map(positions.map(p => [p.id, p]));

    // Mapping: { stations: [{ title, positions: string[], hideWhenEmpty? }] }
    // later: a shift that starts after the morning meeting (packing, wrapping)
    // — shown below a line, apart from those who should be in already
    // (Graeme, 1 Dec 2026).
    let mapping: { stations: Array<{ title: string; positions: string[]; hideWhenEmpty?: boolean; later?: boolean }> } = { stations: [] };
    const [mapRow] = await db.select({ value: appSettingsTable.value })
      .from(appSettingsTable)
      .where(eq(appSettingsTable.key, "station_assignments_mapping"));
    try {
      if (mapRow?.value) mapping = JSON.parse(mapRow.value);
    } catch { /* fall through with empty mapping — everything lands in extras */ }

    // The fried chicken team works in a separate facility and doesn't attend
    // the meeting (Graeme, 2026-10-12): their positions (the founder's
    // line-positions setting) are left off the slide — no station row, not
    // in "Also in today", not in the clocked-in tally.
    const separate = await loadSeparateKitchenPositions().catch(err => {
      console.warn("[morning-meetings] line positions unreadable — showing everyone:", err);
      return new Set<string>();
    });
    mapping = { stations: meetingRotaStations(mapping.stations ?? [], separate) };

    const positionToStation = new Map<string, string>();
    for (const st of mapping.stations ?? []) {
      for (const p of st.positions ?? []) positionToStation.set(p.trim().toLowerCase(), st.title);
    }

    // Punch state comes free with the rota. Planday's Scheduling API stamps
    // each shift with a status — "Assigned" until the person clocks in, then
    // "PunchclockStarted", then "PunchclockFinished" once they clock out.
    // (Verified against the live portal, 2026-08-21.) No Punchclock API and
    // no extra token scopes are involved: we were already fetching this field
    // and throwing it away.
    const punchStateOf = (status: string | null | undefined): "in" | "finished" | "not-in" => {
      const s = (status ?? "").toLowerCase();
      if (s.includes("started")) return "in";
      if (s.includes("finished")) return "finished";
      return "not-in";
    };

    // "Late" is only meaningful once the shift has actually begun, so it is
    // decided here against London time rather than in the browser, where a
    // tablet with a wrong clock could accuse someone of being late.
    const nowHhmm = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hour12: false,
    }).format(new Date());
    const isToday = dateStr === new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());

    type Person = {
      name: string; start: string | null; end: string | null; position: string;
      punch: "in" | "finished" | "not-in"; late: boolean;
    };
    const byStation = new Map<string, Person[]>();
    const extras: Person[] = [];

    for (const s of shifts) {
      const emp = s.employeeId != null ? empById.get(s.employeeId) : undefined;
      const posName = s.positionId != null ? (posById.get(s.positionId)?.name ?? null) : null;
      if (isSeparateKitchenPosition(posName, separate)) continue;
      const start = s.startDateTime?.slice(11, 16) ?? null;
      const punch = punchStateOf(s.status);
      const person: Person = {
        name: emp ? `${emp.firstName ?? ""} ${emp.lastName ?? ""}`.trim() || "Unassigned" : "Unassigned",
        start,
        end: s.endDateTime?.slice(11, 16) ?? null,
        position: posName ?? "No position",
        punch,
        // Rostered, start time gone, still not clocked in. Only ever flagged
        // on today — yesterday's no-shows aren't news at the morning meeting.
        late: isToday && punch === "not-in" && start != null && start < nowHhmm,
      };
      const station = posName ? positionToStation.get(posName.trim().toLowerCase()) : undefined;
      if (station) {
        if (!byStation.has(station)) byStation.set(station, []);
        byStation.get(station)!.push(person);
      } else {
        extras.push(person);
      }
    }

    const stations = (mapping.stations ?? [])
      .map(st => ({
        title: st.title,
        people: (byStation.get(st.title) ?? []).sort((a, b) => (a.start ?? "").localeCompare(b.start ?? "")),
        hideWhenEmpty: !!st.hideWhenEmpty,
        later: !!st.later,
      }))
      .filter(st => st.people.length > 0 || !st.hideWhenEmpty);

    extras.sort((a, b) => a.position.localeCompare(b.position) || a.name.localeCompare(b.name));

    res.json({ available: true, date: dateStr, stations, extras });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[morning-meetings] station-assignments error:", msg);
    res.json({ available: false, reason: "Could not reach Planday.", date: dateStr, stations: [], extras: [] });
  }
});

router.get("/dashboard", async (_req: Request, res: Response) => {
  try {
    const today = londonDateString();
    // The previous DISPATCH day by weekday rule (Mon–Fri minus non-dispatch
    // dates). Still returned as `yesterday` for older clients; the numbers
    // slide now uses `lastProductionDay` below, which is found from the data.
    const yesterday = await getPreviousDispatchDayAsync(today);
    // "Tomorrow" means the next PACK day, not the next calendar day: the
    // Friday-afternoon pack report sizes Monday's pack, and calendar-tomorrow
    // pointed it at an (empty) Saturday dispatch, showing 0 to dispatch all
    // Friday afternoon. Same walk as `yesterday`: Mon–Fri minus non-dispatch
    // dates, so bank-holiday Mondays are skipped too.
    const tomorrow = await getNextDispatchDayAsync(today);
    // The despatch day after that — the pack report's third page (Graeme,
    // 2 Dec 2026: "go to a third day as well").
    const dayAfter = await getNextDispatchDayAsync(tomorrow);

    // ── Today's special ─────────────────────────────────────────────
    const [special] = await db
      .select({ id: recipesTable.id, name: recipesTable.name })
      .from(recipesTable)
      .where(eq(recipesTable.isCurrentSpecial, true))
      .limit(1);

    // ── Today's production plan items (already category-sorted: Mac
    //    & Cheese first, then orderPosition) ─────────────────────────
    const [todayPlan] = await db
      .select({ id: productionPlansTable.id })
      .from(productionPlansTable)
      .where(eq(productionPlansTable.planDate, today))
      .limit(1);
    let todayPlanItems: Array<{ itemId: number; recipeId: number; recipeName: string; recipeColor: string | null; batchesTarget: number; recipeCategory: string | null; excludeFromKpis?: boolean; eightPackBagCount: number; status: string }> = [];
    // ── The day in two big numbers for the opening slide (Graeme,
    //    2026-09-02): batches being made today (calzones and mac cheese
    //    split, per the house rule) and orders being packed. Orders going
    //    out today are tagged with TOMORROW's delivery date (APC is
    //    overnight); same-day collections carry today's date plus a
    //    Collection tag. Cancelled orders don't count.
    const tomorrowIso = (() => {
      const d = new Date(`${today}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() + 1);
      return d.toISOString().slice(0, 10);
    })();
    const ordersToPackRows = await db.execute<{ n: string }>(sql`
      SELECT COUNT(*) AS n FROM shopify_orders_cache
      WHERE payload->>'cancelled_at' IS NULL
        AND (
          payload->>'tags' LIKE ${"%" + tomorrowIso + "%"}
          OR (payload->>'tags' LIKE ${"%" + today + "%"} AND payload->>'tags' ILIKE '%collection%')
        )
    `);
    const ordersToPack = Number((ordersToPackRows.rows ?? [])[0]?.n ?? 0);
    if (todayPlan) {
      todayPlanItems = await db
        .select({
          itemId: productionPlanItemsTable.id,
          recipeId: productionPlanItemsTable.recipeId,
          recipeName: recipesTable.name,
          recipeColor: recipesTable.color,
          batchesTarget: productionPlanItemsTable.batchesTarget,
          recipeCategory: recipesTable.category,
          excludeFromKpis: recipesTable.excludeFromKpis,
          eightPackBagCount: productionPlanItemsTable.eightPackBagCount,
          status: productionPlanItemsTable.status,
        })
        .from(productionPlanItemsTable)
        .innerJoin(recipesTable, eq(productionPlanItemsTable.recipeId, recipesTable.id))
        .where(eq(productionPlanItemsTable.planId, todayPlan.id))
        .orderBy(
          sql`CASE WHEN ${recipesTable.category} = 'Macaroni Cheese' THEN 0 ELSE 1 END`,
          productionPlanItemsTable.orderPosition,
        );
    }
    // "Calzone batches" means the calzone category, not merely non-mac —
    // a dessert batch (cinnamon buns, brownies) is neither and counts in
    // neither number.
    const catOf = (category: string | null) => (category ?? "").toLowerCase();
    const dayNumbers = {
      calzoneBatches: todayPlanItems.filter(i => catOf(i.recipeCategory).includes("calzone")).reduce((s, i) => s + (i.batchesTarget ?? 0), 0),
      macCheeseBatches: todayPlanItems.filter(i => catOf(i.recipeCategory) === "macaroni cheese").reduce((s, i) => s + (i.batchesTarget ?? 0), 0),
      ordersToPack,
    };

    // ── Last production day's KPIs + 7-production-day trend ─────────
    // "Last production" (Graeme, 2026-10-22), found from the data: the most
    // recent day before today the main kitchen actually made anything, so
    // weekends, days off and bank holidays drop out on their own. The
    // headline tiles are simply the last day of the trend series — one
    // calculation, so the big number and the sparkline can't disagree.
    // (The end-of-day meeting still means TODAY and is unchanged.)
    // 14 production days: the slide's trend is the last 7 days' average
    // against the 7 before (Graeme, 2026-10-26), and its line is the rolling
    // 7-day average, which needs the 6 days before the first point.
    const lastProduction = await loadLastProductionKpis(today, 14).catch(err => {
      console.warn("[morning-meeting] last production KPIs failed:", err);
      return null;
    });
    const lastProductionDay = lastProduction?.lastProductionDay ?? null;
    const lastDay = lastProductionDay ? lastProduction!.byDay.get(lastProductionDay) : undefined;
    const wonkyCount = lastDay?.wonkyCount ?? 0;
    const dogBinCount = lastDay?.dogBinCount ?? 0;
    const shortCount = lastDay?.shortCount ?? 0;
    const leftoverFillingGrams = lastDay?.leftoverFillingGrams ?? 0;
    const builderBatchesPerHour = lastDay?.builderBatchesPerHour ?? null;
    const packingBatchesPerHour = lastDay?.packingBatchesPerHour ?? null;
    const improvementsCompleted = lastDay ? lastDay.improvementsCompleted : null;
    const yesterdayBatchesTotal = lastDay?.batchesTarget ?? 0;
    const lastDefects = lastDay ? lastDay.defects : null;

    // ── Tomorrow's non-core production (Test Product Prep slide) ────
    // Anything on tomorrow's plan that isn't a core menu item needs
    // attention today — test boxes, one-off specials, R&D batches.
    // Core items are routine and don't need calling out in the
    // morning huddle.
    const [tomorrowPlan] = await db
      .select({ id: productionPlansTable.id })
      .from(productionPlansTable)
      .where(eq(productionPlansTable.planDate, tomorrow))
      .limit(1);
    let tomorrowNonCoreItems: Array<{ recipeId: number; recipeName: string; recipeColor: string | null; batchesTarget: number; recipeCategory: string | null; isCoreMenu: boolean }> = [];
    // Full item list for tomorrow's plan, same shape and ordering as
    // todayPlanItems. The pack report flips to tomorrow's dispatch after 3pm —
    // its production columns must flip to tomorrow's PLAN with it, or the
    // table compares tomorrow's orders against today's make (Graeme,
    // 2026-08-13).
    let tomorrowPlanItems: typeof todayPlanItems = [];
    if (tomorrowPlan) {
      tomorrowPlanItems = await db
        .select({
          itemId: productionPlanItemsTable.id,
          recipeId: productionPlanItemsTable.recipeId,
          recipeName: recipesTable.name,
          recipeColor: recipesTable.color,
          batchesTarget: productionPlanItemsTable.batchesTarget,
          recipeCategory: recipesTable.category,
          eightPackBagCount: productionPlanItemsTable.eightPackBagCount,
          status: productionPlanItemsTable.status,
        })
        .from(productionPlanItemsTable)
        .innerJoin(recipesTable, eq(productionPlanItemsTable.recipeId, recipesTable.id))
        .where(eq(productionPlanItemsTable.planId, tomorrowPlan.id))
        .orderBy(
          sql`CASE WHEN ${recipesTable.category} = 'Macaroni Cheese' THEN 0 ELSE 1 END`,
          productionPlanItemsTable.orderPosition,
        );
      // Main kitchen only — fried chicken isn't core menu but it isn't a
      // test product either (separate facility; see lib/meeting-scope).
      tomorrowNonCoreItems = testProductPrepItems(await db
        .select({
          recipeId: productionPlanItemsTable.recipeId,
          recipeName: recipesTable.name,
          recipeColor: recipesTable.color,
          batchesTarget: productionPlanItemsTable.batchesTarget,
          recipeCategory: recipesTable.category,
          isCoreMenu: recipesTable.isCoreMenu,
        })
        .from(productionPlanItemsTable)
        .innerJoin(recipesTable, eq(productionPlanItemsTable.recipeId, recipesTable.id))
        .where(and(
          eq(productionPlanItemsTable.planId, tomorrowPlan.id),
          eq(recipesTable.isCoreMenu, false),
        ))
        .orderBy(productionPlanItemsTable.orderPosition));
    }

    // The plan for the despatch day after tomorrow, same shape and order —
    // the pack report's third page.
    const [dayAfterPlan] = await db
      .select({ id: productionPlansTable.id })
      .from(productionPlansTable)
      .where(eq(productionPlansTable.planDate, dayAfter))
      .limit(1);
    let dayAfterPlanItems: typeof todayPlanItems = [];
    if (dayAfterPlan) {
      dayAfterPlanItems = await db
        .select({
          itemId: productionPlanItemsTable.id,
          recipeId: productionPlanItemsTable.recipeId,
          recipeName: recipesTable.name,
          recipeColor: recipesTable.color,
          batchesTarget: productionPlanItemsTable.batchesTarget,
          recipeCategory: recipesTable.category,
          eightPackBagCount: productionPlanItemsTable.eightPackBagCount,
          status: productionPlanItemsTable.status,
        })
        .from(productionPlanItemsTable)
        .innerJoin(recipesTable, eq(productionPlanItemsTable.recipeId, recipesTable.id))
        .where(eq(productionPlanItemsTable.planId, dayAfterPlan.id))
        .orderBy(
          sql`CASE WHEN ${recipesTable.category} = 'Macaroni Cheese' THEN 0 ELSE 1 END`,
          productionPlanItemsTable.orderPosition,
        );
    }

    // ── Today's deliveries ─────────────────────────────────────────
    const todayDeliveries = await db
      .select({
        id: purchaseOrdersTable.id,
        supplierName: suppliersTable.name,
        status: purchaseOrdersTable.status,
      })
      .from(purchaseOrdersTable)
      .innerJoin(suppliersTable, eq(purchaseOrdersTable.supplierId, suppliersTable.id))
      .where(eq(purchaseOrdersTable.expectedDeliveryDate, today));

    // ── Open safety issues (andon with category=safety, not yet resolved) ─
    const safetyIssues = await db
      .select({
        id: andonIssuesTable.id,
        category: andonIssuesTable.category,
        severity: andonIssuesTable.severity,
        description: andonIssuesTable.description,
        createdAt: andonIssuesTable.createdAt,
      })
      .from(andonIssuesTable)
      .where(and(
        eq(andonIssuesTable.category, "safety"),
        isNull(andonIssuesTable.resolvedAt),
      ))
      .orderBy(desc(andonIssuesTable.createdAt))
      .limit(10);

    // ── Improvements required — the IDEAS list only (Graeme, 2026-09-02:
    //    "just the improvement idea logs"). Work that's already been done
    //    and is waiting for a sign-off belongs on the Recent Improvements
    //    slide's story, not in the to-do pile the meeting looks at. ─────
    const improvementsRequired = await db
      .select({
        id: improvementSubmissionsTable.id,
        title: improvementSubmissionsTable.title,
        description: improvementSubmissionsTable.description,
        assignedToName: improvementSubmissionsTable.assignedToName,
        createdAt: improvementSubmissionsTable.createdAt,
      })
      .from(improvementSubmissionsTable)
      .where(notInArray(improvementSubmissionsTable.progressStatus, ["complete", "awaiting_approval"]))
      .orderBy(desc(improvementSubmissionsTable.createdAt))
      .limit(10);

    // ── Recently completed improvements (for the "Recent Improvements"
    //    meeting slide). Newest completions first. ─────────────────────
    const recentImprovements = await db
      .select({
        id: improvementSubmissionsTable.id,
        title: improvementSubmissionsTable.title,
        description: improvementSubmissionsTable.description,
        updatedAt: improvementSubmissionsTable.updatedAt,
      })
      .from(improvementSubmissionsTable)
      .where(eq(improvementSubmissionsTable.progressStatus, "complete"))
      .orderBy(desc(improvementSubmissionsTable.updatedAt))
      .limit(8);

    // ── SOPs updated in the last 7 days ────────────────────────────
    // Reads from the new standards_sops table (the Standards & SOPs
    // dialog writes here). The legacy risk_assessments table still
    // exists but is no longer authored against, so checking it here
    // missed every new SOP.
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
    const recentSops = await db.execute<{ id: number; title: string; updated_at: Date }>(sql`
      SELECT id, title, updated_at
      FROM standards_sops
      WHERE updated_at >= ${sevenDaysAgo.toISOString()}
      ORDER BY updated_at DESC
      LIMIT 20
    `);

    // ── Today's lean lesson — picks this week's principle + today's
    //    example by default, but honors the per-meeting exampleId
    //    override so the host can swap to a different example from the
    //    Lesson slide without changing tomorrow's auto-rotation ──────
    let lesson = await getTodayLessonLegacy();
    const [maybeMeetingForLesson] = await db
      .select({ exampleId: morningMeetingsTable.exampleId })
      .from(morningMeetingsTable)
      .where(eq(morningMeetingsTable.meetingDate, today))
      .limit(1);
    if (maybeMeetingForLesson?.exampleId) {
      const [override] = await db
        .select({
          id: leanExamplesTable.id,
          title: leanExamplesTable.title,
          summary: leanExamplesTable.summary,
          explanationMd: leanExamplesTable.explanationMd,
          whatToShowMd: leanExamplesTable.whatToShowMd,
          deliveryNotesMd: leanExamplesTable.deliveryNotesMd,
          videoUrl: leanExamplesTable.videoUrl,
          diagram: leanExamplesTable.diagram,
          imageUrl: leanExamplesTable.imageUrl,
          principleId: leanExamplesTable.principleId,
          principleTitle: leanPrinciplesTable.title,
          weekPosition: leanPrinciplesTable.weekPosition,
        })
        .from(leanExamplesTable)
        .innerJoin(leanPrinciplesTable, eq(leanPrinciplesTable.id, leanExamplesTable.principleId))
        .where(eq(leanExamplesTable.id, maybeMeetingForLesson.exampleId))
        .limit(1);
      if (override) {
        lesson = {
          id: override.id,
          weekNumber: override.weekPosition,
          title: override.title,
          summary: override.summary,
          explanationMd: override.explanationMd,
          whatToShowMd: override.whatToShowMd,
          deliveryNotesMd: override.deliveryNotesMd,
          videoUrl: override.videoUrl,
          diagram: override.diagram ?? null,
          imageUrl: override.imageUrl ?? null,
          principleId: override.principleId,
          principleTitle: override.principleTitle,
        };
      }
    }

    // ── Existing meeting record + its slide list. Slides live in DB
    //    now; the runner reads from `slides` instead of a hardcoded
    //    array. Auto-clone the default template the first time anyone
    //    interacts with today's meeting (handled by /start), so by the
    //    time the slideshow opens this list is always populated ────
    // Select explicit columns (NOT the gratitude_photo bytea) so the heavy
    // dashboard poll never drags the image bytes along. The slide loads the
    // photo lazily from its own streaming endpoint when hasGratitudePhoto.
    const [meeting] = await db
      .select({
        id: morningMeetingsTable.id,
        hostName: morningMeetingsTable.hostName,
        lessonId: morningMeetingsTable.lessonId,
        exampleId: morningMeetingsTable.exampleId,
        startedAt: morningMeetingsTable.startedAt,
        endedAt: morningMeetingsTable.endedAt,
        gratitudeCaption: morningMeetingsTable.gratitudeCaption,
        gratitudeSeed: morningMeetingsTable.gratitudeSeed,
        trialWelcome: morningMeetingsTable.trialWelcome,
        // Its own photo, or the host's library picture chosen for the day.
        hasGratitudePhoto: sql<boolean>`${morningMeetingsTable.gratitudePhoto} IS NOT NULL OR ${morningMeetingsTable.gratitudeLibraryPhotoId} IS NOT NULL`,
        gratitudeFromLibrary: sql<boolean>`${morningMeetingsTable.gratitudePhoto} IS NULL AND ${morningMeetingsTable.gratitudeLibraryPhotoId} IS NOT NULL`,
      })
      .from(morningMeetingsTable)
      .where(eq(morningMeetingsTable.meetingDate, today))
      .limit(1);

    let gratitude: Array<{ id: number; fromName: string; toName: string | null; content: string }> = [];
    let slides: Awaited<ReturnType<typeof fetchMeetingSlides>> = [];
    if (meeting) {
      slides = await fetchMeetingSlides(meeting.id);
      gratitude = await db
        .select({
          id: meetingGratitudeTable.id,
          fromName: meetingGratitudeTable.fromName,
          toName: meetingGratitudeTable.toName,
          content: meetingGratitudeTable.content,
        })
        .from(meetingGratitudeTable)
        .where(eq(meetingGratitudeTable.meetingId, meeting.id))
        .orderBy(desc(meetingGratitudeTable.createdAt));
    }

    res.json({
      today,
      yesterday,
      special,
      todayPlan: {
        id: todayPlan?.id ?? null,
        items: todayPlanItems,
      },
      tomorrowPlan: {
        id: tomorrowPlan?.id ?? null,
        items: tomorrowPlanItems,
      },
      dayAfter,
      dayAfterPlan: {
        id: dayAfterPlan?.id ?? null,
        items: dayAfterPlanItems,
      },
      yesterdayKpis: {
        wonkyCount,
        // Thrown away — a separate figure from wonkies, never added to them.
        dogBinCount,
        shortCount,
        leftoverFillingGrams,
        builderBatchesPerHour,
        packingBatchesPerHour,
        // The room's score leads the packing tile; packs wrapped/hr sits
        // under it with boxes/hr (Graeme, 20 Nov 2026).
        room: lastDay?.room ?? null,
        wrappingPacksPerHour: lastDay?.wrappingPacksPerHour ?? null,
        teamEfficiency: lastDay?.teamEfficiency ?? null,
        improvementsCompleted,
        batchesTarget: yesterdayBatchesTotal,
        // Wonkies + dog bins + recorded defects, as a % of packs made.
        defects: lastDefects,
      },
      // The day those numbers are for — null when there's no production
      // history yet (the slide shows an empty state) — and each KPI over the
      // last 7 production days, oldest first, ending on that day.
      lastProductionDay,
      kpiTrend: lastProduction ? { days: lastProduction.days, series: lastProduction.series } : null,
      dayNumbers,
      tomorrow,
      tomorrowNonCoreItems,
      todayDeliveries,
      safetyIssues,
      improvementsRequired,
      // Back-compat alias so any cached/older client still renders.
      struggles: improvementsRequired,
      recentImprovements,
      recentSops: (recentSops.rows ?? recentSops).map((r: any) => ({
        id: r.id,
        title: r.title,
        updatedAt: r.updated_at,
      })),
      lesson,
      meeting: meeting
        ? {
            id: meeting.id,
            hostName: meeting.hostName,
            startedAt: meeting.startedAt.toISOString(),
            endedAt: meeting.endedAt?.toISOString() ?? null,
            lessonId: meeting.lessonId,
            exampleId: meeting.exampleId ?? null,
            gratitudeCaption: meeting.gratitudeCaption ?? null,
            gratitudeSeed: meeting.gratitudeSeed ?? null,
            trialWelcome: meeting.trialWelcome ?? null,
            hasGratitudePhoto: Boolean(meeting.hasGratitudePhoto),
            gratitudeFromLibrary: Boolean(meeting.gratitudeFromLibrary),
          }
        : null,
      slides: slides.map((s) => ({
        id: s.id,
        kind: s.kind,
        title: s.title,
        orderPosition: s.orderPosition,
        contentMd: s.contentMd,
        configJson: s.configJson,
        hasPhoto: s.hasPhoto,
        photoCaption: s.photoCaption,
        blocks: s.blocks,
      })),
      gratitude,
    });
  } catch (err: any) {
    console.error("[morning-meetings] dashboard error:", err);
    res.status(500).json({ error: err.message ?? String(err) });
  }
});

/** Start (or reuse) today's meeting. The host sets their name; if the
 *  meeting record already exists the host name is updated so a second
 *  person can take over mid-meeting. */
router.post("/start", async (req: Request, res: Response) => {
  try {
    const { hostName, exampleId } = req.body as { hostName?: string; exampleId?: number };
    const today = londonDateString();
    const userId = (req.session as any)?.userId ?? null;
    let resolvedName = hostName?.trim();
    if (!resolvedName && userId) {
      const [u] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, userId));
      resolvedName = u?.name ?? null;
    }
    if (!resolvedName) {
      res.status(400).json({ error: "hostName is required when no logged-in user" });
      return;
    }
    const [row] = await db
      .insert(morningMeetingsTable)
      .values({
        meetingDate: today,
        hostUserId: userId,
        hostName: resolvedName,
        exampleId: exampleId ?? null,
      })
      .onConflictDoUpdate({
        target: morningMeetingsTable.meetingDate,
        set: {
          hostUserId: userId,
          hostName: resolvedName,
          exampleId: exampleId ?? null,
        },
      })
      .returning();
    // First time today's meeting is started → clone the default
    // template's slides in. Reusing an existing meeting is a no-op
    // (cloneTemplateSlidesIfEmpty short-circuits when slides exist),
    // so this is also safe when a second person takes over the host
    // role mid-meeting.
    await cloneTemplateSlidesIfEmpty(row.id);
    // The host's own photo library fills the gratitude slide when the day
    // has no photo yet (Graeme, 8 Dec 2026). Once chosen it stays.
    await assignLibraryPhotoQuietly(row.id, userId);
    res.json({ id: row.id, hostName: row.hostName, meetingDate: row.meetingDate });
  } catch (err: any) {
    console.error("[morning-meetings] start error:", err);
    res.status(500).json({ error: err.message ?? String(err) });
  }
});

/** End the meeting — records the end timestamp so we can track average
 *  duration across days. */
router.post("/:id/end", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid meeting id" }); return; }
  await db
    .update(morningMeetingsTable)
    .set({ endedAt: new Date() })
    .where(eq(morningMeetingsTable.id, id));
  res.json({ ok: true });
});

/** Add a gratitude shout-out captured live during the meeting. */
router.post("/:id/gratitude", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const { fromName, toName, content } = req.body as { fromName: string; toName?: string; content: string };
  if (!id || !fromName || !content) {
    res.status(400).json({ error: "fromName and content are required" });
    return;
  }
  const [row] = await db
    .insert(meetingGratitudeTable)
    .values({ meetingId: id, fromName, toName: toName ?? null, content })
    .returning();
  res.status(201).json(row);
});

/** Upload (or replace) the gratitude-slide photo for a meeting. Multipart:
 *  `file` (image) required, `caption` (text) optional. Stored inline as bytea
 *  on the meeting row, so it's naturally per-day. */
router.post("/:id/gratitude-photo", photoUpload.single("file"), async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid meeting id" }); return; }
  if (!req.file) { res.status(400).json({ error: "No file uploaded" }); return; }
  const mime = req.file.mimetype;
  if (!GRATITUDE_IMAGE_MIMES.includes(mime)) {
    res.status(400).json({ error: "Unsupported image type. Use JPEG, PNG, WebP, GIF or HEIC." });
    return;
  }
  // multer already caps at 10MB, but guard explicitly in case the limit ever changes.
  if (req.file.size > 10 * 1024 * 1024) { res.status(400).json({ error: "Image too large (max 10MB)." }); return; }
  const captionRaw = typeof req.body?.caption === "string" ? req.body.caption.trim() : "";
  const caption = captionRaw.length > 0 ? captionRaw.slice(0, 300) : null;
  const [row] = await db
    .update(morningMeetingsTable)
    .set({ gratitudePhoto: req.file.buffer, gratitudePhotoMime: mime, gratitudeCaption: caption })
    .where(eq(morningMeetingsTable.id, id))
    .returning({ id: morningMeetingsTable.id });
  if (!row) { res.status(404).json({ error: "Meeting not found" }); return; }
  res.status(201).json({ ok: true, hasGratitudePhoto: true, gratitudeCaption: caption });
});

/** Update just the caption (without re-uploading the photo). */
router.patch("/:id/gratitude-caption", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid meeting id" }); return; }
  const captionRaw = typeof req.body?.caption === "string" ? req.body.caption.trim() : "";
  const caption = captionRaw.length > 0 ? captionRaw.slice(0, 300) : null;
  const [row] = await db
    .update(morningMeetingsTable)
    .set({ gratitudeCaption: caption })
    .where(eq(morningMeetingsTable.id, id))
    .returning({ id: morningMeetingsTable.id });
  if (!row) { res.status(404).json({ error: "Meeting not found" }); return; }
  res.json({ ok: true, gratitudeCaption: caption });
});

/** Shuffle the gratitude slide's fallback themed image: bump the seed so
 *  the day's deterministic pick changes. Only matters while no photo is
 *  uploaded — an uploaded photo always wins. */
router.post("/:id/gratitude-shuffle", validate(z.object({})), async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid meeting id" }); return; }
  const [row] = await db
    .update(morningMeetingsTable)
    .set({ gratitudeSeed: sql`COALESCE(${morningMeetingsTable.gratitudeSeed}, 0) + 1` })
    .where(eq(morningMeetingsTable.id, id))
    .returning({ id: morningMeetingsTable.id, gratitudeSeed: morningMeetingsTable.gratitudeSeed });
  if (!row) { res.status(404).json({ error: "Meeting not found" }); return; }
  res.json({ ok: true, gratitudeSeed: row.gratitudeSeed });
});

/** Trial-shift welcome names for the opening slide. Empty clears it — the
 *  slide then shows nothing at all. */
router.patch("/:id/trial-welcome", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid meeting id" }); return; }
  const raw = typeof req.body?.names === "string" ? req.body.names.trim() : "";
  const names = raw.length > 0 ? raw.slice(0, 200) : null;
  const [row] = await db
    .update(morningMeetingsTable)
    .set({ trialWelcome: names })
    .where(eq(morningMeetingsTable.id, id))
    .returning({ id: morningMeetingsTable.id });
  if (!row) { res.status(404).json({ error: "Meeting not found" }); return; }
  res.json({ ok: true, trialWelcome: names });
});

/** Remove the gratitude photo + caption — reverts the slide to the live
 *  themed fallback image. */
router.delete("/:id/gratitude-photo", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid meeting id" }); return; }
  await db
    .update(morningMeetingsTable)
    .set({ gratitudePhoto: null, gratitudePhotoMime: null, gratitudeCaption: null, gratitudeLibraryPhotoId: null })
    .where(eq(morningMeetingsTable.id, id));
  res.json({ ok: true, hasGratitudePhoto: false });
});

// ── Slide photos ────────────────────────────────────────────────────
// Any slide can carry a picture, not just gratitude (migration 0062): a
// reminder lands far better shown than described. Same storage and limits
// as the gratitude photo, just hung off the slide instead of the meeting.

/** Upload (or replace) the photo on one slide. Multipart: `file` (image)
 *  required, `caption` (text) optional. */
router.post("/slides/:slideId/photo", photoUpload.single("file"), async (req: Request, res: Response) => {
  const slideId = Number(req.params.slideId);
  if (!slideId) { res.status(400).json({ error: "Invalid slide id" }); return; }
  if (!req.file) { res.status(400).json({ error: "No file uploaded" }); return; }
  const mime = req.file.mimetype;
  if (!GRATITUDE_IMAGE_MIMES.includes(mime)) {
    res.status(400).json({ error: "Unsupported image type. Use JPEG, PNG, WebP, GIF or HEIC." });
    return;
  }
  if (req.file.size > 10 * 1024 * 1024) { res.status(400).json({ error: "Image too large (max 10MB)." }); return; }
  const captionRaw = typeof req.body?.caption === "string" ? req.body.caption.trim() : "";
  const caption = captionRaw.length > 0 ? captionRaw.slice(0, 300) : null;
  const [row] = await db
    .update(meetingSlidesTable)
    .set({ photo: req.file.buffer, photoMime: mime, photoCaption: caption, updatedAt: new Date() })
    .where(eq(meetingSlidesTable.id, slideId))
    .returning({ id: meetingSlidesTable.id });
  if (!row) { res.status(404).json({ error: "Slide not found" }); return; }
  res.status(201).json({ ok: true, hasPhoto: true, photoCaption: caption });
});

/** Stream one slide's photo. 404 when none uploaded. */
router.get("/slides/:slideId/photo", async (req: Request, res: Response) => {
  const slideId = Number(req.params.slideId);
  if (!slideId) { res.status(400).json({ error: "Invalid slide id" }); return; }
  const [row] = await db
    .select({ photo: meetingSlidesTable.photo, mime: meetingSlidesTable.photoMime })
    .from(meetingSlidesTable)
    .where(eq(meetingSlidesTable.id, slideId))
    .limit(1);
  if (!row || !row.photo) { res.status(404).json({ error: "No photo" }); return; }
  res.setHeader("Content-Type", row.mime ?? "image/jpeg");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.send(row.photo);
});

/** Remove a slide's photo, leaving the slide itself alone. */
router.delete("/slides/:slideId/photo", async (req: Request, res: Response) => {
  const slideId = Number(req.params.slideId);
  if (!slideId) { res.status(400).json({ error: "Invalid slide id" }); return; }
  const [row] = await db
    .update(meetingSlidesTable)
    .set({ photo: null, photoMime: null, photoCaption: null, updatedAt: new Date() })
    .where(eq(meetingSlidesTable.id, slideId))
    .returning({ id: meetingSlidesTable.id });
  if (!row) { res.status(404).json({ error: "Slide not found" }); return; }
  res.json({ ok: true, hasPhoto: false });
});

// ── Slide presentation blocks ───────────────────────────────────────
// A host can pin a big sentence, a photo, or a video to any slide on the
// day (Graeme, 2026-09-11) — the deck becomes editable like a
// presentation. Blocks live on the per-meeting slide copies, so each
// day's deck starts clean. Metadata travels with the dashboard slides;
// media streams lazily from /slide-blocks/:id/media.

const BLOCK_VIDEO_MIMES = ["video/mp4", "video/webm", "video/quicktime", "video/ogg"];
// Videos need more headroom than photos — a 30s iPhone clip is ~60MB.
const blockUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024 } });

/** The blocks on one slide, metadata only. */
router.get("/slides/:slideId/blocks", async (req: Request, res: Response) => {
  const slideId = Number(req.params.slideId);
  if (!slideId) { res.status(400).json({ error: "Invalid slide id" }); return; }
  const rows = await db
    .select({
      id: meetingSlideBlocksTable.id,
      kind: meetingSlideBlocksTable.kind,
      content: meetingSlideBlocksTable.content,
      mediaMime: meetingSlideBlocksTable.mediaMime,
      position: meetingSlideBlocksTable.position,
    })
    .from(meetingSlideBlocksTable)
    .where(eq(meetingSlideBlocksTable.slideId, slideId))
    .orderBy(asc(meetingSlideBlocksTable.position), asc(meetingSlideBlocksTable.id));
  res.json(rows);
});

/** Add a block to a slide. Multipart: `kind` ('text' | 'image' | 'video'),
 *  `content` (the sentence for text blocks, optional caption for media),
 *  `file` (required for image/video). */
router.post("/slides/:slideId/blocks", blockUpload.single("file"), async (req: Request, res: Response) => {
  const slideId = Number(req.params.slideId);
  if (!slideId) { res.status(400).json({ error: "Invalid slide id" }); return; }
  const kind = String(req.body?.kind ?? "");
  const contentRaw = typeof req.body?.content === "string" ? req.body.content.trim() : "";
  const content = contentRaw.length > 0 ? contentRaw.slice(0, 500) : null;

  if (kind === "text") {
    if (!content) { res.status(400).json({ error: "Text blocks need some text." }); return; }
  } else if (kind === "image" || kind === "video") {
    if (!req.file) { res.status(400).json({ error: "No file uploaded" }); return; }
    const mime = req.file.mimetype;
    const ok = kind === "image" ? GRATITUDE_IMAGE_MIMES.includes(mime) : BLOCK_VIDEO_MIMES.includes(mime);
    if (!ok) {
      res.status(400).json({ error: kind === "image" ? "Unsupported image type. Use JPEG, PNG, WebP, GIF or HEIC." : "Unsupported video type. Use MP4, WebM, MOV or OGG." });
      return;
    }
  } else {
    res.status(400).json({ error: "kind must be text, image or video" });
    return;
  }

  const [slide] = await db.select({ id: meetingSlidesTable.id }).from(meetingSlidesTable).where(eq(meetingSlidesTable.id, slideId)).limit(1);
  if (!slide) { res.status(404).json({ error: "Slide not found" }); return; }

  const [{ maxPos }] = (await db
    .select({ maxPos: sql<number>`COALESCE(MAX(${meetingSlideBlocksTable.position}), 0)` })
    .from(meetingSlideBlocksTable)
    .where(eq(meetingSlideBlocksTable.slideId, slideId)));

  const [row] = await db
    .insert(meetingSlideBlocksTable)
    .values({
      slideId,
      kind,
      content,
      media: kind === "text" ? null : req.file!.buffer,
      mediaMime: kind === "text" ? null : req.file!.mimetype,
      position: Number(maxPos) + 1,
    })
    .returning({ id: meetingSlideBlocksTable.id, kind: meetingSlideBlocksTable.kind, content: meetingSlideBlocksTable.content, mediaMime: meetingSlideBlocksTable.mediaMime, position: meetingSlideBlocksTable.position });
  res.status(201).json(row);
});

/** Edit a block's text/caption. */
router.patch("/slide-blocks/:blockId", validate(z.object({ content: z.string().max(500).nullable().optional() })), async (req: Request, res: Response) => {
  const blockId = Number(req.params.blockId);
  if (!blockId) { res.status(400).json({ error: "Invalid block id" }); return; }
  const content = typeof req.body?.content === "string" && req.body.content.trim().length > 0 ? req.body.content.trim().slice(0, 500) : null;
  const [row] = await db
    .update(meetingSlideBlocksTable)
    .set({ content })
    .where(eq(meetingSlideBlocksTable.id, blockId))
    .returning({ id: meetingSlideBlocksTable.id, content: meetingSlideBlocksTable.content });
  if (!row) { res.status(404).json({ error: "Block not found" }); return; }
  res.json(row);
});

/** Remove a block. */
router.delete("/slide-blocks/:blockId", async (req: Request, res: Response) => {
  const blockId = Number(req.params.blockId);
  if (!blockId) { res.status(400).json({ error: "Invalid block id" }); return; }
  const [row] = await db
    .delete(meetingSlideBlocksTable)
    .where(eq(meetingSlideBlocksTable.id, blockId))
    .returning({ id: meetingSlideBlocksTable.id });
  if (!row) { res.status(404).json({ error: "Block not found" }); return; }
  res.json({ ok: true });
});

/** Stream a block's media. 404 for text blocks. */
router.get("/slide-blocks/:blockId/media", async (req: Request, res: Response) => {
  const blockId = Number(req.params.blockId);
  if (!blockId) { res.status(400).json({ error: "Invalid block id" }); return; }
  const [row] = await db
    .select({ media: meetingSlideBlocksTable.media, mime: meetingSlideBlocksTable.mediaMime })
    .from(meetingSlideBlocksTable)
    .where(eq(meetingSlideBlocksTable.id, blockId))
    .limit(1);
  if (!row || !row.media) { res.status(404).json({ error: "No media" }); return; }
  res.setHeader("Content-Type", row.mime ?? "application/octet-stream");
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.send(row.media);
});

/** Stream the gratitude photo bytes for a meeting. 404 when none uploaded. */
router.get("/:id/gratitude-photo", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid meeting id" }); return; }
  const [row] = await db
    .select({ photo: morningMeetingsTable.gratitudePhoto, mime: morningMeetingsTable.gratitudePhotoMime, libraryId: morningMeetingsTable.gratitudeLibraryPhotoId })
    .from(morningMeetingsTable)
    .where(eq(morningMeetingsTable.id, id))
    .limit(1);
  if (row && !row.photo && row.libraryId != null) {
    // No photo of its own: the host's library picture chosen for this day.
    const lib = (await db.execute<{ photo: Buffer; mime: string }>(
      sql`SELECT photo, photo_mime AS mime FROM gratitude_library_photos WHERE id = ${row.libraryId}`,
    )).rows[0];
    if (lib) {
      res.setHeader("Content-Type", lib.mime);
      res.setHeader("Cache-Control", "private, max-age=300");
      res.send(lib.photo);
      return;
    }
  }
  if (!row || !row.photo) { res.status(404).json({ error: "No photo" }); return; }
  res.setHeader("Content-Type", row.mime ?? "image/jpeg");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.send(row.photo);
});

/** Recent meeting history — last 14 days, for the "past meetings"
 *  side panel and host-engagement leaderboard. */
router.get("/recent", async (_req: Request, res: Response) => {
  const fourteenDaysAgo = isoDateMinusDays(londonDateString(), 14);
  const rows = await db
    .select({
      id: morningMeetingsTable.id,
      meetingDate: morningMeetingsTable.meetingDate,
      hostName: morningMeetingsTable.hostName,
      lessonId: morningMeetingsTable.lessonId,
      startedAt: morningMeetingsTable.startedAt,
      endedAt: morningMeetingsTable.endedAt,
    })
    .from(morningMeetingsTable)
    .where(gte(morningMeetingsTable.meetingDate, fourteenDaysAgo))
    .orderBy(desc(morningMeetingsTable.meetingDate));
  res.json(rows);
});

// ── Lean lesson CRUD (admin) ──────────────────────────────────────

router.get("/lessons", async (_req: Request, res: Response) => {
  const lessons = await db
    .select()
    .from(leanLessonsTable)
    .orderBy(asc(leanLessonsTable.weekNumber));
  res.json(lessons);
});

router.get("/lessons/today", async (_req: Request, res: Response) => {
  const lesson = await getTodayLessonLegacy();
  res.json(lesson);
});

// ── Weekly focus ────────────────────────────────────────────────────
// GET  /lessons/week-plan   — this week + next week's focus and options
// PUT  /lessons/week-focus  — pin (or clear) a week's principle
router.get("/lessons/week-plan", async (_req: Request, res: Response) => {
  const thisMonday = mondayOf(londonDateString());
  const nextMonday = mondayOf(new Date(new Date(`${thisMonday}T00:00:00Z`).getTime() + 7 * 86_400_000).toISOString().slice(0, 10));

  const [thisWeek, nextWeek, principles] = await Promise.all([
    getWeekFocusPrinciple(thisMonday),
    getWeekFocusPrinciple(nextMonday),
    db.select({ id: leanPrinciplesTable.id, title: leanPrinciplesTable.title, partLabel: leanPrinciplesTable.partLabel, partIndex: leanPrinciplesTable.partIndex, weekPosition: leanPrinciplesTable.weekPosition, isActive: leanPrinciplesTable.isActive })
      .from(leanPrinciplesTable)
      .orderBy(asc(leanPrinciplesTable.weekPosition)),
  ]);
  const summary = ({ principle, source }: Awaited<ReturnType<typeof getWeekFocusPrinciple>>, weekStart: string) => ({
    weekStart,
    principle: principle ? { id: principle.id, title: principle.title, partLabel: principle.partLabel, partIndex: principle.partIndex, draft: principle.status !== "locked" } : null,
    source,
  });

  res.json({
    thisWeek: summary(thisWeek, thisMonday),
    nextWeek: summary(nextWeek, nextMonday),
    principles: principles.filter(p => p.isActive && p.title !== ON_DEMAND_PRINCIPLE_TITLE),
  });
});

router.put("/lessons/week-focus", async (req: Request, res: Response) => {
  const body = req.body as { weekStart?: string; principleId?: number | null };
  if (!body.weekStart || !/^\d{4}-\d{2}-\d{2}$/.test(body.weekStart)) {
    res.status(400).json({ error: "weekStart (YYYY-MM-DD) required" });
    return;
  }
  const weekStart = mondayOf(body.weekStart);
  // Setting a week frees the one after it, so that follows on from this choice
  // (Graeme, 5 Nov 2026). A week can still be pinned by setting it afterwards.
  const weekAfter = new Date(new Date(`${weekStart}T00:00:00Z`).getTime() + 7 * 86_400_000).toISOString().slice(0, 10);
  // The to-dos name the week's lesson, so they follow the change. Imported
  // here because lean-reviews imports this file. Never fails the save.
  const refreshTodos = () => import("./lean-reviews")
    .then(m => m.ensureWeeklyLeanTodosForAll())
    .catch(err => console.warn("[lean-todos] refresh after a focus change failed (the hourly sweep will catch up):", err));
  if (body.principleId == null) {
    await db.execute(sql`DELETE FROM lean_week_focus WHERE week_start IN (${weekStart}, ${weekAfter})`);
    await refreshTodos();
    res.json({ ok: true, weekStart, cleared: true });
    return;
  }
  const [p] = await db.select({ id: leanPrinciplesTable.id }).from(leanPrinciplesTable).where(eq(leanPrinciplesTable.id, body.principleId));
  if (!p) { res.status(404).json({ error: "Principle not found" }); return; }
  await db.execute(sql`
    INSERT INTO lean_week_focus (week_start, principle_id) VALUES (${weekStart}, ${body.principleId})
    ON CONFLICT (week_start) DO UPDATE SET principle_id = ${body.principleId}
  `);
  await db.execute(sql`DELETE FROM lean_week_focus WHERE week_start = ${weekAfter}`);
  await refreshTodos();
  res.json({ ok: true, weekStart, principleId: body.principleId });
});

router.put("/lessons/:id", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const body = req.body as Partial<{
    title: string;
    summary: string;
    explanationMd: string;
    whatToShowMd: string;
    deliveryNotesMd: string;
    videoUrl: string | null;
    isActive: boolean;
  }>;
  const [updated] = await db
    .update(leanLessonsTable)
    .set({
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.summary !== undefined ? { summary: body.summary } : {}),
      ...(body.explanationMd !== undefined ? { explanationMd: body.explanationMd } : {}),
      ...(body.whatToShowMd !== undefined ? { whatToShowMd: body.whatToShowMd } : {}),
      ...(body.deliveryNotesMd !== undefined ? { deliveryNotesMd: body.deliveryNotesMd } : {}),
      ...(body.videoUrl !== undefined ? { videoUrl: body.videoUrl } : {}),
      ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      updatedAt: new Date(),
    })
    .where(eq(leanLessonsTable.id, id))
    .returning();
  if (!updated) { res.status(404).json({ error: "Lesson not found" }); return; }
  res.json(updated);
});

// ── AI lesson generation ────────────────────────────────────────────
// The host types a topic on the Lesson slide ("total ownership as in
// Lean Made Simple by Ryan Tierney") and we generate a full three-block
// lesson in the house style, save it as a permanent example under the
// catch-all "On-demand lessons" principle (so it joins the daily
// rotation + library picker forever), and return it shaped like the
// dashboard lesson so the slide can switch to it immediately.

const LESSON_TOOL: Anthropic.Tool = {
  name: "emit_lesson",
  description: "Return the finished lean lesson in the required three-block format.",
  input_schema: {
    type: "object",
    properties: {
      title: { type: "string", description: "Short lesson title, e.g. 'Total Ownership'. No week number." },
      summary: { type: "string", description: "One punchy sentence capturing the core idea." },
      explanationMd: { type: "string", description: "Markdown for 'what it means' — host prep. 2-4 short paragraphs, **bold** the key term. No headings." },
      whatToShowMd: { type: "string", description: "THE SLIDE THE TEAM SEES, in big type — the host talks around it, so it must be read in seconds. Speak TO them ('we', 'you'). A short **bold heading**, then at most 3 bullets of 8 words or fewer each, then ONE line starting '**Today:**' or '**Today's question:**' of 12 words or fewer. No tables, no paragraphs. Never instructions to the host. No headings (#)." },
      deliveryNotesMd: { type: "string", description: "Markdown: a '**Talking points:**' list of 2-3 bullets, then a final line starting '**Prompt:**' with a question to ask the room." },
    },
    required: ["title", "summary", "explanationMd", "whatToShowMd", "deliveryNotesMd"],
  },
};

const LESSON_SYSTEM = `You write daily "lean lesson" cards for the morning stand-up at The Calzone Kitchen, a UK artisan food business that makes calzones and macaroni cheese. The team practises Two Second Lean (Paul Akers) and their primary lean text is Lean Made Simple by Ryan Tierney — the whole team learned lean through this book, so terminology consistency with it is non-negotiable.

${leanCorpusPrompt()}

Write ONE lesson on the topic the user gives you, in this exact house style:
- Keep it short — the whole thing is read aloud in 2-3 minutes.
- Never use H1/H2 markdown headings (#). Use **bold** and bullet lists only.

Return the lesson by calling the emit_lesson tool. Do not write anything outside the tool call.`;

router.post("/lessons/generate", async (req: Request, res: Response) => {
  if (!isClaudeConfigured()) {
    res.status(503).json({ error: "AI is not configured (missing ANTHROPIC_API_KEY)." });
    return;
  }
  const { topic } = req.body as { topic?: string };
  if (!topic || !topic.trim()) {
    res.status(400).json({ error: "A topic is required." });
    return;
  }

  try {
    const client = getClaudeClient();
    // The system prompt already asks for emit_lesson (it can't be forced on Sonnet 5.5).
    const response = await client.messages.create({
      model: CLAUDE_MODELS.sonnet,
      max_tokens: aiMaxTokens(2048, "medium"),
      output_config: { effort: "medium" },
      system: LESSON_SYSTEM,
      tools: [strictTool(LESSON_TOOL)],
      tool_choice: toolChoiceFor(CLAUDE_MODELS.sonnet, LESSON_TOOL.name),
      messages: [{ role: "user", content: `Topic: ${topic.trim()}` }],
    });

    // No call (text reply or refusal) gets the same "try rephrasing", as before.
    const toolUse = pickToolUse(response, LESSON_TOOL.name);
    if (!toolUse) {
      res.status(502).json({ error: "The AI didn't return a lesson. Try rephrasing the topic." });
      return;
    }
    const gen = toolUse.input as {
      title: string; summary: string; explanationMd: string;
      whatToShowMd: string; deliveryNotesMd: string;
    };

    // Find or create the catch-all "On-demand lessons" principle, placed
    // at the end of the week order so it never displaces the curriculum.
    let [principle] = await db
      .select()
      .from(leanPrinciplesTable)
      .where(eq(leanPrinciplesTable.title, ON_DEMAND_PRINCIPLE_TITLE))
      .limit(1);
    if (!principle) {
      const [lastPrinciple] = await db
        .select({ wp: leanPrinciplesTable.weekPosition })
        .from(leanPrinciplesTable)
        .orderBy(desc(leanPrinciplesTable.weekPosition))
        .limit(1);
      [principle] = await db
        .insert(leanPrinciplesTable)
        .values({
          weekPosition: (lastPrinciple?.wp ?? 0) + 1,
          title: ON_DEMAND_PRINCIPLE_TITLE,
          summary: "Lessons generated on demand by the host. Each one joins the daily rotation.",
          isActive: true,
        })
        .returning();
    }

    const [lastExample] = await db
      .select({ op: leanExamplesTable.orderPosition })
      .from(leanExamplesTable)
      .where(eq(leanExamplesTable.principleId, principle.id))
      .orderBy(desc(leanExamplesTable.orderPosition))
      .limit(1);
    const [example] = await db
      .insert(leanExamplesTable)
      .values({
        principleId: principle.id,
        orderPosition: (lastExample?.op ?? -1) + 1,
        title: gen.title,
        summary: gen.summary,
        explanationMd: gen.explanationMd,
        whatToShowMd: gen.whatToShowMd,
        deliveryNotesMd: gen.deliveryNotesMd,
        isActive: true,
      })
      .returning();

    res.status(201).json({
      id: example.id,
      weekNumber: principle.weekPosition,
      title: example.title,
      summary: example.summary,
      explanationMd: example.explanationMd,
      whatToShowMd: example.whatToShowMd,
      deliveryNotesMd: example.deliveryNotesMd,
      videoUrl: example.videoUrl,
      diagram: example.diagram ?? null,
      imageUrl: example.imageUrl ?? null,
      principleId: principle.id,
      principleTitle: principle.title,
    });
  } catch (err) {
    console.error("[morning-meetings] lesson generate failed:", err);
    const message = err instanceof Error ? err.message : "Unknown error";
    res.status(500).json({ error: `Lesson generation failed: ${message}` });
  }
});

// ── Meeting slide CRUD ──────────────────────────────────────────────
// All slide edits go through the same endpoints whether the host is
// editing today's meeting or the master template (templateId vs
// meetingId in the URL). Reordering is bulk to avoid the N+1 round
// trip from a drag-and-drop.

router.get("/:id/slides", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid meeting id" }); return; }
  const rows = await fetchMeetingSlides(id);
  res.json(rows);
});

router.post("/:id/slides", async (req: Request, res: Response) => {
  const meetingId = Number(req.params.id);
  const { kind, title, contentMd, configJson, afterSlideId } = req.body as {
    kind: string;
    title: string;
    contentMd?: string | null;
    configJson?: Record<string, unknown> | null;
    afterSlideId?: number;
  };
  if (!meetingId || !kind || !title) { res.status(400).json({ error: "kind and title are required" }); return; }

  // Insert after the named slide, otherwise at the end. Renumber all
  // following rows to leave room.
  const existing = await db
    .select({ id: meetingSlidesTable.id, orderPosition: meetingSlidesTable.orderPosition })
    .from(meetingSlidesTable)
    .where(eq(meetingSlidesTable.meetingId, meetingId))
    .orderBy(asc(meetingSlidesTable.orderPosition));
  let insertAt = existing.length;
  if (afterSlideId) {
    const idx = existing.findIndex(s => s.id === afterSlideId);
    if (idx >= 0) insertAt = idx + 1;
  }
  // Shift down
  for (let i = insertAt; i < existing.length; i++) {
    await db.update(meetingSlidesTable)
      .set({ orderPosition: i + 1 })
      .where(eq(meetingSlidesTable.id, existing[i].id));
  }
  const [row] = await db.insert(meetingSlidesTable).values({
    meetingId,
    kind,
    title,
    orderPosition: insertAt,
    contentMd: contentMd ?? null,
    configJson: configJson ?? null,
  }).returning();
  res.status(201).json(row);
});

router.put("/slides/:slideId", async (req: Request, res: Response) => {
  const slideId = Number(req.params.slideId);
  const body = req.body as Partial<{
    title: string;
    contentMd: string | null;
    configJson: Record<string, unknown> | null;
    photoCaption: string | null;
  }>;
  const [updated] = await db.update(meetingSlidesTable)
    .set({
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.contentMd !== undefined ? { contentMd: body.contentMd } : {}),
      ...(body.configJson !== undefined ? { configJson: body.configJson } : {}),
      // The caption is editable on its own — changing a few words shouldn't
      // mean re-uploading the picture it sits under.
      ...(body.photoCaption !== undefined
        ? { photoCaption: body.photoCaption ? String(body.photoCaption).slice(0, 300) : null }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(meetingSlidesTable.id, slideId))
    // Explicit columns: the row carries the photo as bytea now, and
    // returning it would echo the whole image back on every title edit.
    .returning({
      id: meetingSlidesTable.id,
      kind: meetingSlidesTable.kind,
      title: meetingSlidesTable.title,
      orderPosition: meetingSlidesTable.orderPosition,
      contentMd: meetingSlidesTable.contentMd,
      configJson: meetingSlidesTable.configJson,
      photoCaption: meetingSlidesTable.photoCaption,
    });
  if (!updated) { res.status(404).json({ error: "Slide not found" }); return; }
  res.json(updated);
});

router.delete("/slides/:slideId", async (req: Request, res: Response) => {
  const slideId = Number(req.params.slideId);
  await db.delete(meetingSlidesTable).where(eq(meetingSlidesTable.id, slideId));
  res.json({ ok: true });
});

/** Reorder slides in one shot — body is `{ order: [{id, orderPosition}, ...] }`.
 *  Atomic; runs in a transaction so the slideshow never flashes a
 *  half-reordered state. */
router.put("/:id/slides/reorder", async (req: Request, res: Response) => {
  const meetingId = Number(req.params.id);
  const { order } = req.body as { order: Array<{ id: number; orderPosition: number }> };
  if (!meetingId || !Array.isArray(order)) { res.status(400).json({ error: "order required" }); return; }
  await db.transaction(async (tx) => {
    for (const o of order) {
      await tx.update(meetingSlidesTable)
        .set({ orderPosition: o.orderPosition })
        .where(and(eq(meetingSlidesTable.id, o.id), eq(meetingSlidesTable.meetingId, meetingId)));
    }
  });
  res.json({ ok: true });
});

// ── Template slide CRUD (same shape, different table) ───────────────

router.get("/templates", async (_req: Request, res: Response) => {
  const rows = await db.select().from(meetingTemplatesTable).orderBy(asc(meetingTemplatesTable.id));
  res.json(rows);
});

router.get("/templates/:id/slides", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const rows = await db
    .select()
    .from(templateSlidesTable)
    .where(eq(templateSlidesTable.templateId, id))
    .orderBy(asc(templateSlidesTable.orderPosition));
  res.json(rows);
});

router.post("/templates/:id/slides", async (req: Request, res: Response) => {
  const templateId = Number(req.params.id);
  const { kind, title, contentMd, configJson, afterSlideId } = req.body as {
    kind: string;
    title: string;
    contentMd?: string | null;
    configJson?: Record<string, unknown> | null;
    afterSlideId?: number;
  };
  if (!templateId || !kind || !title) { res.status(400).json({ error: "kind and title are required" }); return; }
  const existing = await db
    .select({ id: templateSlidesTable.id, orderPosition: templateSlidesTable.orderPosition })
    .from(templateSlidesTable)
    .where(eq(templateSlidesTable.templateId, templateId))
    .orderBy(asc(templateSlidesTable.orderPosition));
  let insertAt = existing.length;
  if (afterSlideId) {
    const idx = existing.findIndex(s => s.id === afterSlideId);
    if (idx >= 0) insertAt = idx + 1;
  }
  for (let i = insertAt; i < existing.length; i++) {
    await db.update(templateSlidesTable)
      .set({ orderPosition: i + 1 })
      .where(eq(templateSlidesTable.id, existing[i].id));
  }
  const [row] = await db.insert(templateSlidesTable).values({
    templateId,
    kind,
    title,
    orderPosition: insertAt,
    contentMd: contentMd ?? null,
    configJson: configJson ?? null,
  }).returning();
  res.status(201).json(row);
});

router.put("/template-slides/:slideId", async (req: Request, res: Response) => {
  const slideId = Number(req.params.slideId);
  const body = req.body as Partial<{
    title: string;
    contentMd: string | null;
    configJson: Record<string, unknown> | null;
  }>;
  const [updated] = await db.update(templateSlidesTable)
    .set({
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.contentMd !== undefined ? { contentMd: body.contentMd } : {}),
      ...(body.configJson !== undefined ? { configJson: body.configJson } : {}),
      updatedAt: new Date(),
    })
    .where(eq(templateSlidesTable.id, slideId))
    .returning();
  if (!updated) { res.status(404).json({ error: "Slide not found" }); return; }
  res.json(updated);
});

router.delete("/template-slides/:slideId", async (req: Request, res: Response) => {
  const slideId = Number(req.params.slideId);
  await db.delete(templateSlidesTable).where(eq(templateSlidesTable.id, slideId));
  res.json({ ok: true });
});

router.put("/templates/:id/slides/reorder", async (req: Request, res: Response) => {
  const templateId = Number(req.params.id);
  const { order } = req.body as { order: Array<{ id: number; orderPosition: number }> };
  if (!templateId || !Array.isArray(order)) { res.status(400).json({ error: "order required" }); return; }
  await db.transaction(async (tx) => {
    for (const o of order) {
      await tx.update(templateSlidesTable)
        .set({ orderPosition: o.orderPosition })
        .where(and(eq(templateSlidesTable.id, o.id), eq(templateSlidesTable.templateId, templateId)));
    }
  });
  res.json({ ok: true });
});

/** Schedule a meeting for a specific future date. Clones the default
 *  template's slides immediately so the host can pre-edit. If a
 *  meeting already exists for that date, returns it unchanged.
 *  Body: { meetingDate: 'YYYY-MM-DD', hostName?: string } */
router.post("/schedule", async (req: Request, res: Response) => {
  const { meetingDate, hostName } = req.body as { meetingDate: string; hostName?: string };
  if (!meetingDate || !/^\d{4}-\d{2}-\d{2}$/.test(meetingDate)) {
    res.status(400).json({ error: "meetingDate (YYYY-MM-DD) is required" });
    return;
  }
  const userId = (req.session as any)?.userId ?? null;
  const [row] = await db
    .insert(morningMeetingsTable)
    .values({
      meetingDate,
      hostUserId: userId,
      hostName: hostName?.trim() ?? null,
    })
    .onConflictDoNothing()
    .returning();
  let meetingId: number;
  if (row) {
    meetingId = row.id;
  } else {
    const [existing] = await db
      .select({ id: morningMeetingsTable.id })
      .from(morningMeetingsTable)
      .where(eq(morningMeetingsTable.meetingDate, meetingDate));
    meetingId = existing!.id;
  }
  await cloneTemplateSlidesIfEmpty(meetingId);
  await assignLibraryPhotoQuietly(meetingId, userId);
  res.json({ id: meetingId, meetingDate });
});

// What a host can set up ahead of time for a given day: the gratitude
// photo and the lean lesson. Deliberately narrow — the full dashboard is
// a snapshot of today's live numbers and can't be projected forward, so
// this returns only the two things that genuinely are per-day settings.
// Read-only: meetingId comes back null until something is actually saved,
// at which point the client calls /schedule to create the row.
router.get("/day-setup", async (req: Request, res: Response) => {
  const date = String(req.query.date ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    res.status(400).json({ error: "date (YYYY-MM-DD) is required" });
    return;
  }
  try {
    const [meeting] = await db
      .select({
        id: morningMeetingsTable.id,
        exampleId: morningMeetingsTable.exampleId,
        gratitudeCaption: morningMeetingsTable.gratitudeCaption,
        gratitudeSeed: morningMeetingsTable.gratitudeSeed,
        trialWelcome: morningMeetingsTable.trialWelcome,
        // Its own photo, or the host's library picture chosen for the day.
        hasGratitudePhoto: sql<boolean>`${morningMeetingsTable.gratitudePhoto} IS NOT NULL OR ${morningMeetingsTable.gratitudeLibraryPhotoId} IS NOT NULL`,
        gratitudeFromLibrary: sql<boolean>`${morningMeetingsTable.gratitudePhoto} IS NULL AND ${morningMeetingsTable.gratitudeLibraryPhotoId} IS NOT NULL`,
      })
      .from(morningMeetingsTable)
      .where(eq(morningMeetingsTable.meetingDate, date))
      .limit(1);

    // The rotation's pick for that date, then the host's override if set.
    const defaultLesson = await getTodayLessonLegacy(date);
    let lesson = defaultLesson;
    if (meeting?.exampleId) {
      const [override] = await db
        .select({
          id: leanExamplesTable.id,
          title: leanExamplesTable.title,
          summary: leanExamplesTable.summary,
          // The slide body and its media have to come from the override too.
          // Spreading the default lesson and replacing only the title left
          // an overridden day showing the new title above the OLD lesson's
          // content — invisible while the card only printed a title, and
          // wrong the moment anything previews it.
          explanationMd: leanExamplesTable.explanationMd,
          whatToShowMd: leanExamplesTable.whatToShowMd,
          deliveryNotesMd: leanExamplesTable.deliveryNotesMd,
          videoUrl: leanExamplesTable.videoUrl,
          diagram: leanExamplesTable.diagram,
          imageUrl: leanExamplesTable.imageUrl,
          principleTitle: leanPrinciplesTable.title,
          weekPosition: leanPrinciplesTable.weekPosition,
        })
        .from(leanExamplesTable)
        .innerJoin(leanPrinciplesTable, eq(leanPrinciplesTable.id, leanExamplesTable.principleId))
        .where(eq(leanExamplesTable.id, meeting.exampleId))
        .limit(1);
      if (override) {
        lesson = {
          ...(defaultLesson ?? {}),
          id: override.id,
          weekNumber: override.weekPosition,
          title: override.title,
          summary: override.summary,
          explanationMd: override.explanationMd,
          whatToShowMd: override.whatToShowMd,
          deliveryNotesMd: override.deliveryNotesMd,
          videoUrl: override.videoUrl,
          diagram: override.diagram,
          imageUrl: override.imageUrl,
          principleId: override.id,
          principleTitle: override.principleTitle,
        } as typeof defaultLesson;
      }
    }

    res.json({
      meetingDate: date,
      meetingId: meeting?.id ?? null,
      hasGratitudePhoto: meeting?.hasGratitudePhoto ?? false,
      gratitudeFromLibrary: meeting?.gratitudeFromLibrary ?? false,
      gratitudeCaption: meeting?.gratitudeCaption ?? null,
      gratitudeSeed: meeting?.gratitudeSeed ?? null,
      trialWelcome: meeting?.trialWelcome ?? null,
      exampleId: meeting?.exampleId ?? null,
      isLessonOverridden: meeting?.exampleId != null,
      lesson,
      defaultLessonTitle: defaultLesson?.title ?? null,
    });
  } catch (err) {
    console.error("[morning-meetings] day-setup failed:", err);
    res.status(500).json({ error: "Failed to load day setup" });
  }
});

// ── Curriculum admin: principles + examples ─────────────────────────

router.get("/principles", async (_req: Request, res: Response) => {
  const rows = await db
    .select()
    .from(leanPrinciplesTable)
    .orderBy(asc(leanPrinciplesTable.weekPosition));
  res.json(rows);
});

router.get("/principles/today", async (_req: Request, res: Response) => {
  const { principle, example } = await getTodayPrincipleAndExample();
  res.json({ principle, example });
});

router.post("/principles", async (req: Request, res: Response) => {
  const body = req.body as { title: string; summary: string; weekPosition?: number };
  if (!body.title || !body.summary) {
    res.status(400).json({ error: "title and summary are required" });
    return;
  }
  // If no weekPosition given, place at the end.
  let weekPosition = body.weekPosition;
  if (!weekPosition) {
    const [last] = await db
      .select({ wp: leanPrinciplesTable.weekPosition })
      .from(leanPrinciplesTable)
      .orderBy(desc(leanPrinciplesTable.weekPosition))
      .limit(1);
    weekPosition = (last?.wp ?? 0) + 1;
  }
  const [row] = await db
    .insert(leanPrinciplesTable)
    .values({ weekPosition, title: body.title, summary: body.summary, isActive: true })
    .returning();
  res.status(201).json(row);
});

router.put("/principles/:id", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const body = req.body as Partial<{ title: string; summary: string; isActive: boolean; weekPosition: number }>;
  const [updated] = await db
    .update(leanPrinciplesTable)
    .set({
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.summary !== undefined ? { summary: body.summary } : {}),
      ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      ...(body.weekPosition !== undefined ? { weekPosition: body.weekPosition } : {}),
      updatedAt: new Date(),
    })
    .where(eq(leanPrinciplesTable.id, id))
    .returning();
  if (!updated) { res.status(404).json({ error: "Principle not found" }); return; }
  res.json(updated);
});

router.delete("/principles/:id", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  await db.delete(leanPrinciplesTable).where(eq(leanPrinciplesTable.id, id));
  res.json({ ok: true });
});

// All active examples across every active principle — powers the
// "Shuffle" control on the Lesson slide (pick any lesson, any week).
router.get("/examples", async (_req: Request, res: Response) => {
  const rows = await db
    .select({
      id: leanExamplesTable.id,
      title: leanExamplesTable.title,
      summary: leanExamplesTable.summary,
      principleId: leanExamplesTable.principleId,
      principleTitle: leanPrinciplesTable.title,
      weekPosition: leanPrinciplesTable.weekPosition,
    })
    .from(leanExamplesTable)
    .innerJoin(leanPrinciplesTable, eq(leanPrinciplesTable.id, leanExamplesTable.principleId))
    .where(and(eq(leanExamplesTable.isActive, true), eq(leanPrinciplesTable.isActive, true)))
    .orderBy(asc(leanPrinciplesTable.weekPosition), asc(leanExamplesTable.orderPosition));
  res.json(rows);
});

router.get("/principles/:id/examples", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const rows = await db
    .select()
    .from(leanExamplesTable)
    .where(eq(leanExamplesTable.principleId, id))
    .orderBy(asc(leanExamplesTable.orderPosition));
  res.json(rows);
});

router.post("/principles/:id/examples", async (req: Request, res: Response) => {
  const principleId = Number(req.params.id);
  const body = req.body as Partial<{
    title: string; summary: string; explanationMd: string; whatToShowMd: string;
    deliveryNotesMd: string; videoUrl: string | null; diagram: string | null; imageUrl: string | null;
  }>;
  if (!body.title || !body.summary) { res.status(400).json({ error: "title and summary are required" }); return; }
  const [last] = await db
    .select({ op: leanExamplesTable.orderPosition })
    .from(leanExamplesTable)
    .where(eq(leanExamplesTable.principleId, principleId))
    .orderBy(desc(leanExamplesTable.orderPosition))
    .limit(1);
  const nextPos = (last?.op ?? -1) + 1;
  const [row] = await db
    .insert(leanExamplesTable)
    .values({
      principleId,
      orderPosition: nextPos,
      title: body.title,
      summary: body.summary,
      explanationMd: body.explanationMd ?? "",
      whatToShowMd: body.whatToShowMd ?? "",
      deliveryNotesMd: body.deliveryNotesMd ?? "",
      videoUrl: body.videoUrl ?? null,
      diagram: body.diagram ?? null,
      imageUrl: body.imageUrl ?? null,
      isActive: true,
    })
    .returning();
  res.status(201).json(row);
});

router.put("/examples/:id", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const body = req.body as Partial<{
    title: string; summary: string; explanationMd: string; whatToShowMd: string;
    deliveryNotesMd: string; videoUrl: string | null; diagram: string | null; imageUrl: string | null;
    isActive: boolean; orderPosition: number;
  }>;
  const [updated] = await db
    .update(leanExamplesTable)
    .set({
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.summary !== undefined ? { summary: body.summary } : {}),
      ...(body.explanationMd !== undefined ? { explanationMd: body.explanationMd } : {}),
      ...(body.whatToShowMd !== undefined ? { whatToShowMd: body.whatToShowMd } : {}),
      ...(body.deliveryNotesMd !== undefined ? { deliveryNotesMd: body.deliveryNotesMd } : {}),
      ...(body.videoUrl !== undefined ? { videoUrl: body.videoUrl } : {}),
      ...(body.diagram !== undefined ? { diagram: body.diagram } : {}),
      ...(body.imageUrl !== undefined ? { imageUrl: body.imageUrl } : {}),
      ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      ...(body.orderPosition !== undefined ? { orderPosition: body.orderPosition } : {}),
      updatedAt: new Date(),
    })
    .where(eq(leanExamplesTable.id, id))
    .returning();
  if (!updated) { res.status(404).json({ error: "Example not found" }); return; }
  res.json(updated);
});

router.delete("/examples/:id", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  await db.delete(leanExamplesTable).where(eq(leanExamplesTable.id, id));
  res.json({ ok: true });
});

/** Override the lesson example for a specific meeting — used by the
 *  host on the Lesson slide if they want to swap to a different example
 *  within the week's principle (or to a totally different principle). */
router.put("/:id/example", async (req: Request, res: Response) => {
  const meetingId = Number(req.params.id);
  const { exampleId } = req.body as { exampleId: number | null };
  await db
    .update(morningMeetingsTable)
    .set({ exampleId: exampleId ?? null })
    .where(eq(morningMeetingsTable.id, meetingId));
  res.json({ ok: true });
});

export default router;

// Silence unused-import warnings for filters that are exported but not
// used directly above (kept available for future endpoints).
void lte;
