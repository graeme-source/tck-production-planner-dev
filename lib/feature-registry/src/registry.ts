import type { FeatureDef } from "./types";

/**
 * Everything a person can be given access to, one entry each.
 *
 * THIS FILE IS THE LIBRARY. Add an entry here when you build something worth
 * gating and it appears in Settings → Team & Access (each person's "What they can open") on the
 * next deploy, ready to hand out — no migration, no admin data entry. The
 * server upserts these into app_features so grants have something to hang
 * off (lib/feature-sync.ts).
 *
 * Two rules:
 *  1. NEVER change a `key` that is live — grants are stored against it.
 *     Change the name and description freely; they're only labels.
 *  2. Don't list something the code doesn't actually check. A toggle that
 *     grants nothing is worse than no toggle: it looks like access was given
 *     when it wasn't. Every entry below is enforced — see `can()` in
 *     use-feature-access.ts and `userCan()` in lib/feature-access.ts.
 *
 * Page entries take their baseline from the access-level selector
 * (page_permissions), which an admin can change; `minRole` here is only the
 * fallback for a page with no row yet, and mirrors the built-in defaults.
 */
export const FEATURE_REGISTRY: FeatureDef[] = [
  // ── Pages ────────────────────────────────────────────────────────────────
  { key: "page.dashboard", name: "Dashboard", description: "The home screen.", area: "Pages", kind: "page", page: "/", minRole: "viewer" },
  { key: "page.plans", name: "Production Plans", description: "Build and run the day's plan.", area: "Pages", kind: "page", page: "/plans", minRole: "viewer" },
  { key: "page.recipes", name: "Recipes", description: "Recipes and their costings.", area: "Pages", kind: "page", page: "/recipes", minRole: "viewer" },
  { key: "page.sub_recipes", name: "Sub-Recipes", description: "Bases, sauces and marinades.", area: "Pages", kind: "page", page: "/sub-recipes", minRole: "viewer" },
  { key: "page.ingredients", name: "Ingredients", description: "The ingredient list and its costs.", area: "Pages", kind: "page", page: "/ingredients", minRole: "viewer" },
  { key: "page.suppliers", name: "Suppliers", description: "Supplier records, lead times and cutoffs.", area: "Pages", kind: "page", page: "/suppliers", minRole: "viewer" },
  { key: "page.stock", name: "Stock Inventory", description: "Stock counts and levels.", area: "Pages", kind: "page", page: "/stock", minRole: "viewer" },
  { key: "page.sales", name: "Sales Data", description: "Sales history and the numbers behind it.", area: "Pages", kind: "page", page: "/sales", minRole: "manager" },
  { key: "page.dispatches", name: "Dispatches", description: "What's going out and when.", area: "Pages", kind: "page", page: "/dispatches", minRole: "viewer" },
  // Keeps its original key: two people already hold this grant on live.
  { key: "apc_label_printing", name: "Order Packing Live", description: "The packing screen: scanning, booking and printing APC labels.", area: "Pages", kind: "page", page: "/fulfilment", minRole: "manager" },
  { key: "page.locations", name: "Bin Locations", description: "Where everything lives in the unit.", area: "Pages", kind: "page", page: "/locations", minRole: "admin" },
  // page.dispatch_tag used to sit here — it pointed at /dispatch-tag, a page
  // that has never existed in this app, so the toggle granted nothing (and is
  // why "tagging" couldn't be found as a real grant — Graeme, 2026-09-09).
  // Tagging and booking are ABILITIES on Order Packing Live now, below.

  // ── AI Jane ──────────────────────────────────────────────────────────────
  // Starts with managers (Graeme, 19 Nov 2026); hand it to anyone to try it.
  // The Fix queue has an off switch for everyone.
  { key: "ai.jane_talk_through", name: "AI Jane talks it through", description: "When they report an app problem or log an idea that would change the app, AI Jane asks a few questions (where, who, must they do it, can they swipe it away) and writes a summary for Graeme to approve.", area: "AI Jane", kind: "ability", minRole: "manager" },

  // ── Abilities on Order Packing Live ──────────────────────────────────────
  // Both need the Order Packing Live page as well — grant that too for
  // someone below its access level.
  // Everyone on Order Packing Live tags and books now (Graeme, 9 Nov 2026):
  // the team books the orders that go through and gets on with packing. The
  // key keeps its name, so existing grants stand.
  { key: "ability.tag_dispatch", name: "Tag orders for dispatch", description: "Approve the day's orders — the Step 1 tagging panel on Order Packing Live. Everyone can do this.", area: "Order Packing abilities", kind: "ability", minRole: "viewer" },
  // Was "Book APC labels". Booking itself is open to everyone; what stays
  // gated is sorting out what didn't book (key unchanged: grants hang off it).
  { key: "ability.book_apc_labels", name: "Fix APC booking problems", description: "Retry failed APC bookings, reschedule orders, customer emails and refunds, and the APC check. Booking itself is open to everyone on Order Packing Live.", area: "Order Packing abilities", kind: "ability", minRole: "manager" },
  { key: "page.reports", name: "Reports", description: "Reports and the issue log.", area: "Pages", kind: "page", page: "/reports", minRole: "viewer" },
  { key: "page.kanbans", name: "Kanbans", description: "Kanban cards and the shelf-edge reorder loop.", area: "Pages", kind: "page", page: "/kanbans", minRole: "viewer" },
  // The Product Hub page was retired on 12 Oct 2026 (now Product Labels at
  // /labels). Key and page stay "/product-hub" so saved access levels and
  // grants keep working: they now decide who sees the ingredient deck and
  // nutrition tabs on each label and the Data health tab. Labels themselves
  // are open to everyone, as before.
  { key: "page.product_hub", name: "Product Labels: decks, nutrition & data health", description: "The ingredient deck and nutrition tabs on each product label, and the Data health tab (was the Product Hub).", area: "Pages", kind: "page", page: "/product-hub", minRole: "viewer" },
  { key: "page.deliveries_receive", name: "Receive Deliveries (front door)", description: "Booking goods in at the door.", area: "Pages", kind: "page", page: "/deliveries/receive", minRole: "viewer" },
  { key: "page.training", name: "Training", description: "Station SOP matrices for everyone; onboarding sign-off matrices for managers.", area: "Pages", kind: "page", page: "/training", minRole: "viewer" },
  { key: "page.lean_curriculum", name: "Lean Curriculum planner", description: "The weekly lesson plan behind the morning meeting.", area: "Pages", kind: "page", page: "/lean-curriculum", minRole: "manager" },
  { key: "page.surveys", name: "Customer Surveys", description: "Building and sending customer surveys.", area: "Pages", kind: "page", page: "/surveys", minRole: "admin" },

  // ── Traceability (19 Nov 2026) ───────────────────────────────────────────
  // Being tested on a few people first (Graeme: "I want the ability to
  // switch this on for certain people"). founderOnly so being an admin (the
  // shared "Admin" login included) doesn't switch it on: Graeme hands
  // "Photograph opened packs" to the testers, and the Traceability page's
  // "Everyone" switch turns it on for the whole team without a deploy.
  { key: "page.warning_log", name: "Dismissed warnings", description: "Who dismissed, put off or carried on past a warning (the 2:16 order check, kanban Not today, supplier orders, completion failures, stock-check pop-ups), and when.", area: "Pages", kind: "page", page: "/warning-log", minRole: "manager" },
  { key: "page.traceability", name: "Traceability", description: "Look up a pack code to see the supplier batches in it, or a supplier batch to see the pack codes it went into, and choose which ingredients are traced.", area: "Pages", kind: "page", page: "/traceability", minRole: "manager" },
  // Managers first, then whoever it's handed to (Graeme, 19 Nov 2026); the
  // Traceability page's Everyone switch opens it to all.
  { key: "traceability.photos", name: "Photograph opened packs", description: "On Main Prep, Bases & Sauces and Raw Meat, a traced ingredient asks for a photo of its pack's label (or 'same batch') before its tins can be ticked, once a day. Mixing, building, mac cheese and fried chicken have the 'Opened a new pack?' button.", area: "Traceability", kind: "ability", minRole: "manager" },

  // ── Settings areas ───────────────────────────────────────────────────────
  // "My Profile" isn't here on purpose — it's your own account, everyone has it.
  { key: "settings.team", name: "Team & Access", description: "People, roles, invites, page access and these very grants.", area: "Settings", kind: "settings", section: "team", minRole: "admin" },
  { key: "settings.production", name: "Production settings", description: "Targets, DPT, timings, oven and schedule defaults, factory number.", area: "Settings", kind: "settings", section: "production", minRole: "admin" },
  { key: "settings.packing", name: "Packing settings", description: "Packing checks, ice packs, APC service codes, fulfilment options.", area: "Settings", kind: "settings", section: "packing", minRole: "admin" },
  { key: "settings.storage", name: "Storage & Inventory settings", description: "Storage locations, category defaults and ingredient assignments.", area: "Settings", kind: "settings", section: "storage", minRole: "admin" },
  { key: "settings.sops", name: "Standards & SOPs", description: "The SOP and standards library behind the station links.", area: "Settings", kind: "settings", section: "sops", minRole: "admin" },
  { key: "settings.sensors", name: "Temperature Sensors", description: "Govee fridge and freezer sensors: pairing, mapping and alerts.", area: "Settings", kind: "settings", section: "sensors", minRole: "admin" },
  { key: "settings.features", name: "Feature flags & updates", description: "Global on/off switches, banner roles and the System Updates slides.", area: "Settings", kind: "settings", section: "features", minRole: "admin" },

  // ── The Business (founder's area) ────────────────────────────────────────
  // founderOnly: being an admin does NOT give these, and only Graeme's own
  // account can grant them (Graeme, 2026-09-29). minRole is there only
  // because every entry has one — decideAccess never reads it for these.
  // The rest of The Business (P&L, Schedule, Contracts, Fix queue) is not
  // grantable at all.
  { key: "founder.numbers", name: "Business Numbers", description: "The Business → Numbers: sales, orders, conversion, ad spend and ROAS, trend graphs.", area: "The Business", kind: "ability", minRole: "admin", founderOnly: true },
  { key: "founder.sales", name: "Sales & Marketing", description: "The Business → Sales & Marketing: revenue pace, email cadence and the marketing calendar. Connecting Klaviyo stays Graeme's.", area: "The Business", kind: "ability", minRole: "admin", founderOnly: true },
  // Who may approve marketing emails before they go out (Graeme, 2026-09-30).
  // Nobody holds it yet — Graeme's own account approves; he can hand it out
  // here later without code changes. SEEING approval status needs only
  // founder.sales.
  // Back-label printing from the wrapping station (Graeme, 2026-10-12):
  // founder only while he tests it; grant it here when the team takes over.
  { key: "labels.print_back", name: "Test-print labels", description: "Label review page: Test print, including a stamped proof of a label that isn't approved yet. (Back labels at the wrapping station are open to everyone.)", area: "The Business", kind: "ability", minRole: "admin", founderOnly: true },
  // Graeme, 17 Nov 2026: snap a receipt or invoice from Quick actions and it
  // lands in the Finance Inbox — his, and anyone he grants (e.g. the people
  // who do production planning). It never opens Finance itself.
  { key: "finance.add_receipt", name: "Add receipt or invoice", description: "Quick actions → Add receipt or invoice: take a photo or choose one, and it goes straight into the Finance Inbox for the accounts team. Doesn't open Finance itself.", area: "The Business", kind: "ability", minRole: "admin", founderOnly: true },
  { key: "marketing.build_campaigns", name: "Build Klaviyo campaigns", description: "Sales & Marketing: create (and remove) draft email campaigns in Klaviyo from a phase or product drop, and change the campaign builder's rules and default audiences. Drafts only: nothing is scheduled or sent.", area: "The Business", kind: "ability", minRole: "admin", founderOnly: true },
  { key: "marketing.approve_emails", name: "Approve marketing emails", description: "Sales & Marketing: approve (or undo approval of) planned emails and Klaviyo campaigns before they go out, and get the \"need your approval\" reminder.", area: "The Business", kind: "ability", minRole: "admin", founderOnly: true },
];

const BY_KEY = new Map(FEATURE_REGISTRY.map(f => [f.key, f]));
const BY_PAGE = new Map(
  FEATURE_REGISTRY.filter(f => f.kind === "page" && f.page).map(f => [f.page as string, f]),
);
const BY_SECTION = new Map(
  FEATURE_REGISTRY.filter(f => f.kind === "settings" && f.section).map(f => [f.section as string, f]),
);

export function featureByKey(key: string): FeatureDef | undefined {
  return BY_KEY.get(key);
}

/** The feature a page route sits behind, if any. */
export function featureForPage(page: string): FeatureDef | undefined {
  return BY_PAGE.get(page);
}

/** The feature a Settings section sits behind, if any. */
export function featureForSection(section: string): FeatureDef | undefined {
  return BY_SECTION.get(section);
}

/** { "/fulfilment": "apc_label_printing", … } — the old hand-written map, derived. */
export function pageFeatureMap(): Record<string, string> {
  const map: Record<string, string> = {};
  for (const f of FEATURE_REGISTRY) if (f.kind === "page" && f.page) map[f.page] = f.key;
  return map;
}

/** Registry grouped for the grants screen, areas in a stable order. */
export function featuresByArea(): Array<{ area: string; features: FeatureDef[] }> {
  const order: string[] = [];
  const groups = new Map<string, FeatureDef[]>();
  for (const f of FEATURE_REGISTRY) {
    if (!groups.has(f.area)) { groups.set(f.area, []); order.push(f.area); }
    groups.get(f.area)!.push(f);
  }
  return order.map(area => ({ area, features: groups.get(area)! }));
}
