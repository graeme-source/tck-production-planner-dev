import { db, recipesTable, recipePackSizeOrOne } from "@workspace/db";
import { ingredientCostsSource, type CostDay } from "./ingredient-cost-history";
import { sql } from "drizzle-orm";
import { eq, inArray } from "drizzle-orm";
import { isClubSpecialTitle } from "@workspace/barcodes";
import { computeCosts } from "../routes/recipes";
import type { ShopifyOrder } from "../services/shopify";
import { getVariantCosts } from "../services/shopify";
import { loadEightPackVariantToRecipe, loadProductTitleToRecipe } from "./eight-pack-recipe-map";
import { EIGHT_PACK_SIZE, isEightPackLine } from "./eight-pack-bags";
import {
  boxSizeFor, isDigitalLine, isDigitalOnlyOrder, manualUnitCosting, pickVariantCosting, supplyUnitCosting,
  type CostSource, type VariantCosting, eightPackBagCosting, recipePackCosting,
} from "./finance/profit-tracker";

// ── Types ───────────────────────────────────────────────────────────────────

export interface RecipeMapping {
  recipeId: number;
  shopifyVariantId: string;
  wonkyVariantId: string | null;
}

export interface RecipeCostInfo {
  recipeId: number;
  name: string;
  servings: number;
  packSize: number;
  packagingCost: number;
  labourCost: number;
  rrp: number;
  rawMaterialCostPerBatch: number;
  totalPackCost: number; // computed
}

export interface CogsResult {
  totalCogs: number;
  ingredientCost: number;
  packagingCost: number;
  labourCost: number;
  shopifyCostItems: number;
  shopifyCostTotal: number;
  unmappedItemCount: number;
  unmappedRevenue: number;
  perRecipe: Array<{
    recipeId: number;
    recipeName: string;
    unitsSold: number;
    unitCost: number;
    totalCost: number;
    revenue: number;
    marginPercent: number | null;
  }>;
}

export interface BoxCounts {
  smallBoxCount: number;
  largeBoxCount: number;
  noShipCount: number;
}

// ── Mapping cache ───────────────────────────────────────────────────────────

let mappingCache: { data: RecipeMapping[]; expiry: number } | null = null;
/** After a link changes, so the next figures use it straight away. */
export function forgetRecipeMappings(): void { mappingCache = null; }
const MAPPING_TTL_MS = 5 * 60 * 1000;

async function loadMappings(): Promise<RecipeMapping[]> {
  if (mappingCache && Date.now() < mappingCache.expiry) return mappingCache.data;

  const rows = await db.execute<{
    recipe_id: number;
    shopify_variant_id: string;
    wonky_variant_id: string | null;
  }>(sql`SELECT recipe_id, shopify_variant_id, wonky_variant_id FROM recipe_shopify_mappings`);

  const data: RecipeMapping[] = rows.rows.map((r: { recipe_id: number; shopify_variant_id: string; wonky_variant_id: string | null }) => ({
    recipeId: r.recipe_id,
    shopifyVariantId: r.shopify_variant_id,
    wonkyVariantId: r.wonky_variant_id,
  }));
  // A recipe's F2F product costs exactly what the recipe costs (Graeme,
  // 25 Nov 2026 — Shopify's cost for some included labour). Migration 0397.
  const f2f = await db.execute<{ id: number; f2f_variant_id: string }>(sql`
    SELECT id, f2f_variant_id FROM recipes WHERE f2f_variant_id IS NOT NULL
  `).catch(() => ({ rows: [] as Array<{ id: number; f2f_variant_id: string }> }));
  for (const r of f2f.rows) data.push({ recipeId: Number(r.id), shopifyVariantId: String(r.f2f_variant_id), wonkyVariantId: null });

  mappingCache = { data, expiry: Date.now() + MAPPING_TTL_MS };
  return data;
}

// ── Recipe cost loading ─────────────────────────────────────────────────────

export async function loadRecipeCosts(recipeIds: number[], asOfDay?: CostDay | null): Promise<Map<number, RecipeCostInfo>> {
  if (recipeIds.length === 0) return new Map();

  const recipes = await db
    .select({
      id: recipesTable.id,
      name: recipesTable.name,
      servings: recipesTable.servings,
      packSize: recipePackSizeOrOne,
      packagingCost: recipesTable.packagingCost,
      labourCost: recipesTable.labourCost,
      rrp: recipesTable.rrp,
    })
    .from(recipesTable)
    .where(inArray(recipesTable.id, recipeIds));

  const rawCosts = await computeCosts(recipeIds, asOfDay);

  const map = new Map<number, RecipeCostInfo>();
  for (const r of recipes) {
    const servings = Number(r.servings);
    const packSize = Number(r.packSize);
    const packagingCost = Number(r.packagingCost);
    const labourCost = Number(r.labourCost);
    const rawMaterialCostPerBatch = rawCosts[r.id] ?? 0;
    const costPerPortion = servings > 0 ? rawMaterialCostPerBatch / servings : 0;
    const packIngredientCost = costPerPortion * packSize;
    const totalPackCost = packIngredientCost + packagingCost + labourCost;

    map.set(r.id, {
      recipeId: r.id,
      name: r.name,
      servings,
      packSize,
      packagingCost,
      labourCost,
      rrp: Number(r.rrp),
      rawMaterialCostPerBatch,
      totalPackCost,
    });
  }
  return map;
}

// ── COGS calculation ────────────────────────────────────────────────────────

const EXCLUDED_FINANCIAL = new Set(["refunded", "voided"]);

function isCountableOrder(o: ShopifyOrder): boolean {
  if (o.cancelled_at) return false;
  if (EXCLUDED_FINANCIAL.has(o.financial_status)) return false;
  return true;
}

export async function calculateCogs(orders: ShopifyOrder[]): Promise<CogsResult> {
  const mappings = await loadMappings();

  // Build variant_id -> recipeId lookup
  const variantToRecipe = new Map<string, number>();
  for (const m of mappings) {
    variantToRecipe.set(m.shopifyVariantId, m.recipeId);
    if (m.wonkyVariantId) {
      variantToRecipe.set(m.wonkyVariantId, m.recipeId);
    }
  }

  // Collect all recipe IDs we need costs for
  const neededRecipeIds = new Set<number>();
  const countableOrders = orders.filter(isCountableOrder);

  for (const order of countableOrders) {
    for (const item of order.line_items) {
      const vid = item.variant_id != null ? String(item.variant_id) : null;
      if (vid && variantToRecipe.has(vid)) {
        neededRecipeIds.add(variantToRecipe.get(vid)!);
      }
    }
  }

  const recipeCosts = await loadRecipeCosts([...neededRecipeIds]);

  // First pass: accumulate recipe-mapped items + collect unmapped variant IDs
  const perRecipeAccum = new Map<number, { unitsSold: number; totalCost: number; revenue: number }>();
  let totalIngredientCost = 0;
  let totalPackagingCost = 0;
  let totalLabourCost = 0;
  let unmappedItemCount = 0;
  let unmappedRevenue = 0;

  // Track unmapped items for Shopify cost fallback
  const unmappedVariantItems: Array<{ variantId: string; quantity: number; revenue: number; title: string; variantTitle: string | null }> = [];

  for (const order of countableOrders) {
    for (const item of order.line_items) {
      // Digital products cost nothing to make — not "unmapped" (25 Nov 2026).
      if (isDigitalLine({ requiresShipping: item.requires_shipping, giftCard: item.gift_card })) continue;
      const vid = item.variant_id != null ? String(item.variant_id) : null;
      const recipeId = vid ? variantToRecipe.get(vid) : undefined;
      const itemRevenue = parseFloat(item.price) * item.quantity;

      if (!recipeId || !recipeCosts.has(recipeId)) {
        if (vid) {
          unmappedVariantItems.push({ variantId: vid, quantity: item.quantity, revenue: itemRevenue, title: item.title, variantTitle: item.variant_title ?? null });
        } else {
          unmappedItemCount += item.quantity;
          unmappedRevenue += itemRevenue;
        }
        continue;
      }

      const cost = recipeCosts.get(recipeId)!;
      const costPerPortion = cost.servings > 0 ? cost.rawMaterialCostPerBatch / cost.servings : 0;
      const packIngredientCost = costPerPortion * cost.packSize;
      const itemIngredientCost = packIngredientCost * item.quantity;
      const itemPackagingCost = cost.packagingCost * item.quantity;
      const itemLabourCost = cost.labourCost * item.quantity;

      totalIngredientCost += itemIngredientCost;
      totalPackagingCost += itemPackagingCost;
      totalLabourCost += itemLabourCost;

      const accum = perRecipeAccum.get(recipeId) ?? { unitsSold: 0, totalCost: 0, revenue: 0 };
      accum.unitsSold += item.quantity;
      accum.totalCost += cost.totalPackCost * item.quantity;
      accum.revenue += itemRevenue;
      perRecipeAccum.set(recipeId, accum);
    }
  }

  // Shopify cost fallback for unmapped items
  let shopifyCostItems = 0;
  let shopifyCostTotal = 0;

  if (unmappedVariantItems.length > 0) {
    const titles = new Map<string, string>();
    const vTitles = new Map<string, string | null>();
    for (const i of unmappedVariantItems) if (!titles.has(i.variantId)) { titles.set(i.variantId, i.title); vTitles.set(i.variantId, i.variantTitle); }
    try {
      // Supply link, then a cost set in the app, then Shopify's (pickVariantCosting).
      const resolved = await loadNonRecipeCosting([...titles].map(([variantId, title]) => ({ variantId, title, variantTitle: vTitles.get(variantId) ?? null })));
      const variantCosts = new Map<string, number>();
      for (const [vid, r] of resolved) variantCosts.set(vid, r.costing.food + r.costing.packaging);
      for (const item of unmappedVariantItems) {
        const cost = variantCosts.get(item.variantId);
        if (cost != null && cost > 0) {
          shopifyCostItems += item.quantity;
          shopifyCostTotal += cost * item.quantity;
        } else {
          // No cost in Shopify either — truly unmapped
          unmappedItemCount += item.quantity;
          unmappedRevenue += item.revenue;
        }
      }
    } catch (err) {
      console.warn("[pnl-calculator] Shopify cost fallback failed:", err);
      // Fall back to unmapped
      for (const item of unmappedVariantItems) {
        unmappedItemCount += item.quantity;
        unmappedRevenue += item.revenue;
      }
    }
  }

  const totalCogs = totalIngredientCost + totalPackagingCost + totalLabourCost + shopifyCostTotal;

  const perRecipe = [...perRecipeAccum.entries()].map(([recipeId, accum]) => {
    const cost = recipeCosts.get(recipeId)!;
    const marginPercent = accum.revenue > 0
      ? ((accum.revenue - accum.totalCost) / accum.revenue) * 100
      : null;
    return {
      recipeId,
      recipeName: cost.name,
      unitsSold: accum.unitsSold,
      unitCost: cost.totalPackCost,
      totalCost: accum.totalCost,
      revenue: accum.revenue,
      marginPercent,
    };
  }).sort((a, b) => b.revenue - a.revenue);

  return {
    totalCogs,
    ingredientCost: totalIngredientCost,
    packagingCost: totalPackagingCost,
    labourCost: totalLabourCost,
    shopifyCostItems,
    shopifyCostTotal,
    unmappedItemCount,
    unmappedRevenue,
    perRecipe,
  };
}

// ── Box sizing (reuses fulfilment.ts logic) ─────────────────────────────────

export function classifyBoxes(
  orders: ShopifyOrder[],
  weightThresholdGrams: number,
): BoxCounts {
  let smallBoxCount = 0;
  let largeBoxCount = 0;
  let noShipCount = 0;

  const countable = orders.filter(isCountableOrder);

  for (const order of countable) {
    // One rule, shared with the profit tracker (lib/finance/profit-tracker.ts).
    // Digital-only orders (memberships, gift cards) ship nothing (25 Nov 2026).
    const digitalOnly = isDigitalOnlyOrder((order.line_items ?? []).map(li => ({
      quantity: li.current_quantity ?? li.quantity, requiresShipping: li.requires_shipping, giftCard: li.gift_card,
    })));
    const size = digitalOnly ? "none" : boxSizeFor(order.tags, order.total_weight ?? 0, weightThresholdGrams);
    if (size === "none") noShipCount++;
    else if (size === "large") largeBoxCount++;
    else smallBoxCount++;
  }

  return { smallBoxCount, largeBoxCount, noShipCount };
}

// ── Per-variant costing for the profit tracker ─────────────────────────────

/** Supplies (ingredients) mapped to a Shopify variant, costed per unit sold. */
async function loadSupplyCostsByVariant(variantIds: readonly string[], asOfDay?: CostDay | null): Promise<Map<string, VariantCosting>> {
  const out = new Map<string, VariantCosting>();
  if (variantIds.length === 0) return out;
  const r = await db.execute<{ vid: string; name: string; cost_per_pack: string | null; units: string | null; category: string | null }>(sql`
    SELECT shopify_variant_id AS vid, name, cost_per_pack::text, shopify_units_per_pack::text AS units, category
      FROM ${ingredientCostsSource(asOfDay)} i
     WHERE shopify_variant_id IN (${sql.join(variantIds.map(v => sql`${v}`), sql`, `)})
  `);
  for (const row of r.rows ?? []) {
    const c = supplyUnitCosting({ name: row.name, costPerPack: row.cost_per_pack != null ? Number(row.cost_per_pack) : null, unitsPerPack: row.units != null ? Number(row.units) : null, category: row.category });
    if (c) out.set(String(row.vid), c);
  }
  return out;
}

/**
 * What one unit of each variant costs, split the way QuickBooks splits it:
 * food (recipe ingredients, or the cost of a bought-in item) and packaging.
 * The same order as calculateCogs: recipe (main, F2F or wonky) → linked
 * supply → cost set in the app → Shopify's cost per item. Variants with
 * none are left out (uncosted).
 *
 * `asOfDay` (a past London day): ingredient and supply prices as they stood
 * then (lib/ingredient-cost-history.ts — Graeme, 2 Dec 2026). Recipes
 * themselves, packaging costs, costs typed in the app and Shopify's own
 * cost per item are still today's.
 */
export async function loadVariantCosting(
  items: ReadonlyArray<{ variantId: string; title: string; variantTitle?: string | null }>,
  asOfDay?: CostDay | null,
): Promise<Map<string, VariantCosting>> {
  const mappings = await loadMappings();
  const variantToRecipe = new Map<string, number>();
  for (const m of mappings) {
    variantToRecipe.set(m.shopifyVariantId, m.recipeId);
    if (m.wonkyVariantId) variantToRecipe.set(m.wonkyVariantId, m.recipeId);
  }
  const wanted = new Map(items.map(i => [i.variantId, i.title]));
  const variantTitles = new Map(items.map(i => [i.variantId, i.variantTitle ?? null]));
  const recipeIds = [...new Set([...wanted.keys()].map(v => variantToRecipe.get(v)).filter((x): x is number => x != null))];
  const recipeCosts = await loadRecipeCosts(recipeIds, asOfDay);

  const out = new Map<string, VariantCosting>();
  const unmapped: string[] = [];
  for (const vid of wanted.keys()) {
    const rid = variantToRecipe.get(vid);
    const c = rid != null ? recipeCosts.get(rid) : undefined;
    if (!c) { unmapped.push(vid); continue; }
    out.set(vid, recipePackCosting(c));
  }
  // No recipe: a supply linked to the Shopify product (pack cost ÷ units per
  // pack, 25 Nov 2026: the order insert), then a cost set by hand in the app,
  // then Shopify's own "cost per item" — pickVariantCosting's order.
  const rest = await loadNonRecipeCosting(unmapped.map(v => ({ variantId: v, title: wanted.get(v) ?? "", variantTitle: variantTitles.get(v) ?? null })), asOfDay);
  for (const [vid, r] of rest) out.set(vid, r.costing);
  return out;
}

/** Costs typed in from the order pop-up (shopify_variant_costs, migration 0398). */
async function loadManualCostsByVariant(variantIds: readonly string[]): Promise<Map<string, VariantCosting>> {
  const out = new Map<string, VariantCosting>();
  if (variantIds.length === 0) return out;
  try {
    const r = await db.execute<{ variant_id: string; title: string | null; cost: string | null; category: string | null }>(sql`
      SELECT variant_id, title, cost::text, category FROM shopify_variant_costs
       WHERE variant_id IN (${sql.join(variantIds.map(v => sql`${v}`), sql`, `)})
    `);
    for (const row of r.rows ?? []) {
      const c = manualUnitCosting({ title: row.title ?? "", cost: row.cost != null ? Number(row.cost) : null, category: row.category });
      if (c) out.set(String(row.variant_id), c);
    }
  } catch (err) {
    // Before migration 0398 has run the table isn't there: carry on without.
    console.warn("[pnl-calculator] shopify_variant_costs read failed:", err instanceof Error ? err.message : err);
  }
  return out;
}

/**
 * Variants with no recipe: costed from a linked supply, else a cost set in
 * the app, else Shopify's cost per item (pickVariantCosting). Shopify is only
 * asked about the ones the app can't cost. Variants with none are left out.
 */
/** The app setting naming the supply that IS the 8-pack bag (the big bag),
 *  so its cost isn't written into code (Graeme, 27 Nov 2026). */
export const EIGHT_PACK_BAG_SETTING_KEY = "eight_pack_bag_ingredient_id";

/** What one big 8-pack bag costs, from the supply the setting points at:
 *  cost per pack ÷ the bags in a pack. 0 when the setting isn't set. */
export async function eightPackBagUnitCost(asOfDay?: CostDay | null): Promise<number> {
  const r = await db.execute<{ cost_per_pack: string | null; pack_weight: string | null }>(sql`
    SELECT i.cost_per_pack, i.pack_weight FROM app_settings s
      JOIN ${ingredientCostsSource(asOfDay)} i ON i.id = NULLIF(s.value, '')::int
     WHERE s.key = ${EIGHT_PACK_BAG_SETTING_KEY}
  `);
  const row = r.rows[0];
  if (!row) return 0;
  const cost = Number(row.cost_per_pack) || 0;
  const per = Number(row.pack_weight) || 1;
  return per > 0 ? cost / per : cost;
}

/** 8-pack bags costed from their recipe: which recipe by the mapped
 *  eight_pack_variant_id, else the product title (the same shared rule the
 *  wholesale queue and the despatch count use). Only lines that ARE bags —
 *  a mapped 8-pack variant, or a variant title saying "8 pack bag". */
async function loadEightPackBagCosting(
  items: ReadonlyArray<{ variantId: string; title: string; variantTitle?: string | null }>,
  asOfDay?: CostDay | null,
): Promise<Map<string, VariantCosting>> {
  const out = new Map<string, VariantCosting>();
  if (items.length === 0) return out;
  const [byVariant, byTitle] = await Promise.all([loadEightPackVariantToRecipe(), loadProductTitleToRecipe()]);
  const recipeFor = new Map<string, number>();
  for (const i of items) {
    const isBag = byVariant.has(i.variantId) || isEightPackLine({ variant_title: i.variantTitle ?? null });
    if (!isBag) continue;
    const rid = byVariant.get(i.variantId) ?? byTitle.get(i.title.trim().toLowerCase())?.recipeId;
    if (rid != null) recipeFor.set(i.variantId, rid);
  }
  if (recipeFor.size === 0) return out;
  const [costs, bagCost] = await Promise.all([loadRecipeCosts([...new Set(recipeFor.values())], asOfDay), eightPackBagUnitCost(asOfDay)]);
  for (const [vid, rid] of recipeFor) {
    const c = costs.get(rid);
    if (!c) continue;
    out.set(vid, eightPackBagCosting({
      recipeName: c.name,
      costPerPortion: c.servings > 0 ? c.rawMaterialCostPerBatch / c.servings : 0,
      portionsPerBag: EIGHT_PACK_SIZE,
      bagCost,
      portionsPerPack: c.packSize,
    }));
  }
  return out;
}

/** Club Special lines costed as the current special's recipe — its 2-pack,
 *  or its 8-pack bag for a bag variant. Empty when nothing is the special. */
async function loadClubSpecialCosting(
  items: ReadonlyArray<{ variantId: string; title: string; variantTitle?: string | null }>,
  asOfDay?: CostDay | null,
): Promise<Map<string, VariantCosting>> {
  const out = new Map<string, VariantCosting>();
  const lines = items.filter(i => isClubSpecialTitle(i.title));
  if (lines.length === 0) return out;
  const [cur] = await db.select({ id: recipesTable.id }).from(recipesTable).where(eq(recipesTable.isCurrentSpecial, true)).limit(1);
  if (!cur) return out;
  const c = (await loadRecipeCosts([cur.id], asOfDay)).get(cur.id);
  if (!c) return out;
  const needsBag = lines.some(l => isEightPackLine({ variant_title: l.variantTitle ?? null }));
  const bagCost = needsBag ? await eightPackBagUnitCost(asOfDay) : 0;
  for (const l of lines) {
    const isBag = isEightPackLine({ variant_title: l.variantTitle ?? null });
    const base = isBag
      ? eightPackBagCosting({ recipeName: c.name, costPerPortion: c.servings > 0 ? c.rawMaterialCostPerBatch / c.servings : 0, portionsPerBag: EIGHT_PACK_SIZE, bagCost, portionsPerPack: c.packSize })
      : recipePackCosting(c);
    out.set(l.variantId, { ...base, name: `Calzone Club Special (${base.name})` });
  }
  return out;
}

export async function loadNonRecipeCosting(
  items: ReadonlyArray<{ variantId: string; title: string; variantTitle?: string | null }>,
  asOfDay?: CostDay | null,
): Promise<Map<string, { costing: VariantCosting; source: CostSource }>> {
  const out = new Map<string, { costing: VariantCosting; source: CostSource }>();
  if (items.length === 0) return out;
  // The Calzone Club Special: whatever recipe it delivers now (Graeme,
  // 1 Dec 2026: "make sure the Calzone Club Special costing is always
  // whatever it's currently set to"), never a cost typed into Shopify.
  const special = await loadClubSpecialCosting(items, asOfDay);
  for (const [vid, costing] of special) out.set(vid, { costing, source: "recipe" });
  items = items.filter(i => !special.has(i.variantId));
  if (items.length === 0) return out;
  // 8-pack bags first: they ARE recipe items, costed like the 2-packs.
  const bags = await loadEightPackBagCosting(items, asOfDay);
  for (const [vid, costing] of bags) out.set(vid, { costing, source: "recipe" });
  items = items.filter(i => !bags.has(i.variantId));
  if (items.length === 0) return out;
  const ids = [...new Set(items.map(i => i.variantId))];
  const titles = new Map(items.map(i => [i.variantId, i.title]));
  const [supplies, manual] = await Promise.all([loadSupplyCostsByVariant(ids, asOfDay), loadManualCostsByVariant(ids)]);
  const needShopify = ids.filter(v => !supplies.has(v) && !manual.has(v));
  let shopify = new Map<string, number>();
  if (needShopify.length > 0) {
    try {
      shopify = await getVariantCosts(needShopify);
    } catch (err) {
      console.warn("[pnl-calculator] Shopify cost lookup failed:", err instanceof Error ? err.message : err);
    }
  }
  for (const vid of ids) {
    const picked = pickVariantCosting({
      title: titles.get(vid) || "Unknown item",
      supply: supplies.get(vid), manual: manual.get(vid), shopifyCost: shopify.get(vid),
    });
    if (picked) out.set(vid, picked);
  }
  return out;
}
