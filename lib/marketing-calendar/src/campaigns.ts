/**
 * Campaign builder rules (Graeme, 11 Dec 2026). Objective I.
 *
 * From a phase or a product drop on the marketing calendar, the Planner
 * plans a series of emails, writes them, checks them, and — only when
 * someone presses the button — creates them in Klaviyo as DRAFTS.
 *
 * This file is the pure part, shared by the server and the screen: the
 * email types, the editable defaults (who gets each email, when each step
 * of a series goes), how a link and a campaign name are built, and the
 * checks every email is marked against. The rules come from Tommy's
 * "TCK email rulebook" (11 Dec 2026), which is itself stored in the
 * settings and editable there. Nothing here is fixed in code that the
 * settings screen can't change.
 */
import { addDays, daysBetween } from "./calendar";

// ── Types ──────────────────────────────────────────────────────────────────

export const CAMPAIGN_TYPES = ["offer", "product_launch", "restock", "test_box"] as const;
export type CampaignType = (typeof CAMPAIGN_TYPES)[number];

export interface CampaignAudience { id: string; name: string }

/** When a step of a series sends, relative to the phase's dates. */
export interface StepTiming {
  anchor: "start" | "middle" | "end";
  /** Days added to the anchor day (negative = before). */
  offsetDays: number;
  /** "HH:MM", UK time. */
  time: string;
}

export interface CampaignStepDefault {
  key: string;
  /** Shown on screen and added to the campaign name, e.g. "Ends Today". */
  label: string;
  timing: StepTiming;
  /** Audience ids from the settings' audience list. */
  included: string[];
  excluded: string[];
  /** What this step is for — given to the writer. */
  purpose: string;
}

export interface CampaignTypeDefault {
  label: string;
  /** The Klaviyo tag this type carries ("" = the offer's own tag, typed per campaign). */
  tag: string;
  steps: CampaignStepDefault[];
}

export interface CampaignSettings {
  /** Tommy's rulebook, given to the writer in full. */
  rulebook: string;
  siteUrl: string;
  /** Where links go when a campaign doesn't say, e.g. "/". */
  defaultLandingPath: string;
  senderName: string;
  /** Blank = Klaviyo's account default. */
  senderEmail: string;
  generalTemplateId: string;
  /** Start every campaign name with this while trialling ("" = off). */
  namePrefix: string;
  audiences: CampaignAudience[];
  types: Record<CampaignType, CampaignTypeDefault>;
}

/** What someone fills in on the phase or product drop before generating. */
export interface CampaignBrief {
  type: CampaignType;
  /** Short name used in campaign names, e.g. "Xmas Dinner Calzone 2026". */
  campaignName: string;
  /** The selling point / what's new, in the person's own words. */
  sellingPoint: string;
  /** Offer as customers get it, e.g. "Free pack on orders over £39.95". */
  offerText: string;
  discountCode: string;
  /** Path on the website the links land on, e.g. "/" or "/collections/test-box". */
  landingPath: string;
  /** Shopify product ids featured. */
  productIds: number[];
  startDate: string;
  endDate: string;
  /** Overrides the Shopify photo when set. */
  heroImageUrl: string;
  /** A REAL review, typed in. Blank = no review block text. */
  reviewQuote: string;
  reviewName: string;
  /** The offer's own Klaviyo tag when the type has none. */
  tag: string;
  /** Facts the writer may use (sell-outs, restock counts). Never invented. */
  facts: string;
  /** Step keys switched off for this campaign. */
  skippedSteps: string[];
}

export interface PlannedEmail {
  stepKey: string;
  stepLabel: string;
  purpose: string;
  /** ISO instant. */
  sendAt: string;
  name: string;
  linkUrl: string;
  included: string[];
  excluded: string[];
  tag: string;
}

export interface CampaignEmailText {
  subject: string;
  previewText: string;
  headline: string;
  caption: string;
  /** Paragraphs, blank-line separated. No greeting, no sign-off (the template has both). */
  body: string;
  heroAlt: string;
}

// ── Defaults (from Tommy's skills; every value editable in settings) ───────

const SEG = {
  engaged180: "Ta2xKe", engaged90: "XYUpZs", engaged60: "WPvz7A",
  wholesaleList: "R8LVQP", wholesaleG: "Xfp8Ep", subActive: "SFjB2c", members: "TuT5Rx",
  ordered7: "TmxF4i", unresponsive: "SvPVz7",
} as const;

const STANDARD_EXCLUDED = [SEG.wholesaleList, SEG.wholesaleG, SEG.subActive, SEG.members, SEG.ordered7, SEG.unresponsive];
const VIP = [SEG.subActive, SEG.members];
const WHOLESALE = [SEG.wholesaleList, SEG.wholesaleG];

export const DEFAULT_CAMPAIGN_AUDIENCES: CampaignAudience[] = [
  { id: SEG.engaged180, name: "[GM] Engaged 180" },
  { id: SEG.engaged90, name: "[GM] Engaged 90" },
  { id: SEG.engaged60, name: "[GM] Engaged 60" },
  { id: SEG.subActive, name: "Subscription Active" },
  { id: SEG.members, name: "Create TCK Members" },
  { id: SEG.wholesaleList, name: "TCK Wholesale" },
  { id: SEG.wholesaleG, name: "Wholesale-G" },
  { id: SEG.ordered7, name: "Ordered last 7 days" },
  { id: SEG.unresponsive, name: "Unresponsive 365 days 15 emails no opens" },
];

const step = (key: string, label: string, anchor: StepTiming["anchor"], offsetDays: number, included: string[], excluded: string[], purpose: string): CampaignStepDefault =>
  ({ key, label, timing: { anchor, offsetDays, time: "10:30" }, included, excluded, purpose });

export function defaultCampaignSettings(rulebook: string): CampaignSettings {
  return {
    rulebook,
    siteUrl: "https://thecalzonekitchen.co.uk",
    defaultLandingPath: "/",
    senderName: "The Calzone Kitchen",
    senderEmail: "",
    generalTemplateId: "YhbHsr",
    namePrefix: "[TRIAL] ",
    audiences: DEFAULT_CAMPAIGN_AUDIENCES,
    types: {
      offer: {
        label: "Offer", tag: "",
        steps: [
          step("launch", "Launch", "start", 0, [SEG.engaged180], STANDARD_EXCLUDED, "Launch: what the offer is, what it takes to get it, when it ends."),
          step("mid", "Reminder", "middle", 0, [SEG.engaged90], STANDARD_EXCLUDED, "Mid-offer reminder: one new piece of information, a little more urgency."),
          step("day_before", "Ending Tomorrow", "end", -1, [SEG.engaged60], STANDARD_EXCLUDED, "Day before the end: the deadline is tomorrow."),
          step("last_day", "Ends Today", "end", 0, [SEG.engaged60], STANDARD_EXCLUDED, "Last day: ends today. Last chance wording is true on this day only."),
        ],
      },
      product_launch: {
        label: "New flavour drop", tag: "Product Launch",
        steps: [
          step("vip", "(VIP)", "start", 0, VIP, WHOLESALE, "VIP first access for Calzone Club members: they are hearing about it first."),
          step("public", "(PUBLIC)", "start", 2, [SEG.engaged180], STANDARD_EXCLUDED, "Public release: they have access because they are on the email list. No VIP or first-access wording."),
        ],
      },
      restock: {
        label: "Restock", tag: "restock",
        steps: [
          step("restock", "RESTOCK", "start", 0, [SEG.engaged180], STANDARD_EXCLUDED, "It sold out and it is back. Open on the real reaction, using only the facts given."),
        ],
      },
      test_box: {
        label: "VIP test box", tag: "VIP Test Box",
        steps: [
          step("live", "Live", "start", 0, VIP, WHOLESALE, "Test box is live for Calzone Club members: what's in the box, the access window, the member discount."),
          step("closing", "Closing Today", "end", 0, VIP, WHOLESALE, "Last day of the window: closing today. Write a new preview text."),
        ],
      },
    },
  };
}

/** Stored settings over the defaults, so a setting added later still has a value. */
export function mergeCampaignSettings(defaults: CampaignSettings, stored: Partial<CampaignSettings> | null | undefined): CampaignSettings {
  if (!stored) return defaults;
  const types = { ...defaults.types };
  for (const t of CAMPAIGN_TYPES) if (stored.types?.[t]) types[t] = { ...defaults.types[t], ...stored.types[t] };
  return { ...defaults, ...stored, types };
}

export function emptyBrief(startDate: string, endDate: string, campaignName: string, offerText: string): CampaignBrief {
  return {
    type: "offer", campaignName, sellingPoint: "", offerText, discountCode: "", landingPath: "",
    productIds: [], startDate, endDate, heroImageUrl: "", reviewQuote: "", reviewName: "", tag: "", facts: "", skippedSteps: [],
  };
}

// ── Building blocks ────────────────────────────────────────────────────────

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A UK wall-clock day and time as an ISO instant (handles GMT/BST). */
export function londonToIso(day: string, time: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(new Date(guess));
  const get = (t: string) => Number(parts.find(p => p.type === t)?.value);
  const shown = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return new Date(guess - (shown - guess)).toISOString();
}

/** The UK day ("YYYY-MM-DD") an instant falls on. */
export function londonDayOf(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date(iso));
}

export function stepDay(timing: StepTiming, startDate: string, endDate: string): string {
  const base = timing.anchor === "start" ? startDate
    : timing.anchor === "end" ? endDate
    : addDays(startDate, Math.floor(daysBetween(startDate, endDate) / 2));
  return addDays(base, timing.offsetDays);
}

/**
 * The link every button in the email uses. With a discount code it is the
 * website's own "apply this code" link, which then lands on the chosen
 * page; without one it is the page itself.
 */
export function campaignLink(siteUrl: string, landingPath: string, discountCode: string): string {
  const site = siteUrl.replace(/\/+$/, "");
  const raw = landingPath.trim();
  const path = raw === "" || raw === "/" ? "/" : raw.startsWith("/") ? raw : `/${raw}`;
  const code = discountCode.trim();
  if (!code) return path === "/" ? site : `${site}${path}`;
  const base = `${site}/discount/${encodeURIComponent(code)}`;
  return path === "/" ? base : `${base}?redirect=${encodeURIComponent(path).replace(/%2F/g, "/")}`;
}

export function campaignEmailName(prefix: string, campaignName: string, stepLabel: string): string {
  return `${prefix}${campaignName.trim()} ${stepLabel}`.replace(/\s+/g, " ").trim();
}

/**
 * The series for a brief: one planned email per step that is switched on
 * and whose day falls inside the phase. Two steps that would land on the
 * same day (a one-day phase) keep the later step only — a "launch" and an
 * "ends today" on one morning is one email, not two.
 */
export function planCampaignEmails(settings: CampaignSettings, brief: CampaignBrief): PlannedEmail[] {
  if (!DATE.test(brief.startDate) || !DATE.test(brief.endDate) || brief.endDate < brief.startDate) return [];
  const type = settings.types[brief.type];
  const link = campaignLink(settings.siteUrl, brief.landingPath || settings.defaultLandingPath, brief.discountCode);
  const byDay = new Map<string, PlannedEmail>();
  for (const s of type.steps) {
    if (brief.skippedSteps.includes(s.key)) continue;
    const day = stepDay(s.timing, brief.startDate, brief.endDate);
    if (day < brief.startDate || day > brief.endDate) continue;
    byDay.set(day, {
      stepKey: s.key, stepLabel: s.label, purpose: s.purpose,
      sendAt: londonToIso(day, TIME.test(s.timing.time) ? s.timing.time : "10:30"),
      name: campaignEmailName(settings.namePrefix, brief.campaignName, s.label),
      linkUrl: link, included: s.included, excluded: s.excluded,
      tag: type.tag || brief.tag.trim(),
    });
  }
  return [...byDay.values()].sort((a, b) => a.sendAt.localeCompare(b.sendAt));
}

// ── Checks ─────────────────────────────────────────────────────────────────

export interface ProductFact { id: number; title: string; live: boolean; available: number | null; imageUrl: string | null; handle: string | null }
export interface DiscountFact { code: string; exists: boolean; active: boolean; startsAt: string | null; endsAt: string | null }

export interface CampaignFacts {
  products: ProductFact[];
  discount: DiscountFact | null;
  /** null = not tested; otherwise did the link answer and where it ended up. */
  link: { ok: boolean; status: number | null; finalUrl: string | null } | null;
  /** Which audience ids are VIP-only (Calzone Club) audiences. */
  vipAudienceIds: string[];
}

export interface CheckableEmail extends CampaignEmailText {
  sendAt: string;
  linkUrl: string;
  heroImageUrl: string;
  included: string[];
  excluded: string[];
  tag: string;
}

export interface CampaignCheck {
  key: string;
  label: string;
  /** "manual" = a person has to look (spelling, tone). */
  state: "ok" | "fail" | "manual";
  detail: string;
}

const EMOJI = /\p{Extended_Pictographic}/u;
const LAST_DAY_WORDS = /\b(ends? (today|tonight)|last (chance|day)|final (day|hours)|closing today)\b/i;
const VIP_WORDS = /\b(first access|hearing about it first|calzone club member|before the public|vip)\b/i;
const PLACEHOLDER = /\[[A-Za-z0-9 ]{3,}\]|REPLACE-ME/;

/** Everything in an email a customer reads. */
function allText(e: CampaignEmailText): string {
  return [e.subject, e.previewText, e.headline, e.caption, e.body].join("\n");
}

/**
 * Tommy's six-point checklist, plus his extra checks, as far as a program
 * can mark them. `series` is every email in the set (this one included),
 * for the checks that compare emails with each other.
 */
export function checkCampaignEmail(input: {
  email: CheckableEmail; brief: CampaignBrief; facts: CampaignFacts; series: CheckableEmail[]; now: string;
}): CampaignCheck[] {
  const { email, brief, facts, series, now } = input;
  const out: CampaignCheck[] = [];
  const add = (key: string, label: string, ok: boolean, detail: string) => out.push({ key, label, state: ok ? "ok" : "fail", detail });
  const text = allText(email);
  const sendDay = londonDayOf(email.sendAt);
  const code = brief.discountCode.trim();

  // 1. Promoting the relevant active offer.
  if (code) {
    const d = facts.discount;
    const covers = d != null && d.exists && d.active
      && (d.startsAt == null || d.startsAt <= email.sendAt)
      && (d.endsAt == null || londonDayOf(d.endsAt) >= brief.endDate);
    add("offer", "Promotes the live offer", covers,
      d == null ? `Couldn't check the code ${code} on Shopify.`
      : !d.exists ? `The code ${code} doesn't exist on Shopify.`
      : !d.active ? `The code ${code} isn't active on Shopify.`
      : covers ? `Code ${code} is active on Shopify for the whole offer.`
      : `Code ${code} doesn't cover the whole offer (it runs ${d.startsAt ? londonDayOf(d.startsAt) : "now"} to ${d.endsAt ? londonDayOf(d.endsAt) : "no end"}).`);
  } else {
    out.push({ key: "offer", label: "Promotes the live offer", state: "manual", detail: "No discount code on this campaign, so nothing to test. Read that the offer in the email is the one running." });
  }

  // 2. Links go to the right page.
  const wantsCode = code !== "";
  const linkHasCode = email.linkUrl.includes(`/discount/${encodeURIComponent(code)}`);
  const linkProblem = PLACEHOLDER.test(email.linkUrl) ? "The link still has a placeholder in it."
    : !/^https:\/\//.test(email.linkUrl) ? "The link isn't a full https address."
    : wantsCode && !linkHasCode ? `The link doesn't apply the code ${code}.`
    : facts.link == null ? null
    : !facts.link.ok ? `The link didn't open (${facts.link.status ?? "no answer"}).`
    : null;
  add("links", "Links go to the right page", linkProblem == null,
    linkProblem ?? (facts.link ? `Opens ${facts.link.finalUrl ?? email.linkUrl}${wantsCode ? ` with ${code} applied` : ""}.` : `${email.linkUrl} (not tested yet).`));

  // 3. Honest and correct.
  const honest: string[] = [];
  if (LAST_DAY_WORDS.test(text) && sendDay !== brief.endDate) honest.push(`says "${text.match(LAST_DAY_WORDS)?.[0]}" but sends on ${sendDay}, not the last day (${brief.endDate})`);
  if (PLACEHOLDER.test(text)) honest.push("still has a placeholder in the text");
  for (const p of facts.products) {
    if (!p.live) honest.push(`${p.title} isn't live on Shopify`);
    else if (p.available != null && p.available <= 0) honest.push(`${p.title} has no stock on Shopify`);
  }
  add("honest", "Text is honest and correct", honest.length === 0,
    honest.length ? honest.join("; ") + "." : facts.products.length
      ? `${facts.products.map(p => `${p.title}: ${p.available == null ? "on sale" : `${p.available} available`}`).join("; ")}. Still read it for claims only you can vouch for.`
      : "No deadline wording on the wrong day and no placeholders. Still read it for claims only you can vouch for.");

  // 4. Timing.
  const timing = email.sendAt <= now ? "The send time has already passed."
    : sendDay < brief.startDate ? `Sends on ${sendDay}, before the phase starts (${brief.startDate}).`
    : sendDay > brief.endDate ? `Sends on ${sendDay}, after the phase ends (${brief.endDate}).`
    : null;
  add("timing", "Timing is right", timing == null, timing ?? `Sends ${sendDay}, inside ${brief.startDate} to ${brief.endDate}. It stays a draft until you schedule it.`);

  // 5. Spelling and grammar — a person's job.
  out.push({ key: "spelling", label: "Spelling and grammar", state: "manual", detail: "Read the subject, preview, headline and body. Product names should match Shopify exactly." });

  // 6. Segmentation.
  const vipOnly = email.included.length > 0 && email.included.every(id => facts.vipAudienceIds.includes(id));
  const seg = email.included.length === 0 ? "Nobody is included."
    : email.included.some(id => email.excluded.includes(id)) ? "An audience is both included and excluded."
    : VIP_WORDS.test(text) && !vipOnly ? `Has VIP wording ("${text.match(VIP_WORDS)?.[0]}") but goes to a non-VIP audience.`
    : null;
  add("segments", "Segmentation is correct", seg == null, seg ?? `${email.included.length} audience${email.included.length === 1 ? "" : "s"} in, ${email.excluded.length} out.`);

  // Extras.
  const subj = email.subject.trim();
  add("subject", "Subject line", EMOJI.test(subj) && [...subj].length <= 45 && subj !== "",
    subj === "" ? "No subject line." : !EMOJI.test(subj) ? "No emoji in the subject." : [...subj].length > 45 ? `${[...subj].length} characters: aim for 45 or fewer.` : `${[...subj].length} characters, with an emoji.`);
  const words = email.headline.trim().split(/\s+/).filter(Boolean);
  const caps = email.headline === email.headline.toUpperCase();
  add("headline", "Headline", words.length >= 2 && words.length <= 6 && caps,
    words.length < 2 || words.length > 6 ? `${words.length} words: two to six.` : !caps ? "Not in capitals." : `${words.length} words, in capitals.`);
  const prev = email.previewText.trim();
  const reused = prev !== "" && series.filter(s => s.previewText.trim() === prev).length > 1;
  add("preview", "Preview text", prev !== "" && !reused && prev !== subj,
    prev === "" ? "No preview text." : reused ? "Same preview text as another email in this series." : prev === subj ? "Same as the subject line." : "Present and different from the rest of the series.");
  add("image", "Hero image and its description", email.heroImageUrl.trim() !== "" && email.heroAlt.trim() !== "" && !PLACEHOLDER.test(email.heroAlt),
    email.heroImageUrl.trim() === "" ? "No hero image." : email.heroAlt.trim() === "" ? "The image has no description (alt text)." : "Image set, with a description.");
  add("tag", "Klaviyo tag", email.tag.trim() !== "", email.tag.trim() ? `Add the tag "${email.tag}" by hand in Klaviyo (the Planner can't tag yet).` : "No tag chosen for this campaign.");
  return out;
}

/** Ready to go to Klaviyo: nothing failed (things for a person to read don't block). */
export function checksPass(checks: readonly CampaignCheck[]): boolean {
  return checks.every(c => c.state !== "fail");
}
