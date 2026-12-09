/**
 * "Update Shopify product" from a recipe — the RULES (pure, tested).
 * Objective A (Graeme, 9 Dec 2026: an old Christmas Dinner product from last
 * year, re-used for this year's recipe — "I don't want to create a new one,
 * I want to update it based on all of our rules and the correct tags … as if
 * we were setting up a new product").
 *
 * The product is one that ALREADY EXISTS and is linked to the recipe. It is
 * brought up to the recipe the way Create would set a new one up, with these
 * differences, because it may be live and have a history:
 *   - Its status, product type, variants, barcodes, reviews and SEO fields
 *     are never touched.
 *   - Tags become the new-product tags, but the tags that say WHERE the
 *     product sits in the shop (NEVER_SENT_TAGS — the main menu, wholesale,
 *     the current special) are kept if it already has them: an update must
 *     never take a live product off the menu. Other old tags are removed.
 *   - The price is set on the 2 Pack only; other variants keep theirs.
 *   - It REFUSES while the ingredient deck is incomplete: Create may leave a
 *     deck off a brand-new draft, but an existing product would keep showing
 *     its OLD deck, which could miss one of the new recipe's allergens.
 *   - The nutrition table is replaced when the recipe's is complete; if not,
 *     the one on the product is left and the window says to check it.
 *   - The recipe's photo is added and made the main picture; old pictures
 *     are left for a person to remove in Shopify.
 */
import { MF, metafieldPlan, type MetafieldLine, type MetafieldValue, type RecipeContent } from "./test-box-shopify-rules";
import { NEVER_SENT_TAGS, PACK_VARIANT_TITLE, planVariants, recipeProductTags } from "./recipe-shopify-product-rules";

const norm = (s: string) => s.trim().toLowerCase();
const has = (list: readonly string[], t: string) => list.some(x => norm(x) === norm(t));

/** The planner's own marker — never kept on a Shopify product. */
const PLANNER_ONLY_TAG = "Draft";
/** Tags that place the product in the shop: kept when already there. */
const PLACEMENT_TAGS = NEVER_SENT_TAGS.map(n => n.tag).filter(t => norm(t) !== norm(PLANNER_ONLY_TAG));
/** A product already in the wholesale collection isn't given "no-wholesale". */
const WHOLESALE_TAG = "wholesale-g";
const NO_WHOLESALE_TAG = "no-wholesale";

export interface TagUpdate { next: string[]; added: string[]; removed: string[]; kept: string[] }

/** The tags after the update, and what changes. `kept` = the placement tags
 *  the product already had (in the shop's own spelling). */
export function updateTags(recipeTags: readonly string[] | null | undefined, currentTags: readonly string[]): TagUpdate {
  const kept = currentTags.filter(t => has(PLACEMENT_TAGS, t));
  const inWholesale = has(currentTags, WHOLESALE_TAG);
  const next: string[] = [];
  for (const t of [...recipeProductTags(recipeTags), ...kept]) {
    if (inWholesale && norm(t) === NO_WHOLESALE_TAG) continue;
    if (!has(next, t)) next.push(t);
  }
  return {
    next,
    added: next.filter(t => !has(currentTags, t)),
    removed: currentTags.filter(t => !has(next, t)),
    kept,
  };
}

/** Old-product tags that change what a customer PAYS — called out in the
 *  window when they come off (Graeme, 9 Dec 2026: last year's Christmas
 *  Dinner still carried the clearance tag, which applies the wonky clearance
 *  discount automatically). Shopify tag names, not product names. */
const DISCOUNT_TAGS: ReadonlyArray<{ tag: string; reason: string }> = [
  { tag: "Clearance", reason: "applies the wonky clearance discount automatically — removed so it sells at full price" },
  { tag: "Wonkyzone", reason: "marks it as a wonky clearance product — removed so it sells as a normal product" },
  { tag: "F2F", reason: "marks it as a clearance (F2F) product — removed so it sells as a normal product" },
];

export interface TagRow {
  tag: string;
  /** add = not on the product yet; keep = on it and staying; remove = coming off. */
  action: "add" | "keep" | "remove";
  reason: string;
  /** Changes the price or where it is sold — shown highlighted. */
  important: boolean;
}

/** Every tag involved, with what happens to it and why — the window lists
 *  these so each one can be checked (and changed) before anything is sent. */
export function assessTags(recipeTags: readonly string[] | null | undefined, currentTags: readonly string[]): TagRow[] {
  const u = updateTags(recipeTags, currentTags);
  const fromRecipe = (t: string) => has(recipeTags ?? [], t);
  const rows: TagRow[] = [];
  for (const t of u.next) {
    const placement = NEVER_SENT_TAGS.find(n => norm(n.tag) === norm(t));
    if (placement) { rows.push({ tag: t, action: "keep", reason: `Already on the product — ${placement.reason}. Kept, so the update doesn't move it.`, important: true }); continue; }
    const on = has(currentTags, t);
    rows.push({
      tag: t, action: on ? "keep" : "add", important: false,
      reason: fromRecipe(t) ? "One of the recipe's tags" : norm(t) === NO_WHOLESALE_TAG ? "Standard on a new product — keeps it out of wholesale" : "Standard on a new product",
    });
  }
  for (const t of u.removed) {
    const discount = DISCOUNT_TAGS.find(d => norm(d.tag) === norm(t));
    rows.push(discount
      ? { tag: t, action: "remove", reason: `Old tag — ${discount.reason}.`, important: true }
      : { tag: t, action: "remove", reason: norm(t) === norm(PLANNER_ONLY_TAG) ? "The planner's own tag — not for Shopify" : "Old tag — not one of this recipe's tags or the standard ones", important: false });
  }
  return rows;
}

/** The tags to send when the window's ticks were changed: only tags the plan
 *  adds or the product already has may be chosen — nothing can be invented.
 *  Returns null when one isn't allowed. */
export function chosenTags(rows: readonly TagRow[], requested: readonly string[]): string[] | null {
  const out: string[] = [];
  for (const raw of requested) {
    const row = rows.find(r => norm(r.tag) === norm(raw));
    if (!row) return null;
    if (!has(out, row.tag)) out.push(row.tag);
  }
  return out;
}

export interface PriceUpdate { variantId: string | null; price: string | null; summary: string }

/** The recipe's RRP on the 2 Pack; every other variant keeps its price. */
export function updatePrice(rrp: unknown, variants: ReadonlyArray<{ id: string; title: string; price: string }>): PriceUpdate {
  const n = Number(rrp);
  if (!(n > 0)) return { variantId: null, price: null, summary: "No RRP on the recipe — the price is left as it is. Set the RRP on the recipe first." };
  // A one-variant product is its pack, whatever it is called.
  const keep = variants.length === 1 ? variants[0] : planVariants(variants).keep;
  if (!keep) return { variantId: null, price: null, summary: `No '${PACK_VARIANT_TITLE}' variant on this product — prices left as they are (RRP £${n.toFixed(2)}); set them in Shopify.` };
  const price = n.toFixed(2);
  const others = variants.length > 1 ? " Other variants keep their prices." : "";
  if (Number(keep.price) === Number(price)) return { variantId: null, price: null, summary: `£${price} on the ${keep.title} already (the recipe's RRP).${others}` };
  return { variantId: keep.id, price, summary: `£${price} on the ${keep.title}, from the recipe's RRP (was £${Number(keep.price).toFixed(2)}).${others}` };
}

const fieldOf = (m: { namespace: string; key: string }) => `${m.namespace}.${m.key}`;
/** The only fields an update may REMOVE: ones it is about to write again, or
 *  the recipe says are empty. Never reviews, SEO or anything else. */
const REMOVABLE = new Set([fieldOf(MF.description), fieldOf(MF.legacyDescription)]);

/** What to write and remove on an EXISTING product. Built on Create's plan,
 *  then held back so nothing the recipe doesn't own is removed. */
export function updateMetafieldPlan(content: RecipeContent, existing: MetafieldValue[], standardCooking: string, nutritionImage: { willAttach: boolean; summary: string }): {
  set: MetafieldValue[]; remove: Array<{ namespace: string; key: string }>; lines: MetafieldLine[];
} {
  const plan = metafieldPlan(content, existing, standardCooking, nutritionImage);
  const hasNutrition = existing.some(e => fieldOf(e) === fieldOf(MF.nutrition) && !!e.value?.trim());
  const lines = plan.lines.map((l): MetafieldLine => {
    if (l.field === fieldOf(MF.cooking) && l.action === "keep") return { ...l, summary: "Left as it is on the product" };
    if (l.field === fieldOf(MF.nutrition)) {
      if (nutritionImage.willAttach) return { ...l, action: "set", summary: hasNutrition ? "Replaced with this recipe's nutrition table, drawn by the app from the numbers below" : nutritionImage.summary };
      return { ...l, action: hasNutrition ? "keep" : "none", summary: hasNutrition ? "NOT replaced — the one on the product stays. Check it is still right for this recipe." : "None on the product, and none can be made yet" };
    }
    if (l.field === fieldOf(MF.ingredientDeck) && l.action !== "set") return { ...l, action: "none", summary: "Not ready in the app" };
    return l;
  });
  return { set: plan.set, remove: plan.remove.filter(m => REMOVABLE.has(fieldOf(m))), lines };
}

export interface UpdateCheckInput {
  productFound: boolean;
  productStatus: string | null;
  listingDescription: string | null;
  recipeDescription: string | null;
  deckComplete: boolean;
  deckMissing: string[];
  nutritionComplete: boolean;
  nutritionMissing: string[];
  productHasNutrition: boolean;
  hasPhoto: boolean;
  recipeArchived: boolean;
}

const listOf = (xs: string[]) => {
  const u = [...new Set(xs)];
  return u.length ? ` (${u.slice(0, 6).join(", ")}${u.length > 6 ? "…" : ""})` : "";
};

/** What stops the update (blocking) and what to know first (warnings). */
export function updateChecks(i: UpdateCheckInput): { warnings: string[]; blocking: string[] } {
  const warnings: string[] = [];
  const blocking: string[] = [];
  if (!i.productFound) {
    blocking.push("That product isn't in Shopify any more, or isn't linked to this recipe — link it in the Shopify Inventory Link section below first.");
    return { warnings, blocking };
  }
  if (!i.listingDescription?.trim()) {
    blocking.push("There's no Shopify listing description yet — write it (or Draft with AI) on the Details tab and check it first.");
  }
  if (!i.deckComplete) {
    blocking.push(`The ingredient deck isn't complete${listOf(i.deckMissing)}. The product would keep showing its old deck, which may not match this recipe's allergens — finish the declarations on the Label tab first.`);
  }
  if (i.productStatus === "ACTIVE") warnings.push("This product is LIVE — the changes show on the website as soon as you press Update.");
  if (!i.nutritionComplete) {
    warnings.push(`Nutrition is incomplete${listOf(i.nutritionMissing)} — ${i.productHasNutrition ? "the nutrition table already on the product is left as it is; check it is still right" : "no nutrition table can be put on yet"}.`);
  }
  if (!i.recipeDescription?.trim()) warnings.push("The recipe description is empty — the line under the picture will be removed. Add it on the Details tab.");
  if (!i.hasPhoto) warnings.push("No product photo on the recipe — the product's pictures are left as they are. Upload one on the Details tab (at least 1000 × 750).");
  if (i.recipeArchived) warnings.push("This recipe is archived.");
  return { warnings, blocking };
}

/** The window's line for the pictures. */
export function updatePhotoLine(photo: { width: number; height: number } | null, imageCount: number): { willAttach: boolean; summary: string } {
  if (!photo) return { willAttach: false, summary: "No photo on the recipe — the product's pictures are left as they are" };
  return {
    willAttach: true,
    summary: imageCount > 0
      ? `The recipe's photo (${photo.width} × ${photo.height}) is added and made the main picture. The ${imageCount} old picture${imageCount === 1 ? " stays" : "s stay"} behind it — remove ${imageCount === 1 ? "it" : "them"} in Shopify if you don't want ${imageCount === 1 ? "it" : "them"}.`
      : `The recipe's photo (${photo.width} × ${photo.height}) is put on the product`,
  };
}
