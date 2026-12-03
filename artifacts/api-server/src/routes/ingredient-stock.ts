/**
 * Stock on the Ingredients and Supplies tables (Graeme, 3 Dec 2026):
 * "make it possible for me to update the stock of any given item … and
 * also show me the stock level". Objective C.
 *
 *   GET /api/ingredient-stock        → { items: [{ ingredientId, stock, countedAt, workedOut }] }
 *   PUT /api/ingredient-stock/:id    { quantity } — record a count, in the item's own unit
 *
 * Reading: any signed-in user. Counting from the tables: managers and admins.
 * A count typed here is exactly a count typed in the Orders page stock box
 * (services/ingredient-stock.ts recordIngredientCount).
 */
import { Router, type IRouter, type Request, type Response } from "express";
import * as z from "zod";
import { validate } from "../middleware/validate";
import { requireManagerOrAdmin } from "../middleware/roles";
import { loadIngredientStock, recordIngredientCount } from "../services/ingredient-stock";

const router: IRouter = Router();

router.get("/", async (_req: Request, res: Response) => {
  try {
    res.json({ items: await loadIngredientStock() });
  } catch (err) {
    console.error("[ingredient-stock] load failed:", err);
    res.status(500).json({ error: "Stock couldn't be worked out just now." });
  }
});

const CountBody = z.object({ quantity: z.number().min(0).max(10_000_000) });

router.put("/:id", requireManagerOrAdmin, validate(CountBody), async (req: Request, res: Response) => {
  const id = Number(req.params["id"]);
  if (!Number.isSafeInteger(id) || id <= 0) { res.status(400).json({ error: "That isn't an item." }); return; }
  const { quantity } = req.body as z.infer<typeof CountBody>;
  try {
    const row = await recordIngredientCount(id, quantity, req.session.userId ?? null);
    if (!row) { res.status(404).json({ error: "That item no longer exists." }); return; }
    res.json({ ingredientId: id, stock: quantity, countedAt: new Date(row.checkedAt ?? Date.now()).toISOString(), workedOut: false });
  } catch (err) {
    console.error("[ingredient-stock] count failed:", err);
    res.status(500).json({ error: "That count didn't save. Try again." });
  }
});

export default router;
