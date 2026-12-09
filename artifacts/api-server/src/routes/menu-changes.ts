/**
 * Menu changes API — product drops, launches and retirements, and the
 * ordering advice they drive (Graeme, 8 Dec 2026). Objective C.
 *
 *   GET    /            every live change (the calendar's list)
 *   GET    /advice      the advice due today; empty when nothing is coming up
 *   POST   /            add a change            ┐ managers, admins, or anyone
 *   PATCH  /:id         edit it                 │ with Sales & Marketing
 *   DELETE /:id         remove it (soft)        ┘
 *   POST   /:id/lock    lock in ONE ingredient's suggestion: set its kanban
 *                       level (the old one is kept) and optionally put its
 *                       card on today's order. Managers and admins.
 *   DELETE /:id/lock/:ingredientId   undo that
 *
 * POST /:id/lock with no kanbanQuantity is a DISMISSAL ("not a problem" /
 * "already ordered"): remembered for that ingredient on that change. Editing
 * the change's dates, days, batches or recipe clears the dismissals so the
 * lines come back for a fresh look; kanban levels already locked in stay.
 *
 * A change keeps a phase on the marketing calendar in step with its dates
 * (marketing_events.menu_change_id), the way a test box does. Rules:
 * lib/menu-change-advice.ts; data: services/menu-change-advice.ts.
 */
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { db, ingredientsTable, marketingEventHistoryTable, marketingEventsTable, menuChangeActionsTable, menuChangesTable, recipesTable, usersTable } from "@workspace/db";
import { and, eq, isNull } from "drizzle-orm";
import { validate } from "../middleware/validate";
import { requireManagerOrAdmin, resolveRole } from "../middleware/roles";
import { requireFounderArea } from "../middleware/founder-area-access";
import { londonDateString } from "../lib/london-time";
import { queueKanbanForToday } from "../lib/kanban-queue";
import { MENU_CHANGE_KINDS, calendarPhaseFor, dismissalsAreStale, type MenuChangeKind } from "../lib/menu-change-advice";
import { loadMenuChangeAdvice, loadMenuChanges, menuChangeFrom } from "../services/menu-change-advice";

const router: IRouter = Router();

const salesArea = requireFounderArea("founder.sales");
async function canPlanMenu(req: Request, res: Response, next: NextFunction) {
  const role = await resolveRole(req);
  if (role === "admin" || role === "manager") { next(); return; }
  await salesArea(req, res, next);
}

async function sessionUser(req: Request): Promise<{ id: number; name: string }> {
  const id = req.session.userId!;
  const [u] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, id));
  return { id, name: u?.name ?? "Someone" };
}

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const ChangeFields = {
  recipeId: z.number().int().positive(),
  kind: z.enum(MENU_CHANGE_KINDS as [string, ...string[]]),
  productionFrom: IsoDate,
  deliveryFrom: IsoDate,
  salesFrom: IsoDate.nullable().optional(),
  endDate: IsoDate.nullable().optional(),
  productionDays: z.number().int().min(1).max(60).nullable().optional(),
  batchesPerProduction: z.number().min(0).max(500),
  notes: z.string().max(2000).nullable().optional(),
};
const CreateBody = z.object(ChangeFields);
const PatchBody = z.object(ChangeFields).partial();

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Keep the change's calendar phase in step with it (or take it off). */
async function syncCalendarPhase(tx: Tx, changeId: number, user: { id: number; name: string }): Promise<void> {
  const [row] = await tx.select({ change: menuChangesTable, recipeName: recipesTable.name })
    .from(menuChangesTable).innerJoin(recipesTable, eq(recipesTable.id, menuChangesTable.recipeId))
    .where(eq(menuChangesTable.id, changeId));
  if (!row) return;
  const live = row.change.deletedAt == null;
  const phase = calendarPhaseFor(menuChangeFrom(row.change, row.recipeName));
  const [existing] = await tx.select().from(marketingEventsTable).where(eq(marketingEventsTable.menuChangeId, changeId));
  const stamp = { updatedById: user.id, updatedByName: user.name, updatedAt: new Date() };

  if (!existing) {
    if (!live) return;
    const [created] = await tx.insert(marketingEventsTable).values({
      name: phase.title, startDate: phase.startDate, endDate: phase.endDate, eventType: "product_launch", status: "planned",
      source: "manual", menuChangeId: changeId, notes: row.change.notes,
      createdById: user.id, createdByName: user.name, updatedById: user.id, updatedByName: user.name,
    }).returning({ id: marketingEventsTable.id });
    await tx.insert(marketingEventHistoryTable).values({ eventId: created.id, userId: user.id, userName: user.name, action: "created", summary: "added this menu change" });
    return;
  }
  if (!live) {
    if (existing.deletedAt != null) return;
    await tx.update(marketingEventsTable).set({ ...stamp, deletedAt: new Date(), deletedById: user.id, deletedByName: user.name }).where(eq(marketingEventsTable.id, existing.id));
    await tx.insert(marketingEventHistoryTable).values({ eventId: existing.id, userId: user.id, userName: user.name, action: "deleted", summary: "deleted this (menu change removed)" });
    return;
  }
  if (existing.name === phase.title && existing.startDate === phase.startDate && existing.endDate === phase.endDate && existing.deletedAt == null) return;
  await tx.update(marketingEventsTable).set({
    ...stamp, name: phase.title, startDate: phase.startDate, endDate: phase.endDate, deletedAt: null, deletedById: null, deletedByName: null,
  }).where(eq(marketingEventsTable.id, existing.id));
  await tx.insert(marketingEventHistoryTable).values({ eventId: existing.id, userId: user.id, userName: user.name, action: "edited", summary: "updated to match the menu change" });
}

function problemWith(c: { kind: string; productionFrom: string; deliveryFrom: string; endDate?: string | null }): string | null {
  if (c.deliveryFrom < c.productionFrom) return c.kind === "retire" ? "The last delivery can't be before the last production day" : "Delivery can't start before production";
  if (c.endDate && c.endDate < c.deliveryFrom) return "The last delivery day can't be before the first";
  return null;
}

router.get("/", async (_req: Request, res: Response) => {
  res.json({ today: londonDateString(), changes: await loadMenuChanges() });
});

router.get("/advice", async (_req: Request, res: Response) => {
  const today = londonDateString();
  res.json({ today, ...(await loadMenuChangeAdvice(today)) });
});

router.post("/", canPlanMenu, validate(CreateBody), async (req: Request, res: Response) => {
  const body = CreateBody.parse(req.body);
  const problem = problemWith(body);
  if (problem) { res.status(400).json({ error: problem }); return; }
  const [recipe] = await db.select({ id: recipesTable.id }).from(recipesTable).where(eq(recipesTable.id, body.recipeId));
  if (!recipe) { res.status(404).json({ error: "Recipe not found" }); return; }
  const user = await sessionUser(req);
  const id = await db.transaction(async tx => {
    const [created] = await tx.insert(menuChangesTable).values({
      recipeId: body.recipeId, kind: body.kind, productionFrom: body.productionFrom, deliveryFrom: body.deliveryFrom,
      salesFrom: body.salesFrom ?? null, endDate: body.endDate ?? null, productionDays: body.productionDays ?? null,
      batchesPerProduction: String(body.batchesPerProduction), notes: body.notes?.trim() || null,
      createdById: user.id, createdByName: user.name, updatedById: user.id, updatedByName: user.name,
    }).returning({ id: menuChangesTable.id });
    await syncCalendarPhase(tx, created.id, user);
    return created.id;
  });
  res.status(201).json({ ok: true, id });
});

function idParam(req: Request, name = "id"): number | null {
  const id = Number(req.params[name]);
  return Number.isInteger(id) && id > 0 ? id : null;
}

router.patch("/:id", canPlanMenu, validate(PatchBody), async (req: Request, res: Response) => {
  const id = idParam(req);
  if (!id) { res.status(400).json({ error: "Bad id" }); return; }
  const body = PatchBody.parse(req.body);
  const [existing] = await db.select().from(menuChangesTable).where(and(eq(menuChangesTable.id, id), isNull(menuChangesTable.deletedAt)));
  if (!existing) { res.status(404).json({ error: "Menu change not found" }); return; }
  const merged = {
    kind: body.kind ?? existing.kind,
    productionFrom: body.productionFrom ?? existing.productionFrom,
    deliveryFrom: body.deliveryFrom ?? existing.deliveryFrom,
    endDate: body.endDate !== undefined ? body.endDate : existing.endDate,
  };
  const problem = problemWith(merged);
  if (problem) { res.status(400).json({ error: problem }); return; }
  if (body.recipeId != null) {
    const [recipe] = await db.select({ id: recipesTable.id }).from(recipesTable).where(eq(recipesTable.id, body.recipeId));
    if (!recipe) { res.status(404).json({ error: "Recipe not found" }); return; }
  }
  const user = await sessionUser(req);
  await db.transaction(async tx => {
    await tx.update(menuChangesTable).set({
      ...merged,
      ...(body.recipeId != null ? { recipeId: body.recipeId } : {}),
      ...(body.salesFrom !== undefined ? { salesFrom: body.salesFrom } : {}),
      ...(body.productionDays !== undefined ? { productionDays: body.productionDays } : {}),
      ...(body.batchesPerProduction != null ? { batchesPerProduction: String(body.batchesPerProduction) } : {}),
      ...(body.notes !== undefined ? { notes: body.notes?.trim() || null } : {}),
      updatedById: user.id, updatedByName: user.name, updatedAt: new Date(),
    }).where(eq(menuChangesTable.id, id));
    const before = menuChangeFrom(existing, "");
    const after = {
      ...before,
      kind: merged.kind as MenuChangeKind, productionFrom: merged.productionFrom, deliveryFrom: merged.deliveryFrom, endDate: merged.endDate,
      recipeId: body.recipeId ?? before.recipeId,
      productionDays: body.productionDays !== undefined ? body.productionDays : before.productionDays,
      batchesPerProduction: body.batchesPerProduction ?? before.batchesPerProduction,
    };
    if (dismissalsAreStale(before, after)) {
      await tx.delete(menuChangeActionsTable)
        .where(and(eq(menuChangeActionsTable.menuChangeId, id), eq(menuChangeActionsTable.action, "noted")));
    }
    await syncCalendarPhase(tx, id, user);
  });
  res.json({ ok: true });
});

router.delete("/:id", canPlanMenu, async (req: Request, res: Response) => {
  const id = idParam(req);
  if (!id) { res.status(400).json({ error: "Bad id" }); return; }
  const user = await sessionUser(req);
  await db.transaction(async tx => {
    await tx.update(menuChangesTable).set({ deletedAt: new Date(), updatedById: user.id, updatedByName: user.name, updatedAt: new Date() })
      .where(and(eq(menuChangesTable.id, id), isNull(menuChangesTable.deletedAt)));
    await syncCalendarPhase(tx, id, user);
  });
  res.json({ ok: true });
});

// ── Lock in one ingredient's suggestion ────────────────────────────────────
// kanbanQuantity: the new kanban level, in the ingredient's own kanban unit
// (omit to leave the kanban alone — "noted"). orderNow: also put its card on
// today's order.
const LockBody = z.object({
  ingredientId: z.number().int().positive(),
  kanbanQuantity: z.number().min(0).max(100000).nullable().optional(),
  orderNow: z.boolean().default(false),
});

router.post("/:id/lock", requireManagerOrAdmin, validate(LockBody), async (req: Request, res: Response) => {
  const id = idParam(req);
  if (!id) { res.status(400).json({ error: "Bad id" }); return; }
  const body = LockBody.parse(req.body);
  const [change] = await db.select({ id: menuChangesTable.id }).from(menuChangesTable).where(and(eq(menuChangesTable.id, id), isNull(menuChangesTable.deletedAt)));
  if (!change) { res.status(404).json({ error: "Menu change not found" }); return; }
  const [ing] = await db.select({
    id: ingredientsTable.id, name: ingredientsTable.name, kanbanEnabled: ingredientsTable.kanbanEnabled,
    kanbanQuantity: ingredientsTable.kanbanQuantity, supplierId: ingredientsTable.supplierId,
  }).from(ingredientsTable).where(eq(ingredientsTable.id, body.ingredientId));
  if (!ing) { res.status(404).json({ error: "Ingredient not found" }); return; }
  const setKanban = body.kanbanQuantity != null;
  if ((setKanban || body.orderNow) && !ing.kanbanEnabled) {
    res.status(400).json({ error: `${ing.name} doesn't have a kanban — turn it on in the ingredient's settings first.` });
    return;
  }
  const user = await sessionUser(req);
  await db.transaction(async tx => {
    // Locking in twice keeps the FIRST "before" level, so undo goes all the way back.
    const [earlier] = await tx.select().from(menuChangeActionsTable)
      .where(and(eq(menuChangeActionsTable.menuChangeId, id), eq(menuChangeActionsTable.ingredientId, ing.id)));
    const previous = earlier?.previousKanbanQuantity ?? (setKanban ? ing.kanbanQuantity : null);
    if (setKanban) await tx.update(ingredientsTable).set({ kanbanQuantity: String(body.kanbanQuantity) }).where(eq(ingredientsTable.id, ing.id));
    const values = {
      action: setKanban ? "kanban" : "noted",
      previousKanbanQuantity: previous,
      newKanbanQuantity: setKanban ? String(body.kanbanQuantity) : (earlier?.newKanbanQuantity ?? null),
      queuedOrder: body.orderNow || (earlier?.queuedOrder ?? false),
      byUserId: user.id, byUserName: user.name, createdAt: new Date(),
    };
    if (earlier) await tx.update(menuChangeActionsTable).set(values).where(eq(menuChangeActionsTable.id, earlier.id));
    else await tx.insert(menuChangeActionsTable).values({ menuChangeId: id, ingredientId: ing.id, ...values });
  });
  let alreadyQueued = false;
  if (body.orderNow) ({ alreadyQueued } = await queueKanbanForToday(ing.id, ing.supplierId ?? null, user.id));
  res.json({ ok: true, alreadyQueued });
});

router.delete("/:id/lock/:ingredientId", requireManagerOrAdmin, async (req: Request, res: Response) => {
  const id = idParam(req);
  const ingredientId = idParam(req, "ingredientId");
  if (!id || !ingredientId) { res.status(400).json({ error: "Bad id" }); return; }
  const restored = await db.transaction(async tx => {
    const [a] = await tx.select().from(menuChangeActionsTable)
      .where(and(eq(menuChangeActionsTable.menuChangeId, id), eq(menuChangeActionsTable.ingredientId, ingredientId)));
    if (!a) return null;
    let put = false;
    if (a.action === "kanban" && a.previousKanbanQuantity != null) {
      // Only put the old level back if nobody has changed it since.
      const [ing] = await tx.select({ q: ingredientsTable.kanbanQuantity }).from(ingredientsTable).where(eq(ingredientsTable.id, ingredientId));
      if (ing && a.newKanbanQuantity != null && Number(ing.q) === Number(a.newKanbanQuantity)) {
        await tx.update(ingredientsTable).set({ kanbanQuantity: a.previousKanbanQuantity }).where(eq(ingredientsTable.id, ingredientId));
        put = true;
      }
    }
    await tx.delete(menuChangeActionsTable).where(eq(menuChangeActionsTable.id, a.id));
    return put;
  });
  if (restored == null) { res.status(404).json({ error: "Nothing was locked in for that ingredient" }); return; }
  res.json({ ok: true, kanbanRestored: restored });
});

export default router;
