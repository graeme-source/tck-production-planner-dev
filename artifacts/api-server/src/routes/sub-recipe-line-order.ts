/**
 * The order of a sub-recipe's lines (Graeme, 11 Dec 2026; Objective B) —
 * mounted at /api/sub-recipes beside the main sub-recipes router.
 *
 *   GET /:id/line-order   anyone signed in → { order: ["ing-12", "comp-3", …] }
 *   PUT /:id/line-order   managers and admins; { order: [every line key, once] }
 *
 * One order for the whole list (ingredients and the sub-recipes inside it),
 * used by the make checklist at the stations and by the sub-recipe editor.
 * Its own endpoint so a reorder saves on its own, without the big sub-recipe
 * save, and so the checklist can read the order whichever way it got its
 * lines. Rules: lib/sub-recipe-line-order.ts. Columns: migration 0435.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { db, subRecipesTable, subRecipeIngredientsTable, subRecipeSubRecipesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import * as z from "zod";
import { validate } from "../middleware/validate";
import { requireManagerOrAdmin } from "../middleware/roles";
import { checkSubmittedOrder, lineKey, sortLines, type OrderedLine } from "../lib/sub-recipe-line-order";

const router: IRouter = Router();

function idOf(req: Request, res: Response): number | null {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "Invalid sub-recipe" }); return null; }
  return id;
}

async function linesOf(subRecipeId: number): Promise<OrderedLine[]> {
  const [ings, comps] = await Promise.all([
    db.select({ id: subRecipeIngredientsTable.id, sortOrder: subRecipeIngredientsTable.sortOrder })
      .from(subRecipeIngredientsTable).where(eq(subRecipeIngredientsTable.subRecipeId, subRecipeId)),
    db.select({ id: subRecipeSubRecipesTable.id, sortOrder: subRecipeSubRecipesTable.sortOrder })
      .from(subRecipeSubRecipesTable).where(eq(subRecipeSubRecipesTable.subRecipeId, subRecipeId)),
  ]);
  return sortLines([
    ...ings.map(i => ({ kind: "ing" as const, id: i.id, sortOrder: i.sortOrder })),
    ...comps.map(c => ({ kind: "comp" as const, id: c.id, sortOrder: c.sortOrder })),
  ]);
}

router.get("/:id/line-order", async (req: Request, res: Response) => {
  const id = idOf(req, res);
  if (id == null) return;
  res.json({ order: (await linesOf(id)).map(lineKey) });
});

const Body = z.object({
  order: z.array(z.string().regex(/^(ing|comp)-\d+$/, "Not a line of this sub-recipe")).min(1).max(500),
});

router.put("/:id/line-order", requireManagerOrAdmin, validate(Body), async (req: Request, res: Response) => {
  const id = idOf(req, res);
  if (id == null) return;
  const { order } = req.body as z.infer<typeof Body>;
  const [exists] = await db.select({ id: subRecipesTable.id }).from(subRecipesTable).where(eq(subRecipesTable.id, id));
  if (!exists) { res.status(404).json({ error: "Sub-recipe not found" }); return; }

  if (!checkSubmittedOrder(order, await linesOf(id))) {
    res.status(409).json({ error: "This recipe has changed since the list was opened. Close it, open it again and reorder." });
    return;
  }

  await db.transaction(async tx => {
    for (let pos = 0; pos < order.length; pos++) {
      const [kind, rawId] = order[pos].split("-");
      const rowId = Number(rawId);
      if (kind === "ing") {
        await tx.update(subRecipeIngredientsTable).set({ sortOrder: pos + 1 }).where(eq(subRecipeIngredientsTable.id, rowId));
      } else {
        await tx.update(subRecipeSubRecipesTable).set({ sortOrder: pos + 1 }).where(eq(subRecipeSubRecipesTable.id, rowId));
      }
    }
  });
  res.json({ order });
});

export default router;
