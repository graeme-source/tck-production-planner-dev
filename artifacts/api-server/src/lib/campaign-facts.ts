/**
 * The facts a campaign's emails are checked against (campaign builder,
 * 11 Dec 2026). Objective I. READ-ONLY everywhere: Shopify is asked what is
 * live, in stock and which discount codes exist; the website is asked
 * whether the campaign's link opens; Klaviyo is asked what was sent lately.
 * Nothing here changes anything.
 */
import type { CampaignBrief, CampaignFacts, CampaignSettings, DiscountFact, ProductFact } from "@workspace/marketing-calendar";
import { addDays, campaignLink } from "@workspace/marketing-calendar";
import { shopifyGraphQL } from "../services/shopify";
import { klaviyoEmailsForRange } from "./klaviyo-campaign-calendar";

interface ProductNode {
  id: string; title: string; status: string; handle: string;
  totalInventory: number | null; tracksInventory: boolean; onlineStoreUrl: string | null;
  featuredMedia: { preview: { image: { url: string } | null } | null } | null;
  variants: { nodes: Array<{ availableForSale: boolean }> };
}

const PRODUCT_FIELDS = `id title status handle totalInventory tracksInventory onlineStoreUrl
  featuredMedia { preview { image { url } } } variants(first: 50) { nodes { availableForSale } }`;

function toFact(n: ProductNode): ProductFact {
  const buyable = n.variants.nodes.some(v => v.availableForSale);
  return {
    id: Number(n.id.split("/").pop()),
    title: n.title,
    // On the website: active AND published to the online store.
    live: n.status === "ACTIVE" && n.onlineStoreUrl != null,
    // 0 = can't be bought. A number = counted stock. null = on sale without
    // a count (stock not tracked, or it sells past zero).
    available: !buyable ? 0 : n.tracksInventory && (n.totalInventory ?? 0) > 0 ? n.totalInventory : null,
    imageUrl: n.featuredMedia?.preview?.image?.url ?? null,
    handle: n.handle,
  };
}

export async function productFacts(ids: readonly number[]): Promise<ProductFact[]> {
  if (ids.length === 0) return [];
  const r = await shopifyGraphQL<{ nodes: Array<ProductNode | null> }>(
    `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { ${PRODUCT_FIELDS} } } }`,
    { ids: ids.map(id => `gid://shopify/Product/${id}`) },
  );
  return r.nodes.filter((n): n is ProductNode => n != null && typeof n.title === "string").map(toFact);
}

/** Every product that isn't archived, for the "which products" picker. */
export async function productChoices(): Promise<ProductFact[]> {
  const out: ProductFact[] = [];
  let after: string | null = null;
  for (let page = 0; page < 10; page++) {
    const r: { products: { nodes: ProductNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } = await shopifyGraphQL(
      `query($after: String) { products(first: 100, after: $after, query: "-status:archived", sortKey: TITLE) { nodes { ${PRODUCT_FIELDS} } pageInfo { hasNextPage endCursor } } }`,
      { after },
    );
    out.push(...r.products.nodes.map(toFact));
    if (!r.products.pageInfo.hasNextPage) break;
    after = r.products.pageInfo.endCursor;
  }
  return out;
}

export async function discountFact(code: string): Promise<DiscountFact> {
  const r = await shopifyGraphQL<{ codeDiscountNodeByCode: { codeDiscount: { status?: string; startsAt?: string | null; endsAt?: string | null } } | null }>(
    `query($code: String!) { codeDiscountNodeByCode(code: $code) { codeDiscount { __typename
      ... on DiscountCodeBasic { status startsAt endsAt } ... on DiscountCodeBxgy { status startsAt endsAt }
      ... on DiscountCodeFreeShipping { status startsAt endsAt } ... on DiscountCodeApp { status startsAt endsAt } } } }`,
    { code },
  );
  const d = r.codeDiscountNodeByCode?.codeDiscount;
  if (!d) return { code, exists: false, active: false, startsAt: null, endsAt: null };
  // SCHEDULED counts as usable: a code set to start on launch day is right
  // for an email that sends on launch day (the check compares the dates).
  return { code, exists: true, active: d.status === "ACTIVE" || d.status === "SCHEDULED", startsAt: d.startsAt ?? null, endsAt: d.endsAt ?? null };
}

/** Does the link open, and where does it end up? One GET, 10 s at most. */
export async function linkFact(url: string): Promise<NonNullable<CampaignFacts["link"]>> {
  try {
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(10_000), headers: { "User-Agent": "Mozilla/5.0 (link check)" } });
    await res.body?.cancel();
    return { ok: res.ok, status: res.status, finalUrl: res.url || null };
  } catch {
    return { ok: false, status: null, finalUrl: null };
  }
}

const VIP_NAME = /subscription|member|calzone club|vip/i;

/** Everything the checks need for one campaign. A lookup that fails is
 *  reported as "couldn't check" (null), never as a pass. */
export async function gatherCampaignFacts(settings: CampaignSettings, brief: CampaignBrief): Promise<CampaignFacts & { problems: string[] }> {
  const problems: string[] = [];
  const code = brief.discountCode.trim();
  const link = campaignLink(settings.siteUrl, brief.landingPath || settings.defaultLandingPath, code);
  const [products, discount, linkResult] = await Promise.all([
    productFacts(brief.productIds).catch(err => { problems.push(`Couldn't read the products from Shopify: ${msg(err)}`); return [] as ProductFact[]; }),
    code ? discountFact(code).catch(err => { problems.push(`Couldn't read the discount code from Shopify: ${msg(err)}`); return null; }) : Promise.resolve(null),
    linkFact(link),
  ]);
  return {
    products, discount, link: linkResult, problems,
    vipAudienceIds: settings.audiences.filter(a => VIP_NAME.test(a.name)).map(a => a.id),
  };
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 200);

export interface RecentSend { name: string; status: string; date: string; subject: string | null; previewText: string | null }

/** What customers were sent in the last 30 days and what is lined up for the
 *  next 30, so a new series fits with it. `skipIds` = this campaign's own drafts. */
export async function recentSends(today: string, skipIds: ReadonlySet<string>): Promise<RecentSend[] | null> {
  try {
    const r = await klaviyoEmailsForRange(addDays(today, -30), addDays(today, 30));
    if (!r.connected) return null;
    return r.emails.filter(e => !skipIds.has(e.id) && !e.name.startsWith("[TRIAL]"))
      .map(e => ({ name: e.name, status: e.status, date: e.date, subject: e.subject, previewText: e.previewText }))
      .sort((a, b) => a.date.localeCompare(b.date));
  } catch {
    return null;
  }
}
