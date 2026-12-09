/**
 * The words behind every "What's this?" button (Graeme, 9 Dec 2026): a
 * small button on a feature that opens a short, plain explanation — what it
 * is, why you're seeing it, and what to do. One entry per feature, all in
 * the same three parts, so they read the same everywhere. A new feature
 * adds an entry here and a <WhatsThis explainer="…" /> beside it.
 * Objective C.
 */
export interface FeatureExplainer {
  /** The pop-up's heading. */
  title: string;
  /** One or two sentences: what the feature is. */
  what: string;
  /** Why it is on the screen right now. */
  why: string;
  /** What the person should do about it. */
  todo: string;
}

export const FEATURE_EXPLAINERS = {
  "connected-inventory": {
    title: "Connected inventory",
    what: "Some things we sell on the website as well as stock — sauces and bakes. The website knows how many of each are on the shelf. When we order from one of these suppliers, the Planner tops up every connected item from that supplier to the most we hold, in whole cases.",
    why: "A kanban was pulled, or something else is being ordered from this supplier today. So that we place one order instead of several, the items listed here were added to fill them back up to their maximum. Without this we'd pull a different kanban tomorrow and pay for a second delivery two days later.",
    todo: "Nothing to worry about — order them with the rest. The amount is worked out from the website's stock, so if a number looks wrong, count the shelf and change the packs on the line before you place the order.",
  },
  "menu-change-advice": {
    title: "A menu change is coming",
    what: "A recipe is about to come onto the menu or leave it. That can make today's kanban levels wrong — too low for an ingredient we're about to use much more of, or too high for one we're about to stop using.",
    why: "The change is on the marketing calendar and close enough to matter. This is an early warning: the ingredients listed are the ones nothing else on the menu uses, the ones we'll use noticeably more of, and the ones to run down.",
    todo: "Read each line. If the suggested kanban level looks right, lock it in — you can change the number first, and undo it afterwards. Nothing changes until you lock it in. These are suggestions from an estimate, not orders. If you're not sure, check with Graeme.",
  },
} satisfies Record<string, FeatureExplainer>;

export type FeatureExplainerKey = keyof typeof FEATURE_EXPLAINERS;
