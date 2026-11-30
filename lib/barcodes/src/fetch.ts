/**
 * "Get from Shopify" on one recipe's barcodes (Graeme, 30 Nov 2026: "if
 * there's a barcode change on a recipe and I open it up and go to the
 * barcode section, it should have a button just to do that particular
 * recipe ... it will just sync and go and fetch it from Shopify").
 *
 * After the recipe's listings are re-read from Shopify, this decides, per
 * barcode group, what one press does. It only ever TAKES Shopify's number
 * through the same "Use Shopify's" path a person can already click (with
 * its move/take confirmations); it never sends anything to Shopify.
 */
import { gtinKey } from "./set";

export interface FetchVariant {
  variantId: string;
  differentInShopify: boolean;
  shopifyBarcode: string | null;
  managedByHand: boolean;
  archived: boolean;
  notInShopify: boolean;
}

export interface FetchGroup {
  kind: string;
  label: string;
  pending: boolean;
  variants: FetchVariant[];
}

export type FetchStep =
  /** Take Shopify's number for the whole group, via this listing. */
  | { kind: string; label: string; action: "take"; variantId: string; code: string }
  /** Already the same as Shopify (or Shopify has nothing different). */
  | { kind: string; label: string; action: "same" }
  /** The group's listings hold different numbers in Shopify: a person picks. */
  | { kind: string; label: string; action: "listings-differ"; codes: string[] }
  /** No Shopify listing linked yet: nothing to fetch. */
  | { kind: string; label: string; action: "no-listing" };

export function shopifyFetchPlan(groups: FetchGroup[]): FetchStep[] {
  return groups.map((g): FetchStep => {
    const base = { kind: g.kind, label: g.label };
    if (g.pending) return { ...base, action: "no-listing" };
    // Never the Club Special (managed by hand), an archived product, or a
    // listing gone from Shopify.
    const candidates = g.variants.filter(v => v.differentInShopify && !v.managedByHand && !v.archived && !v.notInShopify && (v.shopifyBarcode ?? "").trim());
    if (!candidates.length) return { ...base, action: "same" };
    const byKey = new Map<string, FetchVariant>();
    for (const v of candidates) {
      const k = gtinKey(v.shopifyBarcode!.trim());
      if (!byKey.has(k)) byKey.set(k, v);
    }
    if (byKey.size > 1) return { ...base, action: "listings-differ", codes: [...byKey.values()].map(v => v.shopifyBarcode!.trim()) };
    const v = [...byKey.values()][0]!;
    return { ...base, action: "take", variantId: v.variantId, code: v.shopifyBarcode!.trim() };
  });
}
