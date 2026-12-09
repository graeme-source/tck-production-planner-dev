import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { db, recipesTable, recipeIngredientsTable, recipeSubRecipesTable, recipeMeatMarinadesTable, ingredientsTable, subRecipesTable, subRecipeIngredientsTable, subRecipeSubRecipesTable, appSettingsTable, kanbanItemsTable, productionPlansTable, productionPlanItemsTable, productSpecificationsTable, companyProfileTable, usersTable } from "@workspace/db";
import { eq, inArray, ne, and, gte } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { CreateRecipeBody, UpdateRecipeBody } from "@workspace/api-zod";
import { validate, rawBody } from "../middleware/validate";
import { reconcileRecipeQuid, snapshotLineQuid } from "../lib/quid-store";
import { carryQuid, sentQuid } from "../lib/quid-plan";
import { computeSubRecipeCosts } from "../lib/sub-recipe-costs";
import { ingredientCostsSource, type CostDay } from "../lib/ingredient-cost-history";
import { computeNutrition, declaredPackWeightG } from "../lib/recipe-nutrition";
import { generateQrCode } from "../lib/qr-code";
import { recalculateDptRequirements } from "./dpt-ingredient-requirements";
import { londonDateString } from "../lib/london-time";
import { toGrams, effectivePackSize, hasPackSize, packSizeToStore, costPerKg } from "@workspace/units";
import { NUTRIENT_KEYS, missingNutrients } from "@workspace/product-labels";
import { buildRecipeIngredientDeck } from "../lib/recipe-ingredient-deck";
import { linkVariantToRecipe } from "../lib/recipe-shopify-mapping";
import { actorOf, afterListingLinked, packBarcodeFor } from "../lib/barcode-store";
import { requireManagerOrAdmin } from "../middleware/roles";
import { parseOvenOverride } from "../lib/recipe-oven-override";
import { parseSecondaryColour } from "../lib/recipe-secondary-colour";
import { decideCreateStage, decideMenuTick } from "../lib/recipe-archive-rules";
import * as z from "zod";

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if ((req.session as { userRole?: string }).userRole !== "admin") {
    res.status(403).json({ error: "Admin access required" });
    return;
  }
  next();
}

const RecipeIdParams = z.object({ id: z.coerce.number().int().positive() });

// Draft lifecycle keys (migration 0142) the generated Create/Update bodies
// don't know yet. isDraft: start a new recipe as a draft. publishDraft: this
// save puts a draft on the menu (Edit Recipe, when Core menu / Special is
// ticked on a draft). Moving between stages otherwise goes through
// routes/recipe-archive.ts (/draft, /publish).
const RecipeLifecycleExtras = z.object({
  isDraft: z.boolean().optional(),
  publishDraft: z.boolean().optional(),
});
function lifecycleExtras(body: unknown): z.infer<typeof RecipeLifecycleExtras> | null {
  const parsed = RecipeLifecycleExtras.safeParse(body ?? {});
  return parsed.success ? parsed.data : null;
}

// One microbiological criterion row as stored in product_specifications.micro_criteria (jsonb).
type ProductSpecMicro = { organism?: string; target?: string; maximum?: string; lastTestDate?: string; lastTestLab?: string; lastTestResult?: string };
const ShopifyMappingBody = z.object({
  shopifyVariantId: z.string().min(1, "shopifyVariantId is required"),
  shopifyProductTitle: z.string().nullish(),
  shopifyVariantTitle: z.string().nullish(),
  wonkyVariantId: z.string().nullish(),
  wonkyProductTitle: z.string().nullish(),
  wonkyVariantTitle: z.string().nullish(),
});

const router: IRouter = Router();

function mapRecipe(r: typeof recipesTable.$inferSelect) {
  return {
    ...r,
    servings: Number(r.servings),
    // Blank pack size (migration 0286) counts as 1 for every figure here;
    // packSizeSet tells the recipe form it's blank (nutrition per 100 g only).
    packSize: effectivePackSize(r.packSize),
    packSizeSet: hasPackSize(r.packSize),
    rrp: Number(r.rrp),
    packagingCost: Number(r.packagingCost),
    labourCost: Number(r.labourCost),
    portionsPerBatch: Number(r.portionsPerBatch),
    maxBatchesPerTin: r.maxBatchesPerTin ?? null,
    tinSize: r.tinSize ?? null,
    sopUrl: r.sopUrl ?? null,
    fillWeightGrams: r.fillWeightGrams ? Number(r.fillWeightGrams) : null,
    baseType: r.baseType ?? null,
    baseWeightGrams: r.baseWeightGrams ? Number(r.baseWeightGrams) : null,
    isCoreMenu: r.isCoreMenu ?? false,
    isCurrentSpecial: r.isCurrentSpecial ?? false,
    isFridgeProduct: r.isFridgeProduct ?? false,
    color: r.color ?? null,
    secondaryColor: r.secondaryColor ?? null,
    cookingLossPercent: r.cookingLossPercent != null ? Number(r.cookingLossPercent) : 3,
    builderFillingDeductionGrams: r.builderFillingDeductionGrams != null ? Number(r.builderFillingDeductionGrams) : 0,
    dietaryCategory: r.dietaryCategory ?? null,
    tags: r.tags ?? [],
    // Archive (migration 0141): the list endpoint returns archived recipes
    // too — plans, history and stations still need their names and data —
    // and every picker hides them with activeRecipes() on the client.
    archivedAt: r.archivedAt ? r.archivedAt.toISOString() : null,
    archivedById: r.archivedById ?? null,
    archivedByName: r.archivedByName ?? null,
    // Draft (migration 0142): returned for every recipe; production pickers
    // hide drafts with activeRecipes(), development tools label them.
    isDraft: r.isDraft === true,
    draftedAt: r.draftedAt ? r.draftedAt.toISOString() : null,
    draftedByName: r.draftedByName ?? null,
    publishedAt: r.publishedAt ? r.publishedAt.toISOString() : null,
    publishedByName: r.publishedByName ?? null,
    createdAt: r.createdAt.toISOString(),
  };
}

function normaliseTags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of input) {
    if (typeof t !== "string") continue;
    const trimmed = t.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/** Raw-material cost per batch for each recipe. `asOfDay` (a past London
 *  day) costs it at the ingredient prices in force then — Graeme, 2 Dec 2026,
 *  lib/ingredient-cost-history.ts; without it, today's prices. */
export async function computeCosts(recipeIds: number[], asOfDay?: CostDay | null) {
  if (recipeIds.length === 0) return {};

  const recipeIngredients = asOfDay
    ? (await db.execute<{ recipeId: number; quantity: string; packWeight: string | null; costPerPack: string | null; processingRatio: string | null }>(sql`
        SELECT ri.recipe_id AS "recipeId", ri.quantity::text AS quantity, i.pack_weight::text AS "packWeight",
               i.cost_per_pack::text AS "costPerPack", i.processing_ratio::text AS "processingRatio"
          FROM recipe_ingredients ri
          LEFT JOIN ${ingredientCostsSource(asOfDay)} i ON i.id = ri.ingredient_id
         WHERE ri.recipe_id IN (${sql.join(recipeIds.map(id => sql`${id}`), sql`, `)})
      `)).rows.map(r => ({ ...r, recipeId: Number(r.recipeId) }))
    : await db
    .select({
      recipeId: recipeIngredientsTable.recipeId,
      quantity: recipeIngredientsTable.quantity,
      packWeight: ingredientsTable.packWeight,
      costPerPack: ingredientsTable.costPerPack,
      processingRatio: ingredientsTable.processingRatio,
    })
    .from(recipeIngredientsTable)
    .leftJoin(ingredientsTable, eq(recipeIngredientsTable.ingredientId, ingredientsTable.id))
    .where(inArray(recipeIngredientsTable.recipeId, recipeIds));

  const recipeSubRecipes = await db
    .select({
      recipeId: recipeSubRecipesTable.recipeId,
      subRecipeId: recipeSubRecipesTable.subRecipeId,
      quantity: recipeSubRecipesTable.quantity,
    })
    .from(recipeSubRecipesTable)
    .where(inArray(recipeSubRecipesTable.recipeId, recipeIds));

  const usedSubRecipeIds = [...new Set(
    recipeSubRecipes.map(s => s.subRecipeId).filter((id): id is number => id !== null)
  )];

  let subRecipeCostPerUnit: Record<number, number> = {};
  if (usedSubRecipeIds.length > 0) {
    subRecipeCostPerUnit = await computeSubRecipeCosts(undefined, asOfDay);
  }

  const rawCostByRecipeId: Record<number, number> = {};

  for (const ri of recipeIngredients) {
    const q = Number(ri.quantity);
    const pw = Number(ri.packWeight);
    const cpp = Number(ri.costPerPack);
    const pr = Number(ri.processingRatio) || 1;
    const costPerUnit = pw > 0 ? cpp / pw : 0;
    rawCostByRecipeId[ri.recipeId] = (rawCostByRecipeId[ri.recipeId] ?? 0) + (q / pr) * costPerUnit;
  }

  for (const rs of recipeSubRecipes) {
    if (!rs.subRecipeId) continue;
    const q = Number(rs.quantity);
    const cpu = subRecipeCostPerUnit[rs.subRecipeId] ?? 0;
    rawCostByRecipeId[rs.recipeId] = (rawCostByRecipeId[rs.recipeId] ?? 0) + q * cpu;
  }

  return rawCostByRecipeId;
}

/** Ingredient cost of ONE pack from the batch's raw-material cost — the
 *  recipe page's figure, shared with waste costing (services/waste-costing.ts). */
export function packIngredientCostOf(rawMaterialCostPerBatch: number, servings: number, packSize: number): number {
  const costPerPortion = servings > 0 ? rawMaterialCostPerBatch / servings : 0;
  return costPerPortion * packSize;
}

function enrichWithCosts(
  recipe: ReturnType<typeof mapRecipe>,
  rawMaterialCostPerBatch: number
) {
  const servings = recipe.servings;
  const packSize = recipe.packSize;
  const rrp = recipe.rrp;
  const packagingCost = recipe.packagingCost;
  const labourCost = recipe.labourCost;

  const costPerPortion = servings > 0 ? rawMaterialCostPerBatch / servings : 0;
  const packIngredientCost = packIngredientCostOf(rawMaterialCostPerBatch, servings, packSize);
  const totalPackCost = packIngredientCost + packagingCost + labourCost;
  const grossMargin = rrp > 0 ? ((rrp - totalPackCost) / rrp) * 100 : null;

  return {
    ...recipe,
    rawMaterialCostPerBatch,
    costPerPortion,
    packIngredientCost,
    totalPackCost,
    grossMargin,
  };
}

/** Each recipe's weight as made (ingredients in their own units, sub-recipes
 *  at the weight used) — the same sum the label's declared weight starts
 *  from (gatherRecipeIngredients' asUsedWeightG), for the whole list at once. */
async function computeAsUsedWeights(recipeIds: number[]): Promise<Record<number, number>> {
  if (recipeIds.length === 0) return {};
  const [ings, subs] = await Promise.all([
    db.select({ recipeId: recipeIngredientsTable.recipeId, quantity: recipeIngredientsTable.quantity, unit: ingredientsTable.unit })
      .from(recipeIngredientsTable)
      .leftJoin(ingredientsTable, eq(recipeIngredientsTable.ingredientId, ingredientsTable.id))
      .where(inArray(recipeIngredientsTable.recipeId, recipeIds)),
    db.select({ recipeId: recipeSubRecipesTable.recipeId, quantity: recipeSubRecipesTable.quantity, unit: subRecipesTable.yieldUnit })
      .from(recipeSubRecipesTable)
      .leftJoin(subRecipesTable, eq(recipeSubRecipesTable.subRecipeId, subRecipesTable.id))
      .where(inArray(recipeSubRecipesTable.recipeId, recipeIds)),
  ]);
  const out: Record<number, number> = {};
  for (const row of [...ings, ...subs]) {
    out[row.recipeId] = (out[row.recipeId] ?? 0) + toGrams(Number(row.quantity), row.unit ?? "g");
  }
  return out;
}

router.get("/", async (_req, res) => {
  const rows = await db.select().from(recipesTable).orderBy(recipesTable.name);
  const mapped = rows.map(mapRecipe);
  const ids = mapped.map(r => r.id);
  const [rawCosts, weights] = await Promise.all([computeCosts(ids), computeAsUsedWeights(ids)]);
  res.json(mapped.map(r => {
    const costed = enrichWithCosts(r, rawCosts[r.id] ?? 0);
    // Cost per kg of the declared pack (Graeme, 28 Oct 2026).
    const packG = declaredPackWeightG(weights[r.id] ?? 0, r.cookingLossPercent, r.servings, r.packSizeSet ? r.packSize : null);
    return { ...costed, declaredPackWeightG: packG, costPerKg: packG ? costPerKg(costed.totalPackCost, packG, "g") : null };
  }));
});

interface MarinadeInput {
  rawMeatIngredientId: number;
  marinadeIngredientId?: number | null;
  marinadeSubRecipeId?: number | null;
  gramsPerKg: number;
}

// Fields these routes accept that the generated CreateRecipeBody /
// UpdateRecipeBody schemas haven't caught up with yet — the validate()
// middleware passes unknown fields through, so they reach the handler at
// runtime. marinades is overridden because the generated schema still has
// the old ingredient-only shape (no marinadeSubRecipeId).
type RecipeBodyExtras = {
  dietaryCategory?: string | null;
  tags?: unknown;
  marinades?: MarinadeInput[];
};

function validateMarinades(marinades: MarinadeInput[], recipeIngredientIds: number[]): string | null {
  for (const m of marinades) {
    const hasIng = m.marinadeIngredientId != null;
    const hasSub = m.marinadeSubRecipeId != null;
    if (!hasIng && !hasSub) return "Each marinade must specify either an ingredient or a sub-recipe";
    if (hasIng && hasSub) return "Each marinade must specify either an ingredient or a sub-recipe, not both";
    if (!m.gramsPerKg || m.gramsPerKg <= 0) return "Marinade grams/kg must be greater than 0";
    if (!recipeIngredientIds.includes(m.rawMeatIngredientId)) return "rawMeatIngredientId must reference an ingredient used in this recipe";
  }
  return null;
}

// NOTE: preserveToppingFlags / applyToppingFlags workaround removed.
// The validate middleware now uses .passthrough() so unknown fields are
// never stripped, and the OpenAPI spec has been updated with all fields.

router.post("/", validate(CreateRecipeBody), async (req, res) => {
  const { name, description, servings, servingUnit, category, notes, packSize, rrp, packagingCost, labourCost, portionsPerBatch, targetBuildSeconds, shelfLifeDays, tinSize, maxBatchesPerTin, sopUrl, fillWeightGrams, baseType, baseWeightGrams, isCoreMenu, isCurrentSpecial, color, cookingLossPercent, builderFillingDeductionGrams, dietaryCategory, tags, ingredients, subRecipes, marinades } = req.body as Omit<z.infer<typeof CreateRecipeBody>, "marinades"> & RecipeBodyExtras;

  if (marinades?.length) {
    const recipeIngIds = (ingredients ?? []).map(i => i.ingredientId);
    const marinadeError = validateMarinades(marinades, recipeIngIds);
    if (marinadeError) { res.status(400).json({ error: marinadeError }); return; }
    const meatIds = [...new Set(marinades.map(m => m.rawMeatIngredientId))];
    const meatRows = await db.select({ id: ingredientsTable.id, category: ingredientsTable.category })
      .from(ingredientsTable).where(inArray(ingredientsTable.id, meatIds));
    const nonMeat = meatRows.find(r => r.category !== "raw_meat");
    if (nonMeat) { res.status(400).json({ error: `Ingredient ${nonMeat.id} is not in the raw_meat category` }); return; }
  }

  // Per-recipe oven override (migration 0118) — validated here because the
  // generated CreateRecipeBody doesn't know these keys yet.
  const oven = parseOvenOverride(req.body);
  if (!oven.ok) { res.status(400).json({ error: oven.error }); return; }
  // Optional second identity colour (migration 0185): absent = unchanged,
  // null / "" = None. Not in the generated body schemas yet.
  const secondary = parseSecondaryColour(req.body);
  if (!secondary.ok) { res.status(400).json({ error: secondary.error }); return; }

  const rawLines = rawBody<{ ingredients?: unknown[]; subRecipes?: unknown[] }>(req);

  // Start as a draft (migration 0142)? Omitted = on the menu, as before.
  const extras = lifecycleExtras(req.body);
  if (!extras) { res.status(400).json({ error: "isDraft must be true or false" }); return; }
  const stage = decideCreateStage(extras.isDraft, { isCoreMenu, isCurrentSpecial });
  if (!stage.ok) { res.status(400).json({ error: stage.message, code: "DRAFT_ON_MENU" }); return; }

  const insertValues = {
    name, description,
    servings: String(servings),
    servingUnit, category, notes,
    packSize: packSizeToStore(packSize),
    rrp: String(rrp ?? 0),
    packagingCost: String(packagingCost ?? 0),
    labourCost: String(labourCost ?? 0),
    portionsPerBatch: portionsPerBatch ?? 10,
    targetBuildSeconds: targetBuildSeconds ?? null,
    shelfLifeDays: shelfLifeDays ?? null,
    tinSize: tinSize ?? null,
    maxBatchesPerTin: maxBatchesPerTin ?? null,
    sopUrl: sopUrl ?? null,
    fillWeightGrams: fillWeightGrams != null ? String(fillWeightGrams) : null,
    baseType: baseType ?? null,
    baseWeightGrams: baseWeightGrams != null ? String(baseWeightGrams) : null,
    isCoreMenu: isCoreMenu ?? false,
    isCurrentSpecial: isCurrentSpecial ?? false,
    color: color ?? null,
    cookingLossPercent: cookingLossPercent != null ? String(cookingLossPercent) : "3",
    builderFillingDeductionGrams: builderFillingDeductionGrams != null ? Math.round(Number(builderFillingDeductionGrams)) : 0,
    dietaryCategory: dietaryCategory ?? null,
    tags: normaliseTags(tags),
    isDraft: stage.isDraft,
    draftedAt: stage.isDraft ? new Date() : null,
    ...oven.fields,
    ...secondary.fields,
  };

  // Everything in ONE transaction — a failed ingredient/sub-recipe/marinade
  // insert must roll the recipe row back too, never leave an orphan recipe
  // with no ingredients. (The PUT handler was fixed for this long ago; the
  // POST path had kept the old split writes.)
  const [recipe] = await db.transaction(async (tx) => {
    if (isCurrentSpecial === true) {
      await tx.update(recipesTable).set({ isCurrentSpecial: false });
    }
    const inserted = await tx.insert(recipesTable).values(insertValues).returning();
    const created = inserted[0];

    // QUID: a tick sent on a new line is a person's decision; the rest is
    // decided by the recipe's name (reconcileRecipeQuid below).
    if (ingredients?.length) {
      await tx.insert(recipeIngredientsTable).values(
        ingredients.map((i: { ingredientId: number; quantity: number; marinadeForIngredientId?: number | null; marinadeAddAtCooking?: boolean; marinadePrepAtMain?: boolean; includeInFillingMix?: boolean; quid?: boolean; isTopping?: boolean; showInPrep?: boolean; mixingOverage?: number }, idx: number) => {
          const q = carryQuid(sentQuid(rawLines.ingredients?.[idx]), undefined);
          return {
          recipeId: created.id, ingredientId: i.ingredientId, quantity: String(i.quantity),
          marinadeForIngredientId: i.marinadeForIngredientId ?? null,
          marinadeAddAtCooking: i.marinadeAddAtCooking ?? false,
          marinadePrepAtMain: i.marinadePrepAtMain === true && i.marinadeForIngredientId != null,
          includeInFillingMix: i.includeInFillingMix ?? false,
          quid: q.quid,
          quidSource: q.source,
          isTopping: i.isTopping ?? false,
          showInPrep: i.showInPrep ?? false,
          mixingOverage: String(i.mixingOverage ?? 0),
        }; })
      );
    }
    if (subRecipes?.length) {
      await tx.insert(recipeSubRecipesTable).values(
        subRecipes.map((s: { subRecipeId: number; quantity: number; marinadeForIngredientId?: number | null; marinadeAddAtCooking?: boolean; includeInFillingMix?: boolean; quid?: boolean; isTopping?: boolean; showInPrep?: boolean; mixingOverage?: number }, idx: number) => {
          const q = carryQuid(sentQuid(rawLines.subRecipes?.[idx]), undefined);
          return {
          recipeId: created.id, subRecipeId: s.subRecipeId, quantity: String(s.quantity),
          marinadeForIngredientId: s.marinadeForIngredientId ?? null,
          marinadeAddAtCooking: s.marinadeAddAtCooking ?? false,
          includeInFillingMix: s.includeInFillingMix ?? false,
          quid: q.quid,
          quidSource: q.source,
          isTopping: s.isTopping ?? false,
          showInPrep: s.showInPrep ?? false,
          mixingOverage: String(s.mixingOverage ?? 0),
        }; })
      );
    }
    if (marinades?.length) {
      await tx.insert(recipeMeatMarinadesTable).values(
        marinades.map((m) => ({
          recipeId: created.id,
          rawMeatIngredientId: m.rawMeatIngredientId,
          marinadeIngredientId: m.marinadeIngredientId ?? null,
          marinadeSubRecipeId: m.marinadeSubRecipeId ?? null,
          gramsPerKg: String(m.gramsPerKg),
        }))
      );
    }

    // Automatic QUID: tick what the name names (lib/quid-store.ts).
    await reconcileRecipeQuid(tx, created.id, { apply: true, actorName: "Automatic QUID" });

    return inserted;
  });

  const mapped = mapRecipe(recipe);
  const rawCosts = await computeCosts([recipe.id]);
  res.status(201).json(enrichWithCosts(mapped, rawCosts[recipe.id] ?? 0));
});

router.get("/:id", async (req, res) => {
  const id = Number(req.params.id);
  const [row] = await db.select().from(recipesTable).where(eq(recipesTable.id, id));
  if (!row) { res.status(404).json({ error: "Not found" }); return; }

  const servings = Number(row.servings);

  const ingredientRows = await db
    .select({
      id: recipeIngredientsTable.id,
      ingredientId: recipeIngredientsTable.ingredientId,
      ingredientName: ingredientsTable.name,
      unit: ingredientsTable.unit,
      quantity: recipeIngredientsTable.quantity,
      packWeight: ingredientsTable.packWeight,
      costPerPack: ingredientsTable.costPerPack,
      processingRatio: ingredientsTable.processingRatio,
      marinadeForIngredientId: recipeIngredientsTable.marinadeForIngredientId,
      marinadeAddAtCooking: recipeIngredientsTable.marinadeAddAtCooking,
      marinadePrepAtMain: recipeIngredientsTable.marinadePrepAtMain,
      includeInFillingMix: recipeIngredientsTable.includeInFillingMix,
      quid: recipeIngredientsTable.quid,
      isTopping: recipeIngredientsTable.isTopping,
      showInPrep: recipeIngredientsTable.showInPrep,
      mixingOverage: recipeIngredientsTable.mixingOverage,
    })
    .from(recipeIngredientsTable)
    .leftJoin(ingredientsTable, eq(recipeIngredientsTable.ingredientId, ingredientsTable.id))
    .where(eq(recipeIngredientsTable.recipeId, id));

  const subRows = await db
    .select({
      id: recipeSubRecipesTable.id,
      subRecipeId: recipeSubRecipesTable.subRecipeId,
      subRecipeName: subRecipesTable.name,
      quantity: recipeSubRecipesTable.quantity,
      yieldUnit: subRecipesTable.yieldUnit,
      subYield: subRecipesTable.yield,
      marinadeForIngredientId: recipeSubRecipesTable.marinadeForIngredientId,
      marinadeAddAtCooking: recipeSubRecipesTable.marinadeAddAtCooking,
      includeInFillingMix: recipeSubRecipesTable.includeInFillingMix,
      quid: recipeSubRecipesTable.quid,
      isTopping: recipeSubRecipesTable.isTopping,
      showInPrep: recipeSubRecipesTable.showInPrep,
      mixingOverage: recipeSubRecipesTable.mixingOverage,
    })
    .from(recipeSubRecipesTable)
    .leftJoin(subRecipesTable, eq(recipeSubRecipesTable.subRecipeId, subRecipesTable.id))
    .where(eq(recipeSubRecipesTable.recipeId, id));

  const subRecipeIds = subRows.map(s => s.subRecipeId).filter((x): x is number => x !== null);
  const subCostPerUnit: Record<number, number> = {};
  if (subRecipeIds.length > 0) {
    const allCosts = await computeSubRecipeCosts();
    for (const srId of subRecipeIds) {
      subCostPerUnit[srId] = allCosts[srId] ?? 0;
    }
  }

  const enrichedIngredients = ingredientRows.map(i => {
    const cookedQty = Number(i.quantity);
    const pw = Number(i.packWeight);
    const cpp = Number(i.costPerPack);
    const pr = Number(i.processingRatio) || 1;
    const rawQty = cookedQty / pr;
    const costPerUnit = pw > 0 ? cpp / pw : 0;
    const lineCostBatch = rawQty * costPerUnit;
    const lineCostPortion = servings > 0 ? lineCostBatch / servings : 0;
    return {
      id: i.id,
      ingredientId: i.ingredientId,
      ingredientName: i.ingredientName,
      unit: i.unit,
      quantity: cookedQty,
      rawQuantity: rawQty,
      processingRatio: pr,
      packWeight: pw,
      costPerPack: cpp,
      costPerUnit,
      lineCostBatch,
      lineCostPortion,
      marinadeForIngredientId: i.marinadeForIngredientId ?? null,
      marinadeAddAtCooking: i.marinadeAddAtCooking ?? false,
      marinadePrepAtMain: i.marinadePrepAtMain ?? false,
      includeInFillingMix: i.includeInFillingMix,
      quid: i.quid ?? false,
      isTopping: i.isTopping ?? false,
      mixingOverage: Number(i.mixingOverage ?? 0),
      showInPrep: i.showInPrep ?? false,
    };
  });

  const subIngredientsBySubId: Record<number, Array<{
    ingredientId: number;
    ingredientName: string | null;
    unit: string | null;
    quantity: number;
    processingRatio: number;
    costPerUnit: number;
  }>> = {};
  if (subRecipeIds.length > 0) {
    const subIngRows = await db
      .select({
        subRecipeId: subRecipeIngredientsTable.subRecipeId,
        ingredientId: subRecipeIngredientsTable.ingredientId,
        ingredientName: ingredientsTable.name,
        unit: ingredientsTable.unit,
        quantity: subRecipeIngredientsTable.quantity,
        packWeight: ingredientsTable.packWeight,
        costPerPack: ingredientsTable.costPerPack,
        processingRatio: ingredientsTable.processingRatio,
      })
      .from(subRecipeIngredientsTable)
      .leftJoin(ingredientsTable, eq(subRecipeIngredientsTable.ingredientId, ingredientsTable.id))
      .where(inArray(subRecipeIngredientsTable.subRecipeId, subRecipeIds));
    for (const r of subIngRows) {
      const pw = Number(r.packWeight);
      const cpp = Number(r.costPerPack);
      const costPerUnit = pw > 0 ? cpp / pw : 0;
      const entry = {
        ingredientId: r.ingredientId,
        ingredientName: r.ingredientName,
        unit: r.unit,
        quantity: Number(r.quantity),
        processingRatio: Number(r.processingRatio) || 1,
        costPerUnit,
      };
      if (!subIngredientsBySubId[r.subRecipeId]) subIngredientsBySubId[r.subRecipeId] = [];
      subIngredientsBySubId[r.subRecipeId].push(entry);
    }
  }

  const enrichedSubRecipes = subRows.map(s => {
    const qty = Number(s.quantity);
    const subYield = Number(s.subYield);
    const subCostPerUnitVal = subCostPerUnit[s.subRecipeId!] ?? 0;
    const subBatchCost = subYield > 0 ? subCostPerUnitVal * subYield : 0;
    const lineCostBatch = qty * subCostPerUnitVal;
    const lineCostPortion = servings > 0 ? lineCostBatch / servings : 0;

    const portionFraction = subYield > 0 && servings > 0 ? (qty / subYield) / servings : 0;
    const breakdown = (subIngredientsBySubId[s.subRecipeId!] ?? []).map(ing => {
      const cookedQtyPerPortion = ing.quantity * portionFraction;
      const rawQtyPerPortion = cookedQtyPerPortion / ing.processingRatio;
      const allocatedCostPortion = rawQtyPerPortion * ing.costPerUnit;
      return {
        ingredientId: ing.ingredientId,
        ingredientName: ing.ingredientName,
        unit: ing.unit,
        quantity: cookedQtyPerPortion,
        costPerUnit: ing.costPerUnit,
        allocatedCostBatch: allocatedCostPortion * servings,
        allocatedCostPortion,
      };
    });

    return {
      id: s.id,
      subRecipeId: s.subRecipeId,
      subRecipeName: s.subRecipeName,
      quantity: qty,
      unit: s.yieldUnit,
      subYield,
      subBatchCost,
      subCostPerUnit: subCostPerUnitVal,
      lineCostBatch,
      lineCostPortion,
      breakdown,
      marinadeForIngredientId: s.marinadeForIngredientId ?? null,
      marinadeAddAtCooking: s.marinadeAddAtCooking ?? false,
      includeInFillingMix: s.includeInFillingMix,
      quid: s.quid ?? false,
      isTopping: s.isTopping ?? false,
      mixingOverage: Number(s.mixingOverage ?? 0),
      showInPrep: s.showInPrep ?? false,
    };
  });

  const rawMeatIngAlias = alias(ingredientsTable, "rawMeatIng");
  const marinadeIngAlias = alias(ingredientsTable, "marinadeIng");
  const marinadeSubAlias = alias(subRecipesTable, "marinadeSub");
  const marinadeRows = await db
    .select({
      id: recipeMeatMarinadesTable.id,
      rawMeatIngredientId: recipeMeatMarinadesTable.rawMeatIngredientId,
      rawMeatIngredientName: rawMeatIngAlias.name,
      marinadeIngredientId: recipeMeatMarinadesTable.marinadeIngredientId,
      marinadeIngredientName: marinadeIngAlias.name,
      marinadeSubRecipeId: recipeMeatMarinadesTable.marinadeSubRecipeId,
      marinadeSubRecipeName: marinadeSubAlias.name,
      gramsPerKg: recipeMeatMarinadesTable.gramsPerKg,
    })
    .from(recipeMeatMarinadesTable)
    .leftJoin(rawMeatIngAlias, eq(recipeMeatMarinadesTable.rawMeatIngredientId, rawMeatIngAlias.id))
    .leftJoin(marinadeIngAlias, eq(recipeMeatMarinadesTable.marinadeIngredientId, marinadeIngAlias.id))
    .leftJoin(marinadeSubAlias, eq(recipeMeatMarinadesTable.marinadeSubRecipeId, marinadeSubAlias.id))
    .where(eq(recipeMeatMarinadesTable.recipeId, id));

  const enrichedMarinades = marinadeRows.map(m => ({
    id: m.id,
    rawMeatIngredientId: m.rawMeatIngredientId,
    rawMeatIngredientName: m.rawMeatIngredientName ?? `Ingredient #${m.rawMeatIngredientId}`,
    marinadeIngredientId: m.marinadeIngredientId ?? null,
    marinadeIngredientName: m.marinadeIngredientName ?? null,
    marinadeSubRecipeId: m.marinadeSubRecipeId ?? null,
    marinadeSubRecipeName: m.marinadeSubRecipeName ?? null,
    gramsPerKg: Number(m.gramsPerKg),
  }));

  const mapped = mapRecipe(row);
  const rawCosts = await computeCosts([id]);
  const enriched = enrichWithCosts(mapped, rawCosts[id] ?? 0);

  res.json({
    ...enriched,
    ingredients: enrichedIngredients,
    subRecipes: enrichedSubRecipes,
    marinades: enrichedMarinades,
  });
});

router.put("/:id", validate(UpdateRecipeBody), async (req, res) => {
  const id = Number(req.params.id);
  const { name, description, servings, servingUnit, category, notes, packSize, rrp, packagingCost, labourCost, portionsPerBatch, targetBuildSeconds, shelfLifeDays, tinSize, maxBatchesPerTin, sopUrl, fillWeightGrams, baseType, baseWeightGrams, isCoreMenu, isCurrentSpecial, color, cookingLossPercent, builderFillingDeductionGrams, dietaryCategory, tags, ingredients, subRecipes, marinades } = req.body as Omit<z.infer<typeof UpdateRecipeBody>, "marinades"> & RecipeBodyExtras;
  const rawLines = rawBody<{ ingredients?: unknown[]; subRecipes?: unknown[] }>(req);

  if (marinades?.length) {
    const recipeIngIds = (ingredients ?? []).map(i => i.ingredientId);
    const marinadeError = validateMarinades(marinades, recipeIngIds);
    if (marinadeError) { res.status(400).json({ error: marinadeError }); return; }
    const meatIds = [...new Set(marinades.map(m => m.rawMeatIngredientId))];
    const meatRows = await db.select({ id: ingredientsTable.id, category: ingredientsTable.category })
      .from(ingredientsTable).where(inArray(ingredientsTable.id, meatIds));
    const nonMeat = meatRows.find(r => r.category !== "raw_meat");
    if (nonMeat) { res.status(400).json({ error: `Ingredient ${nonMeat.id} is not in the raw_meat category` }); return; }
  }

  const oven = parseOvenOverride(req.body);
  if (!oven.ok) { res.status(400).json({ error: oven.error }); return; }
  // Optional second identity colour (migration 0185): absent = unchanged,
  // null / "" = None. Not in the generated body schemas yet.
  const secondary = parseSecondaryColour(req.body);
  if (!secondary.ok) { res.status(400).json({ error: secondary.error }); return; }

  // A draft can't be Core menu or the special (migration 0142): ticking
  // either on a draft only saves when this save puts it on the menu.
  const extras = lifecycleExtras(req.body);
  if (!extras) { res.status(400).json({ error: "publishDraft must be true or false" }); return; }
  const [current] = await db.select({ isDraft: recipesTable.isDraft }).from(recipesTable).where(eq(recipesTable.id, id));
  if (!current) { res.status(404).json({ error: "Not found" }); return; }
  const menuTick = decideMenuTick(current.isDraft, { isCoreMenu, isCurrentSpecial }, extras.publishDraft === true);
  if (!menuTick.ok) { res.status(409).json({ error: menuTick.message, code: "DRAFT_ON_MENU" }); return; }
  const publishedBy = menuTick.publish && req.session.userId != null
    ? (await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, req.session.userId)))[0]?.name ?? null
    : null;

  const recipeFields = {
    name, description,
    servings: String(servings),
    servingUnit, category, notes,
    packSize: packSizeToStore(packSize),
    rrp: String(rrp ?? 0),
    packagingCost: String(packagingCost ?? 0),
    labourCost: String(labourCost ?? 0),
    portionsPerBatch: portionsPerBatch ?? 10,
    targetBuildSeconds: targetBuildSeconds ?? null,
    shelfLifeDays: shelfLifeDays ?? null,
    tinSize: tinSize ?? null,
    maxBatchesPerTin: maxBatchesPerTin ?? null,
    sopUrl: sopUrl ?? null,
    fillWeightGrams: fillWeightGrams != null ? String(fillWeightGrams) : null,
    baseType: baseType ?? null,
    baseWeightGrams: baseWeightGrams != null ? String(baseWeightGrams) : null,
    isCoreMenu: isCoreMenu ?? false,
    color: color ?? null,
    cookingLossPercent: cookingLossPercent != null ? String(cookingLossPercent) : "3",
    builderFillingDeductionGrams: builderFillingDeductionGrams != null ? Math.round(Number(builderFillingDeductionGrams)) : 0,
    ...(dietaryCategory !== undefined ? { dietaryCategory: dietaryCategory ?? null } : {}),
    ...(isCurrentSpecial !== undefined ? { isCurrentSpecial } : {}),
    ...(tags !== undefined ? { tags: normaliseTags(tags) } : {}),
    ...(menuTick.publish ? { isDraft: false, publishedAt: new Date(), publishedByName: publishedBy } : {}),
    // Only the oven keys the body actually carries — a client that doesn't
    // send them never wipes a saved override.
    ...oven.fields,
    ...secondary.fields,
  };

  const [updated] = await db.transaction(async (tx) => {
    if (isCurrentSpecial === true) {
      await tx.update(recipesTable)
        .set({ isCurrentSpecial: false })
        .where(ne(recipesTable.id, id));
    }
    const [row] = await tx.update(recipesTable)
      .set(recipeFields)
      .where(eq(recipesTable.id, id))
      .returning();
    if (!row) return [null];

    // Save existing assemblyOrder values before deleting so they can be restored
    const existingIngOrders = await tx.select({
      ingredientId: recipeIngredientsTable.ingredientId,
      assemblyOrder: recipeIngredientsTable.assemblyOrder,
    }).from(recipeIngredientsTable).where(eq(recipeIngredientsTable.recipeId, id));
    const ingOrderMap = new Map(existingIngOrders.map(r => [r.ingredientId, r.assemblyOrder]));

    const existingSubOrders = await tx.select({
      subRecipeId: recipeSubRecipesTable.subRecipeId,
      assemblyOrder: recipeSubRecipesTable.assemblyOrder,
    }).from(recipeSubRecipesTable).where(eq(recipeSubRecipesTable.recipeId, id));
    const subOrderMap = new Map(existingSubOrders.map(r => [r.subRecipeId, r.assemblyOrder]));

    // QUID ticks (and who set them) survive the delete-and-re-insert below;
    // a client that sends a different tick is a person deciding.
    const prevQuid = await snapshotLineQuid(tx, id);

    // Delete and re-insert ingredients/sub-recipes inside the transaction
    // so a failed insert cannot leave the recipe with no ingredients
    await tx.delete(recipeIngredientsTable).where(eq(recipeIngredientsTable.recipeId, id));
    await tx.delete(recipeSubRecipesTable).where(eq(recipeSubRecipesTable.recipeId, id));

    if (marinades !== undefined) {
      await tx.delete(recipeMeatMarinadesTable).where(eq(recipeMeatMarinadesTable.recipeId, id));
    }

    if (ingredients?.length) {
      await tx.insert(recipeIngredientsTable).values(
        ingredients.map((i: { ingredientId: number; quantity: number; marinadeForIngredientId?: number | null; marinadeAddAtCooking?: boolean; marinadePrepAtMain?: boolean; includeInFillingMix?: boolean; quid?: boolean; isTopping?: boolean; showInPrep?: boolean; mixingOverage?: number }, idx: number) => {
          const q = carryQuid(sentQuid(rawLines.ingredients?.[idx]), prevQuid.ing.get(i.ingredientId));
          return {
          recipeId: id, ingredientId: i.ingredientId, quantity: String(i.quantity),
          marinadeForIngredientId: i.marinadeForIngredientId ?? null,
        marinadeAddAtCooking: i.marinadeAddAtCooking ?? false,
          marinadePrepAtMain: i.marinadePrepAtMain === true && i.marinadeForIngredientId != null,
          includeInFillingMix: i.includeInFillingMix ?? false,
          quid: q.quid,
          quidSource: q.source,
          isTopping: i.isTopping ?? false,
          showInPrep: i.showInPrep ?? false,
          mixingOverage: String(i.mixingOverage ?? 0),
          assemblyOrder: ingOrderMap.get(i.ingredientId) ?? null,
        }; })
      );
    }
    if (subRecipes?.length) {
      await tx.insert(recipeSubRecipesTable).values(
        subRecipes.map((s: { subRecipeId: number; quantity: number; marinadeForIngredientId?: number | null; marinadeAddAtCooking?: boolean; includeInFillingMix?: boolean; quid?: boolean; isTopping?: boolean; showInPrep?: boolean; mixingOverage?: number }, idx: number) => {
          const q = carryQuid(sentQuid(rawLines.subRecipes?.[idx]), prevQuid.sub.get(s.subRecipeId));
          return {
          recipeId: id, subRecipeId: s.subRecipeId, quantity: String(s.quantity),
          marinadeForIngredientId: s.marinadeForIngredientId ?? null,
        marinadeAddAtCooking: s.marinadeAddAtCooking ?? false,
          includeInFillingMix: s.includeInFillingMix ?? false,
          quid: q.quid,
          quidSource: q.source,
          isTopping: s.isTopping ?? false,
          showInPrep: s.showInPrep ?? false,
          mixingOverage: String(s.mixingOverage ?? 0),
          assemblyOrder: subOrderMap.get(s.subRecipeId) ?? null,
        }; })
      );
    }
    if (marinades?.length) {
      await tx.insert(recipeMeatMarinadesTable).values(
        marinades.map((m) => ({
          recipeId: id,
          rawMeatIngredientId: m.rawMeatIngredientId,
          marinadeIngredientId: m.marinadeIngredientId ?? null,
          marinadeSubRecipeId: m.marinadeSubRecipeId ?? null,
          gramsPerKg: String(m.gramsPerKg),
        }))
      );
    }

    // Automatic QUID: renamed or lines changed → recheck what the name
    // names; a person's tick or untick is never overwritten.
    await reconcileRecipeQuid(tx, id, { apply: true, actorName: "Automatic QUID" });

    return [row];
  });

  if (!updated) { res.status(404).json({ error: "Not found" }); return; }

  const today = londonDateString();
  const draftPlansWithRecipe = await db
    .select({ itemId: productionPlanItemsTable.id })
    .from(productionPlanItemsTable)
    .innerJoin(productionPlansTable, eq(productionPlanItemsTable.planId, productionPlansTable.id))
    .where(and(
      eq(productionPlanItemsTable.recipeId, id),
      eq(productionPlansTable.status, "draft"),
      gte(productionPlansTable.planDate, today),
    ));

  if (draftPlansWithRecipe.length > 0) {
    await db.update(productionPlanItemsTable)
      .set({
        tinSize: updated.tinSize ?? null,
        maxBatchesPerTin: updated.maxBatchesPerTin ?? null,
        sopUrl: updated.sopUrl ?? null,
      })
      .where(inArray(productionPlanItemsTable.id, draftPlansWithRecipe.map(r => r.itemId)));
  }

  const mapped = mapRecipe(updated);
  const rawCosts = await computeCosts([id]);
  res.json(enrichWithCosts(mapped, rawCosts[id] ?? 0));

  // Recipe ingredients changed — recalculate DPT ingredient requirements
  recalculateDptRequirements().catch(err =>
    console.error("Auto-recalculate DPT after recipe update failed:", err)
  );
});

router.patch("/:id/special", async (req, res) => {
  const id = Number(req.params.id);
  const { isCurrentSpecial } = req.body as { isCurrentSpecial: boolean };
  if (typeof isCurrentSpecial !== "boolean") {
    res.status(400).json({ error: "isCurrentSpecial must be a boolean" });
    return;
  }
  // A draft can't be the special (migration 0142) — put it on the menu first.
  if (isCurrentSpecial) {
    const [current] = await db.select({ isDraft: recipesTable.isDraft }).from(recipesTable).where(eq(recipesTable.id, id));
    const tick = decideMenuTick(current?.isDraft === true, { isCurrentSpecial: true }, false);
    if (!tick.ok) { res.status(409).json({ error: tick.message, code: "DRAFT_ON_MENU" }); return; }
  }

  let updatedRow: typeof recipesTable.$inferSelect | undefined;

  if (isCurrentSpecial) {
    await db.transaction(async (tx) => {
      await tx.update(recipesTable).set({ isCurrentSpecial: false }).where(ne(recipesTable.id, id));
      const [row] = await tx.update(recipesTable)
        .set({ isCurrentSpecial: true })
        .where(eq(recipesTable.id, id))
        .returning();
      updatedRow = row;
    });
  } else {
    const [row] = await db.update(recipesTable)
      .set({ isCurrentSpecial: false })
      .where(eq(recipesTable.id, id))
      .returning();
    updatedRow = row;
  }

  if (!updatedRow) { res.status(404).json({ error: "Not found" }); return; }
  res.json({ id: updatedRow.id, isCurrentSpecial: updatedRow.isCurrentSpecial });
});

// Destructive: cascades through recipe_ingredients into plan history.
// Managers and admins only (Graeme, 2026-08-20).
router.delete("/:id", requireManagerOrAdmin, async (req, res) => {
  const id = Number(req.params.id);
  await db.delete(recipesTable).where(eq(recipesTable.id, id));
  res.status(204).send();
});

// ── Recipe → Shopify variant mapping CRUD ────────────────────────────────────
// Multiple Shopify variants can map to the same recipe.

// Which pinned Label LIVE design prints this recipe's ingredient-deck
// label (designs differ per recipe — deck length and extra info vary).
// Null clears the mapping. The design name must match the design pinned
// to Label LIVE's Home screen on the printing PC.
router.put("/:id/label-design", async (req, res) => {
  const parsed = RecipeIdParams.safeParse({ id: req.params.id });
  if (!parsed.success) { res.status(400).json({ error: "Invalid recipe id" }); return; }
  const raw = (req.body as { designName?: unknown } | undefined)?.designName;
  if (raw !== null && raw !== undefined && typeof raw !== "string") {
    res.status(400).json({ error: "designName must be a string or null" });
    return;
  }
  const designName = typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
  const [row] = await db.update(recipesTable)
    .set({ labelLiveDesignName: designName })
    .where(eq(recipesTable.id, parsed.data.id))
    .returning({ id: recipesTable.id, labelLiveDesignName: recipesTable.labelLiveDesignName });
  if (!row) { res.status(404).json({ error: "Not found" }); return; }
  res.json(row);
});

// Toggle "fridge product" — wrapped and held in the production fridge, as
// opposed to frozen / F2F / clearance lines. Dedicated endpoint (like
// /:id/special and /:id/label-design) so it needs no OpenAPI codegen round.
router.put("/:id/fridge-product", async (req, res) => {
  const parsed = RecipeIdParams.safeParse({ id: req.params.id });
  if (!parsed.success) { res.status(400).json({ error: "Invalid recipe id" }); return; }
  const raw = (req.body as { isFridgeProduct?: unknown } | undefined)?.isFridgeProduct;
  if (typeof raw !== "boolean") {
    res.status(400).json({ error: "isFridgeProduct must be a boolean" });
    return;
  }
  const [row] = await db.update(recipesTable)
    .set({ isFridgeProduct: raw })
    .where(eq(recipesTable.id, parsed.data.id))
    .returning({ id: recipesTable.id, isFridgeProduct: recipesTable.isFridgeProduct });
  if (!row) { res.status(404).json({ error: "Not found" }); return; }
  res.json(row);
});

// Set just the build time (seconds per batch, one builder) — the "Use
// suggested" button on the Recipes page's Timing data card (2026-09-25).
// Dedicated, like /:id/fridge-product: PUT /:id is a full replace that
// deletes and re-inserts every ingredient row, so a one-tap single-field
// save must never go through it.
const BuildTimeBody = z.object({ targetBuildSeconds: z.number().int().min(10).max(3600) });
router.put("/:id/build-time", requireManagerOrAdmin, validate(BuildTimeBody), async (req, res) => {
  const parsed = RecipeIdParams.safeParse({ id: req.params.id });
  if (!parsed.success) { res.status(400).json({ error: "Invalid recipe id" }); return; }
  const { targetBuildSeconds } = req.body as z.infer<typeof BuildTimeBody>;
  const [row] = await db.update(recipesTable)
    .set({ targetBuildSeconds })
    .where(eq(recipesTable.id, parsed.data.id))
    .returning({ id: recipesTable.id, targetBuildSeconds: recipesTable.targetBuildSeconds });
  if (!row) { res.status(404).json({ error: "Not found" }); return; }
  res.json(row);
});

router.get("/:id/shopify-mapping", async (req, res) => {
  const parsed = RecipeIdParams.safeParse({ id: req.params.id });
  if (!parsed.success) { res.status(400).json({ error: "Invalid recipe id" }); return; }
  const recipeId = parsed.data.id;
  try {
    const rows = await db.execute(sql`
      SELECT * FROM recipe_shopify_mappings WHERE recipe_id = ${recipeId} ORDER BY created_at
    `);
    res.json(rows.rows);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

// Add a variant mapping (POST instead of PUT — multiple allowed per recipe)
router.post("/:id/shopify-mapping", async (req, res) => {
  const parsedParams = RecipeIdParams.safeParse({ id: req.params.id });
  if (!parsedParams.success) { res.status(400).json({ error: "Invalid recipe id" }); return; }
  const parsedBody = ShopifyMappingBody.safeParse(req.body);
  if (!parsedBody.success) {
    res.status(400).json({ error: parsedBody.error.issues[0]?.message ?? "Invalid request body" });
    return;
  }
  const recipeId = parsedParams.data.id;
  const { shopifyVariantId, shopifyProductTitle, shopifyVariantTitle, wonkyVariantId, wonkyProductTitle, wonkyVariantTitle } = parsedBody.data;
  try {
    const [recipe] = await db.select({ id: recipesTable.id }).from(recipesTable).where(eq(recipesTable.id, recipeId));
    if (!recipe) { res.status(404).json({ error: "Recipe not found" }); return; }
    await linkVariantToRecipe(db, { recipeId, shopifyVariantId, shopifyProductTitle, shopifyVariantTitle, wonkyVariantId, wonkyProductTitle, wonkyVariantTitle }, "reassign");
    // Pull the SKU off Shopify and stash it on the mapping so the
    // packing checklists can sort recipes in SKU order. Best-effort —
    // network failures don't fail the mapping save.
    try {
      const { getVariantSkus } = await import("../services/shopify");
      const skus = await getVariantSkus([shopifyVariantId]);
      const sku = skus.get(shopifyVariantId);
      if (sku) {
        await db.execute(sql`UPDATE recipe_shopify_mappings SET shopify_sku = ${sku} WHERE shopify_variant_id = ${shopifyVariantId}`);
      }
    } catch (skuErr) {
      console.warn("[recipes] shopify_sku sync failed:", skuErr instanceof Error ? skuErr.message : skuErr);
    }
    // The barcode held for this recipe (or its product's existing one) goes
    // onto the new listing and is sent to Shopify (lib/barcode-store.ts).
    await afterListingLinked(recipeId, await actorOf(req.session.userId)).catch(err => console.error("[recipes] barcode after linking failed:", err));
    const saved = await db.execute(sql`SELECT * FROM recipe_shopify_mappings WHERE recipe_id = ${recipeId} ORDER BY created_at`);
    res.json(saved.rows);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

// Legacy PUT — still works, adds/updates a mapping
router.put("/:id/shopify-mapping", async (req, res) => {
  const parsedParams = RecipeIdParams.safeParse({ id: req.params.id });
  if (!parsedParams.success) { res.status(400).json({ error: "Invalid recipe id" }); return; }
  const parsedBody = ShopifyMappingBody.safeParse(req.body);
  if (!parsedBody.success) {
    res.status(400).json({ error: parsedBody.error.issues[0]?.message ?? "Invalid request body" });
    return;
  }
  const recipeId = parsedParams.data.id;
  const { shopifyVariantId, shopifyProductTitle, shopifyVariantTitle, wonkyVariantId, wonkyProductTitle, wonkyVariantTitle } = parsedBody.data;
  try {
    const [recipe] = await db.select({ id: recipesTable.id }).from(recipesTable).where(eq(recipesTable.id, recipeId));
    if (!recipe) { res.status(404).json({ error: "Recipe not found" }); return; }
    await linkVariantToRecipe(db, { recipeId, shopifyVariantId, shopifyProductTitle, shopifyVariantTitle, wonkyVariantId, wonkyProductTitle, wonkyVariantTitle }, "reassign");
    // Pull the SKU off Shopify and stash it on the mapping so the
    // packing checklists can sort recipes in SKU order. Best-effort —
    // network failures don't fail the mapping save.
    try {
      const { getVariantSkus } = await import("../services/shopify");
      const skus = await getVariantSkus([shopifyVariantId]);
      const sku = skus.get(shopifyVariantId);
      if (sku) {
        await db.execute(sql`UPDATE recipe_shopify_mappings SET shopify_sku = ${sku} WHERE shopify_variant_id = ${shopifyVariantId}`);
      }
    } catch (skuErr) {
      console.warn("[recipes] shopify_sku sync failed:", skuErr instanceof Error ? skuErr.message : skuErr);
    }
    // The barcode held for this recipe (or its product's existing one) goes
    // onto the new listing and is sent to Shopify (lib/barcode-store.ts).
    await afterListingLinked(recipeId, await actorOf(req.session.userId)).catch(err => console.error("[recipes] barcode after linking failed:", err));
    const saved = await db.execute(sql`SELECT * FROM recipe_shopify_mappings WHERE recipe_id = ${recipeId} ORDER BY created_at`);
    res.json(saved.rows);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

// Delete a specific variant mapping
router.delete("/:id/shopify-mapping/:variantId", async (req, res) => {
  const parsed = RecipeIdParams.safeParse({ id: req.params.id });
  if (!parsed.success) { res.status(400).json({ error: "Invalid recipe id" }); return; }
  const variantId = req.params.variantId;
  try {
    await db.execute(sql`DELETE FROM recipe_shopify_mappings WHERE recipe_id = ${parsed.data.id} AND shopify_variant_id = ${variantId}`);
    res.json({ ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

// Delete all mappings for a recipe (legacy)
router.delete("/:id/shopify-mapping", async (req, res) => {
  const parsed = RecipeIdParams.safeParse({ id: req.params.id });
  if (!parsed.success) { res.status(400).json({ error: "Invalid recipe id" }); return; }
  try {
    await db.execute(sql`DELETE FROM recipe_shopify_mappings WHERE recipe_id = ${parsed.data.id}`);
    res.json({ ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

// One shared "what is missing" rule — also drives the amber chips on the
// recipe / sub-recipe editor rows (@workspace/product-labels ingredient-gaps).
type NutrientKey = typeof NUTRIENT_KEYS[number];

interface IngredientNutrientRow {
  ingredientId: number;
  name: string;
  quantityG: number;
  labelDeclaration: string | null;
  allergens: string[];
  nutrients: Record<NutrientKey, number | null>;
}

export async function gatherRecipeIngredients(recipeId: number): Promise<{
  items: IngredientNutrientRow[];
  totalWeightG: number;
  /** The recipe's weight AS MADE: each ingredient plus each sub-recipe at
   *  the amount actually put in — the Declared Weights card's "Total raw".
   *  A cooked sub-recipe (braised beef at ~64% yield) counts at its cooked
   *  weight here, while `items` carries its raw ingredients' nutrients. */
  asUsedWeightG: number;
  cookingLossPercent: number;
  portionsPerBatch: number;
  // `servings` is the recipe's "Output / Recipe Size" — i.e. how many
  // portions the ingredient quantities in this recipe add up to.
  // Typically 1 (one calzone = one portion). It is the correct divisor
  // for per-portion weight and nutrition, NOT portionsPerBatch (which is
  // a separate production-batching figure).
  servings: number;
  packSize: number;
  /** Pack size blank (migration 0286): nutrition per 100 g only. */
  per100gOnly: boolean;
  missingNutritionals: string[];
  missingNutritionalDetail: Array<{ ingredientId: number; name: string; missing: string[] }>;
  missingDeclarations: string[];
  missingDeclarationDetail: Array<{ ingredientId: number; name: string }>;
}> {
  const [recipe] = await db.select().from(recipesTable).where(eq(recipesTable.id, recipeId));
  if (!recipe) throw new Error("Recipe not found");

  const cookingLossPercent = Number(recipe.cookingLossPercent) || 3;
  const portionsPerBatch = recipe.portionsPerBatch ?? 10;
  const servings = Number(recipe.servings) || 1;
  const packSize = effectivePackSize(recipe.packSize);

  const directIngs = await db
    .select({
      ingredientId: recipeIngredientsTable.ingredientId,
      quantity: recipeIngredientsTable.quantity,
      name: ingredientsTable.name,
      unit: ingredientsTable.unit,
      labelDeclaration: ingredientsTable.labelDeclaration,
      allergens: ingredientsTable.allergens,
      energyKj: ingredientsTable.energyKj,
      energyKcal: ingredientsTable.energyKcal,
      fat: ingredientsTable.fat,
      saturates: ingredientsTable.saturates,
      carbohydrate: ingredientsTable.carbohydrate,
      sugars: ingredientsTable.sugars,
      protein: ingredientsTable.protein,
      fibre: ingredientsTable.fibre,
      salt: ingredientsTable.salt,
    })
    .from(recipeIngredientsTable)
    .innerJoin(ingredientsTable, eq(recipeIngredientsTable.ingredientId, ingredientsTable.id))
    .where(eq(recipeIngredientsTable.recipeId, recipeId));

  const items: IngredientNutrientRow[] = directIngs.map(i => ({
    ingredientId: i.ingredientId,
    name: i.name,
    // Recipe quantities are stored in the ingredient's native unit — a kg
    // ingredient entered as 1.2 must contribute 1200 g here, not 1.2 g.
    quantityG: toGrams(Number(i.quantity), i.unit),
    labelDeclaration: i.labelDeclaration,
    allergens: (i.allergens as string[] | null) ?? [],
    nutrients: {
      energyKj: i.energyKj != null ? Number(i.energyKj) : null,
      energyKcal: i.energyKcal != null ? Number(i.energyKcal) : null,
      fat: i.fat != null ? Number(i.fat) : null,
      saturates: i.saturates != null ? Number(i.saturates) : null,
      carbohydrate: i.carbohydrate != null ? Number(i.carbohydrate) : null,
      sugars: i.sugars != null ? Number(i.sugars) : null,
      fibre: i.fibre != null ? Number(i.fibre) : null,
      protein: i.protein != null ? Number(i.protein) : null,
      salt: i.salt != null ? Number(i.salt) : null,
    },
  }));

  const subRecipeLinks = await db
    .select({
      subRecipeId: recipeSubRecipesTable.subRecipeId,
      quantity: recipeSubRecipesTable.quantity,
    })
    .from(recipeSubRecipesTable)
    .where(eq(recipeSubRecipesTable.recipeId, recipeId));

  // Add one ingredient's contribution into `items`, merging by ingredient so an
  // ingredient reached via several paths is counted once with summed weight.
  const addItem = (
    row: {
      ingredientId: number; name: string; labelDeclaration: string | null;
      allergens: unknown; energyKj: unknown; energyKcal: unknown; fat: unknown;
      saturates: unknown; carbohydrate: unknown; sugars: unknown; protein: unknown;
      fibre: unknown; salt: unknown;
    },
    quantityG: number,
  ) => {
    const num = (v: unknown) => (v != null ? Number(v) : null);
    const existing = items.find(it => it.ingredientId === row.ingredientId);
    if (existing) {
      existing.quantityG += quantityG;
      return;
    }
    items.push({
      ingredientId: row.ingredientId,
      name: row.name,
      quantityG,
      labelDeclaration: row.labelDeclaration,
      allergens: (row.allergens as string[] | null) ?? [],
      nutrients: {
        energyKj: num(row.energyKj), energyKcal: num(row.energyKcal), fat: num(row.fat),
        saturates: num(row.saturates), carbohydrate: num(row.carbohydrate), sugars: num(row.sugars),
        fibre: num(row.fibre), protein: num(row.protein), salt: num(row.salt),
      },
    });
  };

  // Walk a sub-recipe to ANY depth, scaling each level's quantities by how much
  // of that sub-recipe is actually used. Previously this only descended one
  // level, so ingredients inside a nested sub-recipe (e.g. Tomato Base ->
  // Normal Base Dry Mix) were absent from the totals entirely — understating
  // nutrition and making them impossible to report as missing.
  // `ancestorPath` guards against a cyclic definition (A -> B -> A).
  const walkSubRecipe = async (subRecipeId: number, usedG: number, ancestorPath: number[]): Promise<void> => {
    if (ancestorPath.includes(subRecipeId)) return; // cycle — stop descending
    const [subRecipe] = await db.select().from(subRecipesTable).where(eq(subRecipesTable.id, subRecipeId));
    if (!subRecipe) return;

    const srYield = Number(subRecipe.yield) || 1;
    const scaleFactor = usedG / srYield;
    const path = [...ancestorPath, subRecipeId];

    const srIngs = await db
      .select({
        ingredientId: subRecipeIngredientsTable.ingredientId,
        quantity: subRecipeIngredientsTable.quantity,
        name: ingredientsTable.name,
        unit: ingredientsTable.unit,
        labelDeclaration: ingredientsTable.labelDeclaration,
        allergens: ingredientsTable.allergens,
        energyKj: ingredientsTable.energyKj,
        energyKcal: ingredientsTable.energyKcal,
        fat: ingredientsTable.fat,
        saturates: ingredientsTable.saturates,
        carbohydrate: ingredientsTable.carbohydrate,
        sugars: ingredientsTable.sugars,
        protein: ingredientsTable.protein,
        fibre: ingredientsTable.fibre,
        salt: ingredientsTable.salt,
      })
      .from(subRecipeIngredientsTable)
      .innerJoin(ingredientsTable, eq(subRecipeIngredientsTable.ingredientId, ingredientsTable.id))
      .where(eq(subRecipeIngredientsTable.subRecipeId, subRecipeId));

    // Sub-recipe ingredient quantities are in each ingredient's native unit;
    // the scale factor is dimensionless (used ÷ yield in the same unit).
    for (const si of srIngs) addItem(si, toGrams(Number(si.quantity), si.unit) * scaleFactor);

    // Descend into nested sub-recipes, scaling their used weight the same way.
    const nested = await db
      .select({
        componentSubRecipeId: subRecipeSubRecipesTable.componentSubRecipeId,
        quantity: subRecipeSubRecipesTable.quantity,
      })
      .from(subRecipeSubRecipesTable)
      .where(eq(subRecipeSubRecipesTable.subRecipeId, subRecipeId));

    for (const nl of nested) {
      await walkSubRecipe(nl.componentSubRecipeId, Number(nl.quantity) * scaleFactor, path);
    }
  };

  for (const sr of subRecipeLinks) {
    await walkSubRecipe(sr.subRecipeId, Number(sr.quantity), []);
  }

  const totalWeightG = items.reduce((sum, i) => sum + i.quantityG, 0);
  // As made (Graeme, 27 Oct 2026): sub-recipes at the weight used, in their
  // own yield unit — the same sum as the recipe page's Declared Weights.
  const linkedSubs = subRecipeLinks.length
    ? await db.select({ id: subRecipesTable.id, yieldUnit: subRecipesTable.yieldUnit }).from(subRecipesTable)
        .where(inArray(subRecipesTable.id, subRecipeLinks.map(l => l.subRecipeId)))
    : [];
  const subUnit = new Map(linkedSubs.map(s => [s.id, s.yieldUnit]));
  const asUsedWeightG =
    directIngs.reduce((sum, i) => sum + toGrams(Number(i.quantity), i.unit), 0)
    + subRecipeLinks.reduce((sum, l) => sum + toGrams(Number(l.quantity), subUnit.get(l.subRecipeId) ?? "g"), 0);

  // An ingredient counts as "missing nutritionals" if ANY per-100g value is
  // absent, not only when every one is. A partially-filled ingredient still
  // silently understates whichever nutrients it lacks, so the panel must not
  // be treated as complete until every value on every ingredient is present.
  const missingNutritionals = items
    .filter(i => missingNutrients(i.nutrients).length > 0)
    .map(i => i.name);

  // Which specific nutrients are absent, per ingredient — so the UI can say
  // "Mozzarella: fat, saturates" rather than just naming the ingredient.
  const missingNutritionalDetail = items
    .filter(i => missingNutrients(i.nutrients).length > 0)
    .map(i => ({
      ingredientId: i.ingredientId,
      name: i.name,
      missing: missingNutrients(i.nutrients),
    }));

  const missingDeclarations = items
    .filter(i => !i.labelDeclaration)
    .map(i => i.name);

  // With ids, so the client can link each name straight to the ingredient's
  // edit dialog instead of leaving Graeme to hunt it down in Inventory.
  const missingDeclarationDetail = items
    .filter(i => !i.labelDeclaration && i.ingredientId != null)
    .map(i => ({ ingredientId: i.ingredientId, name: i.name }));

  return {
    items, totalWeightG, asUsedWeightG, cookingLossPercent, portionsPerBatch, servings, packSize,
    per100gOnly: !hasPackSize(recipe.packSize),
    missingNutritionals, missingNutritionalDetail, missingDeclarations, missingDeclarationDetail,
  };
}

/** A recipe's nutrition panel (per 100 g and per portion) — the body of
 *  GET /:id/nutritionals, also used by the website sync
 *  (lib/upf-shopify-sync.ts) so both always agree. */
export async function computeRecipeNutritionals(recipeId: number) {
  const { items, asUsedWeightG, cookingLossPercent, portionsPerBatch, servings, packSize, per100gOnly, missingNutritionals, missingNutritionalDetail, missingDeclarations, missingDeclarationDetail } =
    await gatherRecipeIngredients(recipeId);

  // Ingredient quantities sum to the recipe-size weight (servings portions),
  // not a per-batch weight, so the portion divisor is servings — not
  // portionsPerBatch. Cooking loss is water: it concentrates per 100 g but
  // never reduces per portion (see lib/recipe-nutrition.ts).
  const { totalRawWeightG, cookedWeightG, portionWeightG, per100g, perPortion } =
    computeNutrition(items, cookingLossPercent, servings, asUsedWeightG);
  const declaredPackWeightG = Math.round(portionWeightG * packSize);

  // No pack size (migration 0286, e.g. fried chicken sold by weight):
  // per 100 g only. The portion / pack weights and the per-portion column
  // are null so nothing downstream can print a misleading "per portion".
  return {
    totalRawWeightG: Math.round(totalRawWeightG),
    cookingLossPercent,
    cookedWeightG: Math.round(cookedWeightG),
    portionsPerBatch,
    servings,
    per100gOnly,
    portionWeightG: per100gOnly ? null : portionWeightG,
    packSize,
    declaredPackWeightG: per100gOnly ? null : declaredPackWeightG,
    per100g,
    perPortion: per100gOnly ? null : perPortion,
    completeness: {
      totalIngredients: items.length,
      missingNutritionals,
      missingNutritionalDetail,
      missingDeclarations,
      missingDeclarationDetail,
      isComplete: missingNutritionals.length === 0 && missingDeclarations.length === 0,
    },
  };
}

router.get("/:id/nutritionals", async (req, res) => {
  const parsed = RecipeIdParams.safeParse({ id: req.params.id });
  if (!parsed.success) { res.status(400).json({ error: "Invalid recipe id" }); return; }

  try {
    res.json(await computeRecipeNutritionals(parsed.data.id));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === "Recipe not found") { res.status(404).json({ error: msg }); return; }
    res.status(500).json({ error: msg });
  }
});

// declarationNeedsWrapper moved to lib/recipe-ingredient-deck.ts (re-exported here).
export { declarationNeedsWrapper } from "../lib/recipe-ingredient-deck";

// Bolding is TEXT-driven (every allergen word printed in a declaration gets
// emphasised, as UK FIC requires) while the recipe-level allergen list stays
// TICK-driven — with any declaration-vs-ticks mismatch reported so the
// ingredient data gets fixed rather than silently diverging. (Built in
// lib/recipe-ingredient-deck.ts.)

router.get("/:id/ingredient-deck", async (req, res) => {
  const parsed = RecipeIdParams.safeParse({ id: req.params.id });
  if (!parsed.success) { res.status(400).json({ error: "Invalid recipe id" }); return; }

  try {
    const recipeId = parsed.data.id;
    const [recipe] = await db.select({ id: recipesTable.id }).from(recipesTable).where(eq(recipesTable.id, recipeId));
    if (!recipe) { res.status(404).json({ error: "Recipe not found" }); return; }
    // The deck itself is built in lib/recipe-ingredient-deck.ts (shared with
    // the product-label system).
    res.json(await buildRecipeIngredientDeck(recipeId));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === "Recipe not found") { res.status(404).json({ error: msg }); return; }
    res.status(500).json({ error: msg });
  }
});

// ── Push ingredient deck to the Shopify website ────────────────────────────
// Writes the deck (with allergen bolding), the standard allergen statement
// and the legal disclaimer into the `custom.ingredient_deck` rich-text
// metafield on every Shopify PRODUCT linked to this recipe (via the main /
// wonky / 8-pack variant mappings). That metafield is what the storefront
// theme renders on product pages, so this replaces the old copy-paste flow.
// The document itself is built by lib/shopify-rich-text.ts (shared with the
// test-box product creator); the write goes through the side-effect guard.

router.post("/:id/push-ingredient-deck", requireAdmin, async (req, res) => {
  const parsed = RecipeIdParams.safeParse({ id: req.params.id });
  if (!parsed.success) { res.status(400).json({ error: "Invalid recipe id" }); return; }
  const recipeId = parsed.data.id;
  // ?dryRun=1 builds everything and reports which products WOULD be updated
  // without writing — the UI uses it as the confirm step before publishing.
  const dryRun = req.query["dryRun"] === "1";
  const { shopifyGraphQL, shopifyGraphQLWrite, ShopifyWritesBlockedError } = await import("../services/shopify");
  const { ingredientDeckDocument } = await import("../lib/shopify-rich-text");

  try {
    const [recipe] = await db.select().from(recipesTable).where(eq(recipesTable.id, recipeId));
    if (!recipe) { res.status(404).json({ error: "Recipe not found" }); return; }

    // Deck over loopback so the pushed content always matches the app's own
    // deck view (same pattern as the spec-sheet PDF).
    const port = process.env["PORT"];
    if (!port) { res.status(500).json({ error: "Server PORT not set — cannot build the deck" }); return; }
    const deckResp = await fetch(`http://127.0.0.1:${port}/api/recipes/${recipeId}/ingredient-deck`, {
      headers: { cookie: req.headers.cookie ?? "" },
    });
    if (!deckResp.ok) { res.status(502).json({ error: "Could not build the ingredient deck" }); return; }
    const deck = (await deckResp.json()) as {
      deckText: string;
      mayContainStatement: string | null;
      missingDeclarations: string[];
      unwrappedDeclarations: string[];
      isComplete: boolean;
    };

    // Never publish an incomplete (potentially unlawful) declaration.
    if (!deck.isComplete) {
      res.status(422).json({
        error: "The deck isn't ready to publish — fix the flagged declarations first.",
        missingDeclarations: deck.missingDeclarations,
        unwrappedDeclarations: deck.unwrappedDeclarations,
      });
      return;
    }

    const [disclaimerRow] = await db
      .select({ value: appSettingsTable.value })
      .from(appSettingsTable)
      .where(eq(appSettingsTable.key, "legal_disclaimer_statement"));
    const disclaimer = disclaimerRow?.value || null;

    // All Shopify variants linked to this recipe → their parent products.
    const mappingRows = await db.execute<{
      shopify_variant_id: string | null;
      wonky_variant_id: string | null;
      eight_pack_variant_id: string | null;
    }>(sql`
      SELECT shopify_variant_id, wonky_variant_id, eight_pack_variant_id
      FROM recipe_shopify_mappings WHERE recipe_id = ${recipeId}
    `);
    const variantIds = [...new Set(
      mappingRows.rows
        .flatMap(r => [r.shopify_variant_id, r.wonky_variant_id, r.eight_pack_variant_id])
        .filter((v): v is string => !!v && v.trim() !== ""),
    )];
    if (variantIds.length === 0) {
      res.status(422).json({ error: "This recipe has no linked Shopify variants — link it on the recipe's Shopify mapping first." });
      return;
    }

    const nodes = await shopifyGraphQL<{
      nodes: Array<{ id: string; product: { id: string; title: string } } | null>;
    }>(
      `query ($ids: [ID!]!) {
        nodes(ids: $ids) {
          ... on ProductVariant { id product { id title } }
        }
      }`,
      { ids: variantIds.map(v => `gid://shopify/ProductVariant/${v}`) },
    );
    const products = new Map<string, string>(); // gid → title
    for (const n of nodes.nodes) {
      if (n?.product) products.set(n.product.id, n.product.title);
    }
    if (products.size === 0) {
      res.status(422).json({ error: "None of the linked variants exist on Shopify any more — re-link the recipe." });
      return;
    }

    // Shopify rich-text document: deck paragraph, allergen statement,
    // legal disclaimer.
    const value = JSON.stringify(ingredientDeckDocument({ deckText: deck.deckText, mayContainStatement: deck.mayContainStatement, disclaimer }));

    if (dryRun) {
      res.json({ dryRun: true, wouldPush: [...products.values()], metafield: "custom.ingredient_deck", richTextValue: value });
      return;
    }

    const result = await shopifyGraphQLWrite<{
      metafieldsSet: {
        metafields: Array<{ id: string }> | null;
        userErrors: Array<{ field: string[] | null; message: string }>;
      };
    }>(
      "pushIngredientDeck",
      `mutation ($metafields: [MetafieldsSetInput!]!) {
        metafieldsSet(metafields: $metafields) {
          metafields { id }
          userErrors { field message }
        }
      }`,
      {
        metafields: [...products.keys()].map(ownerId => ({
          ownerId,
          namespace: "custom",
          key: "ingredient_deck",
          type: "rich_text_field",
          value,
        })),
      },
    );
    if (result.metafieldsSet.userErrors.length > 0) {
      res.status(502).json({ error: `Shopify rejected the update: ${result.metafieldsSet.userErrors.map(e => e.message).join("; ")}` });
      return;
    }

    res.json({
      pushed: [...products.values()],
      metafield: "custom.ingredient_deck",
    });
  } catch (err: unknown) {
    if (err instanceof ShopifyWritesBlockedError) { res.status(503).json({ error: err.message, code: err.code }); return; }
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[recipes] push-ingredient-deck error:", msg);
    res.status(502).json({ error: msg });
  }
});

// BRC-style finished-product specification sheet (PDF), for trade buyers.
// Reuses the ingredient-deck and nutritionals endpoints over loopback (same
// pattern as the production-plan lock-pdf) so the allergen/QUID/nutrition
// content always matches what the app computes, and pulls the buyer-facing
// detail from product_specifications + company_profile.
router.get("/:id/spec-sheet.pdf", requireAdmin, async (req, res) => {
  const parsed = RecipeIdParams.safeParse({ id: req.params.id });
  if (!parsed.success) { res.status(400).json({ error: "Invalid recipe id" }); return; }
  const recipeId = parsed.data.id;

  try {
    const [recipe] = await db.select().from(recipesTable).where(eq(recipesTable.id, recipeId));
    if (!recipe) { res.status(404).json({ error: "Recipe not found" }); return; }

    const [specRow] = await db.select().from(productSpecificationsTable).where(eq(productSpecificationsTable.recipeId, recipeId));
    const [company] = await db.select().from(companyProfileTable).where(eq(companyProfileTable.id, 1));

    // Barcode: the one the recipe's pack listings scan with — the single
    // source (lib/barcode-store.ts), keyed by variant id, so renaming the
    // recipe can't lose it and the spec sheet matches the label and scanner.
    const pack = await packBarcodeFor(recipeId);
    const barcodeRow = pack.barcode ? { barcode: pack.barcode } : undefined;

    // Cook CCPs: any ingredient used by this recipe (directly, via a
    // sub-recipe, or as a marinaded raw meat) that carries a minimum cooking
    // temperature.
    const ccpRows = await db.execute<{ name: string; min_cooking_temp_c: string | null }>(sql`
      WITH RECURSIVE subs AS (
        SELECT sub_recipe_id FROM recipe_sub_recipes WHERE recipe_id = ${recipeId}
        UNION
        SELECT srs.component_sub_recipe_id FROM sub_recipe_sub_recipes srs JOIN subs s ON srs.sub_recipe_id = s.sub_recipe_id
      ),
      used AS (
        SELECT ingredient_id FROM recipe_ingredients WHERE recipe_id = ${recipeId}
        UNION SELECT raw_meat_ingredient_id FROM recipe_meat_marinades WHERE recipe_id = ${recipeId}
        UNION SELECT sri.ingredient_id FROM sub_recipe_ingredients sri JOIN subs s ON sri.sub_recipe_id = s.sub_recipe_id
      )
      SELECT DISTINCT i.name, i.min_cooking_temp_c
      FROM used u JOIN ingredients i ON i.id = u.ingredient_id
      WHERE i.min_cooking_temp_c IS NOT NULL
      ORDER BY i.name
    `);
    const cookCcps = (ccpRows.rows ?? ccpRows as unknown as Array<{ name: string; min_cooking_temp_c: string | null }>).map(r => ({
      ingredientName: r.name,
      minCookingTempC: r.min_cooking_temp_c != null ? Number(r.min_cooking_temp_c) : null,
    }));

    // Loopback the two derived-data endpoints, forwarding the session cookie.
    const port = process.env["PORT"];
    const cookie = req.headers.cookie ?? "";
    const fetchJson = async <T>(path: string): Promise<T | null> => {
      if (!port) return null;
      try {
        const resp = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { cookie } });
        if (!resp.ok) return null;
        return (await resp.json()) as T;
      } catch { return null; }
    };

    const [deckResp, nutriResp] = await Promise.all([
      fetchJson<{ ingredients: Array<{ declaration: string; percentage: number }>; deckText: string; allergens: string[]; mayContainStatement: string | null; missingDeclarations: string[] }>(`/api/recipes/${recipeId}/ingredient-deck`),
      fetchJson<{ per100g: Record<string, number | null>; perPortion: Record<string, number | null> | null; portionWeightG: number | null; declaredPackWeightG: number | null; packSize: number; completeness: { missingNutritionals: string[] } }>(`/api/recipes/${recipeId}/nutritionals`),
    ]);

    const missing: string[] = [];
    if (!specRow) missing.push("product spec not yet entered");
    if (!company?.legalBusinessName) missing.push("company details");
    if (deckResp?.missingDeclarations?.length) missing.push(`${deckResp.missingDeclarations.length} ingredient declaration(s)`);
    if (nutriResp?.completeness?.missingNutritionals?.length) missing.push(`${nutriResp.completeness.missingNutritionals.length} ingredient nutritionals`);
    if (!specRow?.storageInstructions) missing.push("storage instructions");
    if (!specRow?.usageInstructions) missing.push("cooking instructions");
    if (!specRow?.microCriteria || (specRow.microCriteria as unknown[]).length === 0) missing.push("micro results");
    // Net weight can only be stated once the recipe carries fill/base weights;
    // without them the nutritionals endpoint's portion weight is not a real
    // finished-product weight and must not reach a buyer's spec.
    if (recipe.fillWeightGrams == null || recipe.baseWeightGrams == null) missing.push("declared net weight (recipe fill/base weights unset)");
    if (!specRow?.packagingSpec) missing.push("packaging spec");
    if (!specRow?.organolepticStandards) missing.push("organoleptic standards");

    const { renderProductSpecPdf } = await import("../pdf/product-spec-pdf.js");
    const pdf = await renderProductSpecPdf({
      recipe: {
        id: recipe.id,
        name: recipe.name,
        description: recipe.description,
        category: recipe.category,
        dietaryCategory: recipe.dietaryCategory,
        shelfLifeDays: recipe.shelfLifeDays,
      },
      spec: specRow ? {
        legalName: specRow.legalName,
        productDescription: specRow.productDescription,
        intendedUse: specRow.intendedUse,
        storageInstructions: specRow.storageInstructions,
        usageInstructions: specRow.usageInstructions,
        mayContainOverride: specRow.mayContainOverride,
        packagingSpec: specRow.packagingSpec ?? null,
        organolepticStandards: specRow.organolepticStandards ?? null,
        microCriteria: (specRow.microCriteria as ProductSpecMicro[] | null) ?? null,
        dietarySuitability: specRow.dietarySuitability,
        specVersion: specRow.specVersion,
        specStatus: specRow.specStatus,
        preparedBy: specRow.preparedBy,
        approvedBy: specRow.approvedBy,
        approvedAt: specRow.approvedAt ? specRow.approvedAt.toISOString() : null,
      } : null,
      company: company ? {
        legalBusinessName: company.legalBusinessName,
        tradingName: company.tradingName,
        siteAddress: company.siteAddress,
        fboRegistrationNumber: company.fboRegistrationNumber,
        localAuthority: company.localAuthority,
        certificationStatus: company.certificationStatus,
        technicalContactName: company.technicalContactName,
        technicalContactEmail: company.technicalContactEmail,
        technicalContactPhone: company.technicalContactPhone,
        emergencyContact: company.emergencyContact,
      } : null,
      deck: deckResp ? {
        entries: deckResp.ingredients ?? [],
        deckText: deckResp.deckText ?? "",
        allergens: deckResp.allergens ?? [],
        mayContainStatement: deckResp.mayContainStatement ?? null,
      } : null,
      nutrition: nutriResp ? {
        per100g: nutriResp.per100g,
        perPortion: nutriResp.perPortion,
        portionWeightG: nutriResp.portionWeightG,
        declaredPackWeightG: nutriResp.declaredPackWeightG,
        packSize: nutriResp.packSize,
        complete: (nutriResp.completeness?.missingNutritionals?.length ?? 0) === 0,
        missingCount: nutriResp.completeness?.missingNutritionals?.length ?? 0,
      } : null,
      barcode: barcodeRow?.barcode ?? null,
      cookCcps,
      missing,
      generatedAt: new Date().toISOString(),
    });

    const safeName = recipe.name.trim().replace(/[^a-z0-9]+/gi, "-").toLowerCase();
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="tck-spec-${safeName}.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error("spec-sheet render error:", err);
    res.status(500).json({ error: "Failed to render specification sheet" });
  }
});

router.post("/:id/create-kanban", async (req, res) => {
  const id = Number(req.params.id);
  const [recipe] = await db.select({ id: recipesTable.id, name: recipesTable.name }).from(recipesTable).where(eq(recipesTable.id, id));
  if (!recipe) { res.status(404).json({ error: "Recipe not found" }); return; }

  const [existing] = await db.select({ id: kanbanItemsTable.id })
    .from(kanbanItemsTable)
    .where(and(eq(kanbanItemsTable.sourceType, "recipe"), eq(kanbanItemsTable.recipeId, id)));
  if (existing) {
    res.status(409).json({ error: "A kanban already exists for this recipe" });
    return;
  }

  try {
    const qrUrl = await generateQrCode("recipe", id);
    const [kanban] = await db.insert(kanbanItemsTable).values({
      sourceType: "recipe",
      recipeId: id,
      qrCodeUrl: qrUrl,
      status: "active",
    }).returning();
    res.status(201).json({ kanbanId: kanban.id, qrCodeUrl: qrUrl, recipeName: recipe.name });
  } catch (err) {
    console.error(`Failed to create kanban for recipe ${id}:`, err);
    res.status(500).json({ error: "Failed to create kanban" });
  }
});

const AssemblyOrderBody = z.object({
  items: z.array(z.object({
    sourceType: z.enum(["ingredient", "sub_recipe"]),
    sourceId: z.number().int().positive(),
    order: z.number().int().min(0),
  })),
  fillingOrder: z.number().int().min(0).nullable().optional(),
});

// Also accept the legacy flat-array format for backwards compat
const LegacyAssemblyOrderBody = z.array(z.object({
  sourceType: z.enum(["ingredient", "sub_recipe"]),
  sourceId: z.number().int().positive(),
  order: z.number().int().min(0),
}));

// Builders on the floor reorder assembly items live — whoever finishes last
// wins as the recipe's master order. Any authenticated user can save; the
// global auth guard in routes/index.ts already keeps this behind a login.
router.put("/:id/assembly-order", async (req, res) => {
  try {
    const recipeId = Number(req.params.id);
    if (isNaN(recipeId)) {
      res.status(400).json({ error: "Invalid recipe id" });
      return;
    }

    let items: { sourceType: "ingredient" | "sub_recipe"; sourceId: number; order: number }[];
    let fillingOrder: number | null | undefined;

    const newParsed = AssemblyOrderBody.safeParse(req.body);
    if (newParsed.success) {
      items = newParsed.data.items;
      fillingOrder = newParsed.data.fillingOrder;
    } else {
      const legacyParsed = LegacyAssemblyOrderBody.safeParse(req.body);
      if (!legacyParsed.success) {
        res.status(400).json({ error: "Invalid body", details: newParsed.error.format() });
        return;
      }
      items = legacyParsed.data;
    }

    for (const item of items) {
      if (item.sourceType === "ingredient") {
        await db.update(recipeIngredientsTable)
          .set({ assemblyOrder: item.order })
          .where(and(
            eq(recipeIngredientsTable.recipeId, recipeId),
            eq(recipeIngredientsTable.ingredientId, item.sourceId)
          ));
      } else {
        await db.update(recipeSubRecipesTable)
          .set({ assemblyOrder: item.order })
          .where(and(
            eq(recipeSubRecipesTable.recipeId, recipeId),
            eq(recipeSubRecipesTable.subRecipeId, item.sourceId)
          ));
      }
    }

    if (fillingOrder !== undefined) {
      await db.update(recipesTable)
        .set({ fillingAssemblyOrder: fillingOrder })
        .where(eq(recipesTable.id, recipeId));
    }

    res.json({ success: true });
  } catch (err) {
    console.error("assembly-order error:", err);
    res.status(500).json({ error: "Failed to save assembly order" });
  }
});

export default router;
