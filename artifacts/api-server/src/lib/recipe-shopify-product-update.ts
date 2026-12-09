/**
 * "Update Shopify product" from a recipe: the preview (reads only) and the
 * run (guarded writes) for a product that ALREADY EXISTS and is linked to
 * the recipe. Objective A (Graeme, 9 Dec 2026). The rules — what is changed,
 * what is never touched — are in recipe-shopify-product-update-rules.ts.
 *
 * Every write goes through the port's guarded writer (refused on staging or
 * with BLOCK_SHOPIFY_WRITES=true). Nothing is published, un-published,
 * deleted or re-linked: the product's status, type, variants and barcodes
 * stay as they are.
 */
import { db, recipesTable, recipeProductImagesTable, recipePackSizeOrOne } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { ingredientDeclarationGaps, productPhotoFilename, type IngredientGap, type ProductPhotoMime } from "@workspace/product-labels";
import { ShopifyWritesBlockedError } from "../services/shopify";
import { ingredientDeckDocument } from "./shopify-rich-text";
import {
  fetchAccessScopes, fetchProducts, fetchVariantProducts, liveFileDeps, productGid, setNutritionImage, stageImage, variantGid,
  type FileDeps, type ProductSnapshot, type ShopifyPort,
} from "./test-box-shopify";
import { STANDARD_COOKING, RunRefused, disclaimerText, productLink, type ContentLoader, type ProductLink } from "./test-box-shopify-run";
import {
  MF, checkNutritionPng, descriptionHtml, missingFileScopes, missingWriteScopes, nutritionFilename, nutritionRows,
  type MetafieldLine, type MetafieldValue, type NutritionRow, type RecipeContent,
} from "./test-box-shopify-rules";
import { leftOutTags } from "./recipe-shopify-product-rules";
import { assessTags, chosenTags, updateChecks, updateMetafieldPlan, updatePhotoLine, updatePrice, updateTags, type PriceUpdate, type TagRow, type TagUpdate } from "./recipe-shopify-product-update-rules";

// Mirrored in production-planner components/recipe-editor/shopify-product-update.tsx.
export interface RecipeUpdatePreview {
  recipe: { id: number; name: string };
  writesBlocked: boolean;
  blockedMessage: string | null;
  missingScopes: string[];
  missingFileScopes: string[];
  /** Every product the recipe is linked to — the one to update is picked from these. */
  products: ProductLink[];
  product: (ProductLink & { imageUrl: string | null; imageCount: number }) | null;
  title: { now: string; next: string; differs: boolean };
  /** `rows`: every tag involved, what happens to it and why — ticked or
   *  unticked in the window before anything is sent. */
  tags: TagUpdate & { leftOut: Array<{ tag: string; reason: string }>; rows: TagRow[] };
  price: { summary: string; changes: boolean };
  listingDescription: string;
  metafields: MetafieldLine[];
  photo: { willAttach: boolean; summary: string };
  nutrition: { complete: boolean; portionWeightG: number | null; rows: NutritionRow[] };
  nutritionImage: { willAttach: boolean; summary: string };
  declarationGaps: IngredientGap[];
  /** Said plainly in the window: what an update never touches. */
  untouched: string[];
  warnings: string[];
  blocking: string[];
}

const UNTOUCHED = [
  "Whether it is Draft or Active — nothing is published or un-published",
  "Its product type, variants, other variants' prices, barcodes and stock",
  "Reviews and SEO fields",
  "Which recipe it is linked to in the planner",
];

interface UpdatePlan {
  preview: RecipeUpdatePreview;
  snapshot: ProductSnapshot | null;
  price: PriceUpdate;
  metafields: { set: MetafieldValue[]; remove: Array<{ namespace: string; key: string }> };
}

export async function buildUpdatePlan(
  recipeId: number,
  opts: { productId?: string | null },
  port: ShopifyPort,
  loadContent: ContentLoader,
  writesBlocked: boolean,
): Promise<UpdatePlan> {
  const [r] = await db.select({
    id: recipesTable.id, name: recipesTable.name, description: recipesTable.description, listing: recipesTable.shopifyListingDescription,
    packSize: recipePackSizeOrOne, tags: recipesTable.tags, rrp: recipesTable.rrp, archivedAt: recipesTable.archivedAt,
  }).from(recipesTable).where(eq(recipesTable.id, recipeId));
  if (!r) throw new RunRefused(404, "Recipe not found");

  const mappings = (await db.execute<{ shopify_variant_id: string }>(sql`
    SELECT shopify_variant_id FROM recipe_shopify_mappings WHERE recipe_id = ${recipeId} ORDER BY created_at
  `)).rows;
  const [photo] = await db.select({ width: recipeProductImagesTable.width, height: recipeProductImagesTable.height })
    .from(recipeProductImagesTable).where(eq(recipeProductImagesTable.recipeId, recipeId));

  const [scopes, variantProducts, disclaimer, loaded] = await Promise.all([
    fetchAccessScopes(port),
    fetchVariantProducts(port, mappings.map(m => String(m.shopify_variant_id))),
    disclaimerText(),
    loadContent(recipeId),
  ]);
  const products: ProductLink[] = [];
  for (const m of mappings) {
    const v = variantProducts.get(String(m.shopify_variant_id));
    if (v && !products.some(p => p.productId === v.productId)) products.push(productLink({ productId: v.productId, title: v.title, status: v.status }));
  }
  // Only ever one of the recipe's OWN linked products.
  const chosen = opts.productId ? products.find(p => p.productId === opts.productId) ?? null : products[0] ?? null;
  const snap = chosen ? (await fetchProducts(port, [chosen.productId])).get(chosen.productId) ?? null : null;

  const deck = loaded.deck;
  const content: RecipeContent = {
    description: r.description,
    packSize: r.packSize,
    deckDocument: deck?.isComplete
      ? JSON.stringify(ingredientDeckDocument({ deckText: deck.deckText, mayContainStatement: deck.mayContainStatement, disclaimer }))
      : null,
    deckSummary: deck ? deck.deckText.replace(/\*\*/g, "") : null,
  };
  const nutritionComplete = loaded.nutrition?.complete ?? false;
  const fileScopesMissing = missingFileScopes(scopes);
  const nutritionImage = !nutritionComplete
    ? { willAttach: false, summary: "Nutrition isn't complete, so no new image can be made" }
    : fileScopesMissing.length
      ? { willAttach: false, summary: `Shopify hasn't given the app permission to upload files (${fileScopesMissing.join(", ")})` }
      : { willAttach: true, summary: "This recipe's nutrition table, drawn by the app from the numbers below" };
  const existing = snap?.metafields ?? [];
  const mf = updateMetafieldPlan(content, existing, STANDARD_COOKING, nutritionImage);
  const tags = updateTags(r.tags, snap?.tags ?? []);
  const price = updatePrice(r.rrp, snap?.variants ?? []);
  const { warnings, blocking } = updateChecks({
    productFound: snap != null,
    productStatus: snap?.status ?? null,
    listingDescription: r.listing,
    recipeDescription: r.description,
    deckComplete: deck?.isComplete ?? false,
    deckMissing: deck?.missing ?? [],
    nutritionComplete,
    nutritionMissing: loaded.nutrition?.missing ?? [],
    productHasNutrition: existing.some(m => m.namespace === MF.nutrition.namespace && m.key === MF.nutrition.key && !!m.value?.trim()),
    hasPhoto: photo != null,
    recipeArchived: r.archivedAt != null,
  });

  return {
    snapshot: snap,
    price,
    metafields: { set: mf.set, remove: mf.remove },
    preview: {
      recipe: { id: r.id, name: r.name },
      writesBlocked,
      blockedMessage: writesBlocked ? new ShopifyWritesBlockedError("preview").message : null,
      missingScopes: missingWriteScopes(scopes),
      missingFileScopes: fileScopesMissing,
      products,
      product: snap ? { ...productLink({ productId: snap.id, title: snap.title, status: snap.status }), imageUrl: snap.imageUrl, imageCount: snap.imageCount } : null,
      title: { now: snap?.title ?? "", next: r.name, differs: snap != null && snap.title.trim() !== r.name.trim() },
      tags: { ...tags, leftOut: leftOutTags(r.tags), rows: assessTags(r.tags, snap?.tags ?? []) },
      price: { summary: price.summary, changes: price.price != null },
      listingDescription: r.listing?.trim() ?? "",
      metafields: mf.lines,
      photo: updatePhotoLine(photo ?? null, snap?.imageCount ?? 0),
      nutrition: {
        complete: nutritionComplete,
        portionWeightG: loaded.nutrition?.portionWeightG ?? null,
        rows: loaded.nutrition ? nutritionRows(loaded.nutrition.per100g, loaded.nutrition.perPortion) : [],
      },
      nutritionImage,
      declarationGaps: ingredientDeclarationGaps({
        nutrition: loaded.nutrition?.missingDetail ?? [],
        missingDeclarations: loaded.deck?.missingDetail ?? (loaded.deck?.missing ?? []).map(name => ({ name })),
        unwrappedDeclarations: loaded.deck?.unwrapped ?? [],
      }),
      untouched: UNTOUCHED,
      warnings,
      blocking,
    },
  };
}

export interface RecipeUpdateResult {
  outcome: "updated" | "blocked";
  message: string;
  product: ProductLink | null;
  steps: string[];
}

type UserErrors = Array<{ field?: string[] | null; message: string }>;
function check(op: string, errs: UserErrors | undefined) {
  if (errs && errs.length) throw new Error(`Shopify refused ${op}: ${errs.map(e => e.message).join("; ")}`);
}

/** A step that must not stop the run (the pictures): its failure is said in
 *  the steps — except the write guard, which always stops everything. */
async function soft(steps: string[], what: string, run: () => Promise<string>): Promise<void> {
  try {
    steps.push(await run());
  } catch (err) {
    if (err instanceof ShopifyWritesBlockedError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[recipe-shopify-product-update] ${what}:`, msg);
    steps.push(`${what} NOT done: ${msg}. Do it in Shopify by hand, or run Update again.`);
  }
}

export async function runRecipeUpdate(
  recipeId: number,
  opts: {
    productId: string; setTitle: boolean; nutritionPngBase64?: string;
    /** The tags as ticked in the window (absent = the plan's own). */
    tags?: string[];
  },
  port: ShopifyPort,
  loadContent: ContentLoader,
  writesBlocked: boolean,
  files: FileDeps = liveFileDeps,
): Promise<RecipeUpdateResult> {
  const plan = await buildUpdatePlan(recipeId, { productId: opts.productId }, port, loadContent, writesBlocked);
  const p = plan.preview;
  const snap = plan.snapshot;
  if (p.blocking.length) throw new RunRefused(422, `${p.blocking.join(" ")} Nothing was changed.`);
  if (!snap) throw new RunRefused(404, "That product isn't linked to this recipe. Nothing was changed.");
  // With writes blocked the guard stops the run at its first write and says so.
  if (!writesBlocked && p.missingScopes.length) {
    throw new RunRefused(409, `Shopify hasn't given the app permission to change products yet (missing: ${p.missingScopes.join(", ")}). Nothing was changed.`);
  }
  const tagsToSend = opts.tags ? chosenTags(p.tags.rows, opts.tags) : p.tags.next;
  if (!tagsToSend) throw new RunRefused(400, "The tags have changed since the window opened — reload it and check them again. Nothing was changed.");
  const has = (list: readonly string[], t: string) => list.some(x => x.trim().toLowerCase() === t.trim().toLowerCase());
  const tagsRemoved = snap.tags.filter(t => !has(tagsToSend, t));
  const tagsAdded = tagsToSend.filter(t => !has(snap.tags, t));
  let nutritionPng: Uint8Array | null = null;
  if (p.nutritionImage.willAttach) {
    if (!opts.nutritionPngBase64) throw new RunRefused(400, "The page didn't send the nutrition image — reload the window and try again. Nothing was changed.");
    const png = checkNutritionPng(opts.nutritionPngBase64);
    if (!png.ok) throw new RunRefused(400, `${png.reason}. Nothing was changed.`);
    nutritionPng = png.bytes;
  }
  const [photoRow] = await db.select().from(recipeProductImagesTable).where(eq(recipeProductImagesTable.recipeId, recipeId));

  const steps: string[] = [];
  const id = productGid(snap.id);
  const title = opts.setTitle ? p.title.next : snap.title;
  try {
    // 1. Title (when ticked), exact tags, listing description. No status,
    //    no product type.
    const u = await port.write<{ productUpdate: { userErrors: UserErrors } }>(
      "productUpdate",
      `mutation($product: ProductUpdateInput!) { productUpdate(product: $product) { userErrors { field message } } }`,
      { product: { id, ...(opts.setTitle ? { title } : {}), tags: tagsToSend, descriptionHtml: descriptionHtml(p.listingDescription) } },
    );
    check("the product update", u.productUpdate.userErrors);
    if (opts.setTitle && p.title.differs) steps.push(`Renamed from "${snap.title}" to "${title}"`);
    steps.push(tagsRemoved.length ? `Removed the tag${tagsRemoved.length === 1 ? "" : "s"}: ${tagsRemoved.join(", ")}` : "No tags removed");
    steps.push(tagsAdded.length ? `Added the tag${tagsAdded.length === 1 ? "" : "s"}: ${tagsAdded.join(", ")}` : "No tags added");
    steps.push(`Tags are now: ${tagsToSend.join(", ") || "none"}`);
    steps.push("Replaced the listing description with the recipe's");

    // 2. The recipe's RRP on the 2 Pack.
    if (plan.price.price && plan.price.variantId) {
      const b = await port.write<{ productVariantsBulkUpdate: { userErrors: UserErrors } }>(
        "productVariantsBulkUpdate",
        `mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
          productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { field message } }
        }`,
        { productId: id, variants: [{ id: variantGid(plan.price.variantId), price: plan.price.price }] },
      );
      check("setting the price", b.productVariantsBulkUpdate.userErrors);
      steps.push(`Set the price to £${plan.price.price} from the recipe's RRP`);
    }

    // 3. Ingredient deck, recipe description, calzones per pack.
    if (plan.metafields.remove.length) {
      const d = await port.write<{ metafieldsDelete: { userErrors: UserErrors } }>(
        "metafieldsDelete",
        `mutation($metafields: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $metafields) { deletedMetafields { key } userErrors { field message } } }`,
        { metafields: plan.metafields.remove.map(m => ({ ownerId: id, namespace: m.namespace, key: m.key })) },
      );
      check("clearing the old details", d.metafieldsDelete.userErrors);
    }
    if (plan.metafields.set.length) {
      const s = await port.write<{ metafieldsSet: { userErrors: UserErrors } }>(
        "metafieldsSet",
        `mutation($metafields: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $metafields) { metafields { id } userErrors { field message } } }`,
        { metafields: plan.metafields.set.map(m => ({ ownerId: id, namespace: m.namespace, key: m.key, type: m.type, value: m.value })) },
      );
      check("writing the details", s.metafieldsSet.userErrors);
      steps.push(`Wrote ${plan.metafields.set.map(m => `${m.namespace}.${m.key}`).join(", ")}`);
    }

    // 4. The nutrition table.
    if (nutritionPng) {
      const bytes = nutritionPng;
      await soft(steps, "Nutrition table", async () => {
        const { ready } = await setNutritionImage(port, files, [snap.id], { bytes, filename: nutritionFilename(title), alt: `${title} nutrition` });
        return `Put this recipe's nutrition table on${ready ? "" : " — Shopify is still processing the image, it shows in a minute"}`;
      });
    } else {
      steps.push(`Nutrition table left as it was: ${p.nutritionImage.summary}`);
    }

    // 5. The recipe's photo, made the main picture. Old pictures stay.
    if (photoRow) {
      await soft(steps, "Product photo", async () => {
        const resourceUrl = await stageImage(port, files, {
          bytes: Uint8Array.from(photoRow.data), filename: productPhotoFilename(title, photoRow.mimeType as ProductPhotoMime), mimeType: photoRow.mimeType,
        });
        const m = await port.write<{ productUpdate: { product: { media: { nodes: Array<{ id: string }> } } | null; userErrors: UserErrors } }>(
          "productUpdateMedia",
          `mutation($product: ProductUpdateInput!, $media: [CreateMediaInput!]) {
            productUpdate(product: $product, media: $media) { product { media(first: 50) { nodes { id } } } userErrors { field message } }
          }`,
          { product: { id }, media: [{ originalSource: resourceUrl, mediaContentType: "IMAGE", alt: title.slice(0, 500) }] },
        );
        check("adding the photo", m.productUpdate.userErrors);
        const before = new Set(snap.mediaIds);
        const added = (m.productUpdate.product?.media.nodes ?? []).map(n => n.id).filter(x => !before.has(x));
        if (snap.imageCount === 0) return "Put the recipe's photo on the product";
        if (added.length !== 1) return "Added the recipe's photo — drag it to the front in Shopify to make it the main picture";
        const o = await port.write<{ productReorderMedia: { mediaUserErrors: UserErrors } }>(
          "productReorderMedia",
          `mutation($id: ID!, $moves: [MoveInput!]!) { productReorderMedia(id: $id, moves: $moves) { job { id } mediaUserErrors { field message } } }`,
          { id, moves: [{ id: added[0], newPosition: "0" }] },
        );
        check("making it the main picture", o.productReorderMedia.mediaUserErrors);
        return "Added the recipe's photo and made it the main picture (Shopify may take a minute to show it). The old pictures are still there behind it";
      });
    }

    return {
      outcome: "updated",
      message: `${title} is updated from the recipe. Its status (${snap.status === "ACTIVE" ? "Active" : snap.status === "DRAFT" ? "Draft" : snap.status.toLowerCase()}) was not changed.`,
      product: productLink({ productId: snap.id, title, status: snap.status }),
      steps,
    };
  } catch (err) {
    if (err instanceof ShopifyWritesBlockedError) return { outcome: "blocked", message: err.message, product: null, steps };
    throw err;
  }
}
