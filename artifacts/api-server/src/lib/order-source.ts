/**
 * Where an order came from, for the Source pill on Numbers → Every order
 * (Graeme, 9 Dec 2026: "Meta, Google, Organic, all abbreviated ... and Chat
 * as the source" — the ChatGPT ad, tagged utm_source=chatgpt&utm_medium=paid).
 * Objective I. Pure, tested.
 *
 * Read off Shopify's customer journey for the order (its first and last
 * visit). The LAST visit decides, as Shopify's own reports do, unless it was
 * a plain direct visit — then the first visit says how they found us
 * (someone who clicked a Meta ad, then typed the address in to buy, came
 * from Meta). Within a visit the UTM tags win over the referrer: our ads and
 * emails are tagged, and Shopify keeps a session's tags even when the
 * referrer changes.
 *
 * "paid" marks an ad (utm_medium paid/cpc, a Google click id) as against
 * the same place unpaid — Google search, a Facebook post, a link ChatGPT gave
 * in an answer (ChatGPT tags those utm_source=chatgpt.com, with no medium).
 */
export type OrderChannel =
  | "chatgpt" | "meta" | "google" | "email" | "direct" | "other"
  | "subscription" | "manual" | "unknown";

export interface JourneyVisit {
  source?: string | null;
  sourceType?: string | null;
  landingPage?: string | null;
  referrerUrl?: string | null;
  utmParameters?: { source?: string | null; medium?: string | null; campaign?: string | null } | null;
}

export interface OrderJourney {
  ready?: boolean | null;
  firstVisit?: JourneyVisit | null;
  lastVisit?: JourneyVisit | null;
}

export interface OrderSource {
  channel: OrderChannel;
  paid: boolean;
  /** Plain words for the pill's hover: "Meta ad · campaign 5252…; first visit: Google search". */
  title: string;
}

interface VisitSource { channel: OrderChannel; paid: boolean; words: string }

const PAID_MEDIA = new Set(["paid", "cpc", "ppc", "ad", "ads", "paid_social", "paidsocial", "paid-social", "display", "cpm"]);

function host(url: string | null | undefined): string {
  if (!url) return "";
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; }
}

function queryParams(url: string | null | undefined): URLSearchParams {
  if (!url) return new URLSearchParams();
  try { return new URL(url).searchParams; } catch { return new URLSearchParams(); }
}

const isMetaHost = (h: string) => /(^|\.)(facebook|instagram|fb|messenger|threads)\.(com|net|me)$/.test(h) || h === "fb.me";
const isGoogleHost = (h: string) => /(^|\.)google\.[a-z.]+$/.test(h);
// A link tapped in a mail app (the Gmail app shows as android-app://com.google.android.gm).
const isMailHost = (h: string) => h === "com.google.android.gm" || /(^|\.)(mail\.google\.com|outlook\.(live|office)\.com|mail\.yahoo\.com)$/.test(h);
const isChatGptHost = (h: string) => h === "chatgpt.com" || h.endsWith(".chatgpt.com") || h === "chat.openai.com" || h === "openai.com";

/** One visit's source. Null when the visit tells us nothing. */
export function visitSource(v: JourneyVisit | null | undefined): VisitSource | null {
  if (!v) return null;
  const params = queryParams(v.landingPage);
  const utmSource = (v.utmParameters?.source ?? params.get("utm_source") ?? "").trim().toLowerCase();
  const utmMedium = (v.utmParameters?.medium ?? params.get("utm_medium") ?? "").trim().toLowerCase();
  const campaign = (v.utmParameters?.campaign ?? params.get("utm_campaign") ?? "").trim();
  const paidMedium = PAID_MEDIA.has(utmMedium);
  const gclid = params.has("gclid") || params.has("gbraid") || params.has("wbraid");
  const ref = host(v.referrerUrl);
  const src = (v.source ?? "").trim().toLowerCase();
  const srcHost = host(/^https?:\/\//.test(src) ? src : null);
  const withCampaign = (w: string) => (campaign ? `${w} · ${campaign}` : w);

  // Tagged links first: our ads, our emails, ChatGPT's own tag.
  if (utmSource) {
    if (/chatgpt|openai/.test(utmSource)) {
      return paidMedium
        ? { channel: "chatgpt", paid: true, words: withCampaign("ChatGPT ad") }
        : { channel: "chatgpt", paid: false, words: "ChatGPT answer (not an ad)" };
    }
    if (/^(facebook|fb|instagram|ig|meta|an|msg|threads)$/.test(utmSource) || /facebook|instagram/.test(utmSource)) {
      return { channel: "meta", paid: paidMedium, words: withCampaign(paidMedium ? "Meta ad" : "Facebook / Instagram") };
    }
    if (/google|youtube/.test(utmSource)) {
      const paid = paidMedium || gclid;
      return { channel: "google", paid, words: withCampaign(paid ? "Google ad" : "Google") };
    }
    if (utmMedium === "email" || utmMedium === "sms" || /klaviyo|email|newsletter/.test(utmSource)) {
      return { channel: "email", paid: false, words: withCampaign(utmMedium === "sms" ? "Text message" : "Email") };
    }
  }
  if (gclid) return { channel: "google", paid: true, words: withCampaign("Google ad") };
  if (src === "email" || utmMedium === "email") return { channel: "email", paid: false, words: withCampaign("Email") };

  // Untagged: go by where they came from.
  const h = ref || srcHost;
  if (isMailHost(h)) return { channel: "email", paid: false, words: "Email (a link in a mail app)" };
  if (isChatGptHost(h) || src === "chatgpt") return { channel: "chatgpt", paid: false, words: "ChatGPT answer (not an ad)" };
  if (isMetaHost(h) || /^(facebook|instagram)$/.test(src)) return { channel: "meta", paid: paidMedium, words: paidMedium ? "Meta ad" : "Facebook / Instagram" };
  if (isGoogleHost(h) || src === "google") return { channel: "google", paid: false, words: v.sourceType === "SEO" || !paidMedium ? "Google search" : "Google" };
  if (h && !h.startsWith("thecalzonekitchen.")) return { channel: "other", paid: paidMedium, words: v.source && v.source.toLowerCase() !== "direct" ? v.source : h };
  if (utmSource) return { channel: "other", paid: paidMedium, words: withCampaign(utmSource) };
  return { channel: "direct", paid: false, words: "Typed in or a bookmark" };
}

/**
 * The order's source. sourceName is the order's Shopify source_name
 * ("web", "subscription_contract_checkout_one", "shopify_draft_order"…), used
 * when there was no visit at all: a subscription renewal or an order made by
 * hand has no journey.
 */
export function orderSource(journey: OrderJourney | null | undefined, sourceName: string | null | undefined): OrderSource {
  const last = visitSource(journey?.lastVisit);
  const first = visitSource(journey?.firstVisit);
  const sn = (sourceName ?? "").toLowerCase();
  if (!last && !first) {
    if (sn.startsWith("subscription")) return { channel: "subscription", paid: false, title: "Subscription renewal — no visit" };
    if (sn.includes("draft") || sn === "pos" || sn === "shopify_draft_order") return { channel: "manual", paid: false, title: "Made by hand in Shopify (draft order)" };
    if (journey && journey.ready === false) return { channel: "unknown", paid: false, title: "Shopify hasn't worked out the source yet" };
    return { channel: "unknown", paid: false, title: "No visit recorded — they may have declined cookies" };
  }
  const chosen = last && !(last.channel === "direct" && first && first.channel !== "direct") ? last : (first ?? last)!;
  const other = chosen === last ? first : last;
  const title = other && other.words !== chosen.words
    ? `${chosen.words}; ${chosen === last ? "first" : "last"} visit: ${other.words}`
    : chosen.words;
  return { channel: chosen.channel, paid: chosen.paid, title };
}

// A journey Shopify hadn't finished is asked for again after ten minutes,
// for up to three days after the order.
const RETRY_NOT_READY_MS = 10 * 60_000;
const GIVE_UP_NOT_READY_MS = 3 * 86_400_000;

/** Whether a stored journey should be asked for again. createdAt = when the order was placed. */
export function needsRefetch(stored: { ready: boolean; fetched_at: string } | undefined, createdAt: string | null, now: number): boolean {
  if (!stored) return true;
  if (stored.ready) return false;
  const placed = createdAt ? Date.parse(createdAt) : NaN;
  if (Number.isFinite(placed) && now - placed > GIVE_UP_NOT_READY_MS) return false;
  return now - Date.parse(stored.fetched_at) > RETRY_NOT_READY_MS;
}
