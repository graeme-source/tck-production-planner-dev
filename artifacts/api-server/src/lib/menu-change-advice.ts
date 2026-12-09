/**
 * Ordering advice for a recipe coming onto or leaving the menu (Graeme,
 * 8 Dec 2026). Objective C — ordering is never caught out by a menu change.
 *
 * A menu change is a product DROP (a few delivery days, not on the normal
 * menu), a LAUNCH (added to the menu) or a RETIRE (coming off it), with an
 * estimated number of batches per production day. From that and the recipe's
 * ingredients this works out, for each ingredient worth mentioning:
 *
 *   coming on  · "unusual"  — nothing on the menu uses it now
 *              · "more"     — we'll use at least UPLIFT_THRESHOLD more of it
 *                             per production day than normal
 *   leaving    · "only-here" — no other menu recipe uses it: run it down
 *              · "less"      — we'll use at least UPLIFT_THRESHOLD less
 *
 * "More" and "less" are worked out NET (Graeme, 9 Dec 2026). A batch of a
 * special is made INSTEAD of a batch of something else of the same kind, not
 * on top of the day. So for an ingredient the menu already uses, only the
 * difference from what a normal batch of that kind uses counts: the dough's
 * flour, yeast and oil come out at nothing, and the mozzarella only by as
 * much as this recipe is cheesier than usual. And where that ingredient is
 * on a kanban whose safety stock easily covers the whole extra, it is left
 * out — the kanban will reorder it by itself. Dry-store herbs and spices the
 * menu already uses are never mentioned at all: there is always enough.
 *
 * and WHEN to act: a long shelf life means order now (and if other menu
 * recipes use it too, extra stock is no risk — it will be used anyway); a
 * short shelf life can't be ordered early, so give the supplier notice and
 * have it delivered the working day before first production.
 *
 * Everything here is a suggestion. Nothing changes until someone locks it in.
 * No recipe, ingredient or supplier names appear in this file.
 */

export type MenuChangeKind = "drop" | "launch" | "retire";
export const MENU_CHANGE_KINDS: readonly MenuChangeKind[] = ["drop", "launch", "retire"];

export interface MenuChange {
  id: number;
  kind: MenuChangeKind;
  recipeId: number;
  recipeName: string;
  /** retire: the LAST production day. */
  productionFrom: string;
  /** retire: the last delivery day. */
  deliveryFrom: string;
  salesFrom: string | null;
  /** drop: the last delivery day. */
  endDate: string | null;
  /** drop: how many production days it will be made on. */
  productionDays: number | null;
  batchesPerProduction: number;
}

/** Shelf life under this many days = can't be ordered early. */
export const SHORT_SHELF_LIFE_DAYS = 14;
/** A change in use smaller than this share of normal isn't worth a line.
 *  Kept low on purpose: an ingredient another recipe already uses a lot of
 *  (the red wine) must still show when a new recipe adds a tenth more. */
export const UPLIFT_THRESHOLD = 0.1;
/** A shared ingredient on a kanban is only mentioned when the extra is at
 *  least this share of the kanban's safety stock. */
export const KANBAN_COVER_SHARE = 0.5;
/** A launch has no end: its extra is judged over this many production days. */
export const LAUNCH_COVER_PRODUCTION_DAYS = 5;
export const DEFAULT_NOTICE_DAYS = 7;
export const DEFAULT_RETIRE_NOTICE_DAYS = 21;
/** A launch's advice stays up this long after its first delivery day. */
const LAUNCH_TAIL_DAYS = 7;
/** A drop with no end date is assumed over this long after first delivery. */
const DROP_DEFAULT_LENGTH_DAYS = 14;

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The working day (Mon–Fri) before `iso`. */
export function workingDayBefore(iso: string): string {
  let d = addDays(iso, -1);
  for (;;) {
    const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6) return d;
    d = addDays(d, -1);
  }
}

export interface NoticeDays { incoming: number; retire: number }

/** The days (inclusive) on which a change's advice is shown. */
export function adviceWindow(c: Pick<MenuChange, "kind" | "productionFrom" | "deliveryFrom" | "endDate">, notice: NoticeDays): { from: string; to: string } {
  if (c.kind === "retire") return { from: addDays(c.productionFrom, -notice.retire), to: c.productionFrom };
  const from = addDays(c.productionFrom, -notice.incoming);
  if (c.kind === "launch") return { from, to: addDays(c.deliveryFrom, LAUNCH_TAIL_DAYS) };
  return { from, to: c.endDate ?? addDays(c.deliveryFrom, DROP_DEFAULT_LENGTH_DAYS) };
}

export function adviceIsDue(c: Pick<MenuChange, "kind" | "productionFrom" | "deliveryFrom" | "endDate">, today: string, notice: NoticeDays): boolean {
  const w = adviceWindow(c, notice);
  return today >= w.from && today <= w.to;
}

export interface IngredientFacts {
  id: number;
  name: string;
  /** The unit recipes and stock use: kg, g, l, ml, each … */
  unit: string;
  /** Size of one supplier pack in `unit`; 0 = not known. */
  packWeight: number;
  packName: string | null;
  shelfLifeDays: number | null;
  supplierName: string | null;
  /** False for things nobody buys (tap water): never mentioned. */
  orderable: boolean;
  kanbanEnabled: boolean;
  /** The kanban's safety stock, in kanbanUnit. */
  kanbanQuantity: number;
  /** "weight" (in `unit`) or "pack"/"packs". */
  kanbanUnit: string;
  stockCheckEnabled: boolean;
  /** Average used per production day recently, in `unit`. */
  normalPerProductionDay: number;
  /** OTHER recipes on the menu that use it (not this change's recipe). */
  otherRecipes: string[];
  /** What ONE batch of the same kind of recipe has used of it recently, on
   *  average, in `unit` — the batch this recipe's batch takes the place of.
   *  0 = not known, or that kind of recipe doesn't use it. */
  typicalPerBatch: number;
  /** A dry-store staple (dried herbs, spices): when the menu already uses
   *  it there is always enough, so a change in use is never mentioned. */
  alwaysStocked: boolean;
}

export type AdviceReason = "unusual" | "more" | "only-here" | "less";
export type AdviceTiming = "order-now" | "give-notice" | "check-shelf-life" | "run-down" | "review";

export interface AdviceLine {
  ingredientId: number;
  name: string;
  unit: string;
  supplierName: string | null;
  reason: AdviceReason;
  timing: AdviceTiming;
  /** The change per production day at the estimated batches. For an
   *  ingredient the menu already uses ("more" / "less") this is NET of what
   *  the batches it replaces would have used; otherwise the full amount. */
  perProduction: number;
  /** Over the whole drop (per production × production days); null otherwise. */
  total: number | null;
  normalPerProductionDay: number;
  /** perProduction as a share of normal use; null when normal is 0. */
  changeShare: number | null;
  /** Extra stock would be used anyway — other menu recipes use it. */
  riskFree: boolean;
  otherRecipes: string[];
  shelfLifeDays: number | null;
  /** Whole supplier packs to cover it; null when the pack size isn't known. */
  packs: number | null;
  packName: string;
  /** Short shelf life: the day to have it delivered. */
  deliverOn: string | null;
  /** Null when the ingredient has no kanban. */
  kanban: { current: number; suggested: number; unit: string } | null;
  hasStockCheck: boolean;
}

/** A kanban counted in packs, bottles, pallets … — anything but weight. */
const isPackUnit = (u: string) => u !== "weight";

/** The kanban's safety stock in the ingredient's own unit; null = unknown. */
function kanbanStockInUnit(f: IngredientFacts): number | null {
  if (!f.kanbanEnabled || !(f.kanbanQuantity > 0)) return null;
  if (!isPackUnit(f.kanbanUnit)) return f.kanbanQuantity;
  return f.packWeight > 0 ? f.kanbanQuantity * f.packWeight : null;
}

function suggestedKanban(f: IngredientFacts, deltaPerProduction: number): AdviceLine["kanban"] {
  if (!f.kanbanEnabled) return null;
  const pack = f.packWeight > 0 ? f.packWeight : 0;
  let suggested: number;
  if (isPackUnit(f.kanbanUnit)) {
    if (!pack) return { current: f.kanbanQuantity, suggested: f.kanbanQuantity, unit: f.kanbanUnit };
    const packs = deltaPerProduction >= 0 ? Math.ceil(deltaPerProduction / pack - 1e-9) : -Math.floor(-deltaPerProduction / pack + 1e-9);
    suggested = f.kanbanQuantity + packs;
  } else {
    // Whole packs' worth where the pack size is known, so the level stays a
    // number someone can count on the shelf.
    const step = pack || 1;
    const steps = deltaPerProduction >= 0 ? Math.ceil(deltaPerProduction / step - 1e-9) : -Math.floor(-deltaPerProduction / step + 1e-9);
    suggested = f.kanbanQuantity + steps * step;
  }
  return { current: f.kanbanQuantity, suggested: Math.max(0, Math.round(suggested * 10000) / 10000), unit: f.kanbanUnit };
}

/**
 * The advice lines for one change. `perBatch` = what ONE batch of the recipe
 * needs of each ingredient, as bought (raw), in the ingredient's unit.
 * Biggest concerns first: unusual / only-here, then the largest change.
 */
export function adviseChange(change: MenuChange, perBatch: ReadonlyMap<number, number>, facts: ReadonlyMap<number, IngredientFacts>): AdviceLine[] {
  const leaving = change.kind === "retire";
  const lines: AdviceLine[] = [];
  for (const [id, qty] of perBatch) {
    const f = facts.get(id);
    if (!f || !f.orderable || !(qty > 0)) continue;
    const shared = f.otherRecipes.length > 0;
    // Already in use and always in stock, unless it's a short-life (fresh)
    // one — those can still run short.
    if (shared && f.alwaysStocked && !(f.shelfLifeDays != null && f.shelfLifeDays < SHORT_SHELF_LIFE_DAYS)) continue;
    // Shared: only the difference from the batch this one takes the place of.
    const typical = shared ? Math.max(0, f.typicalPerBatch) : 0;
    const perProduction = (qty - typical) * change.batchesPerProduction;
    if (!(perProduction > 0)) continue;
    const normal = Math.max(0, f.normalPerProductionDay);
    const share = normal > 0 ? perProduction / normal : null;

    let reason: AdviceReason;
    if (leaving) {
      if (!shared) reason = "only-here";
      else if (share != null && share >= UPLIFT_THRESHOLD) reason = "less";
      else continue;
    } else if (!shared) reason = "unusual";
    else if (share == null || share >= UPLIFT_THRESHOLD) reason = "more";
    else continue;

    let timing: AdviceTiming;
    if (leaving) timing = reason === "only-here" ? "run-down" : "review";
    else if (f.shelfLifeDays == null) timing = "check-shelf-life";
    else timing = f.shelfLifeDays < SHORT_SHELF_LIFE_DAYS ? "give-notice" : "order-now";

    const total = change.kind === "drop" && change.productionDays ? perProduction * change.productionDays : null;
    const cover = total ?? perProduction;
    // Coming on, shared and on a kanban that easily covers the whole extra:
    // the kanban reorders it by itself, so there is nothing to tell anyone.
    if (reason === "more") {
      const safety = kanbanStockInUnit(f);
      const extra = total ?? perProduction * LAUNCH_COVER_PRODUCTION_DAYS;
      if (safety != null && extra < KANBAN_COVER_SHARE * safety) continue;
    }
    lines.push({
      ingredientId: id,
      name: f.name,
      unit: f.unit,
      supplierName: f.supplierName,
      reason,
      timing,
      perProduction,
      total,
      normalPerProductionDay: normal,
      changeShare: share,
      riskFree: !leaving && shared && timing === "order-now",
      otherRecipes: [...f.otherRecipes].sort((a, b) => a.localeCompare(b)),
      shelfLifeDays: f.shelfLifeDays,
      packs: f.packWeight > 0 ? Math.ceil(cover / f.packWeight - 1e-9) : null,
      packName: f.packName ?? "pack",
      deliverOn: timing === "give-notice" ? workingDayBefore(change.productionFrom) : null,
      kanban: leaving && reason === "only-here" && f.kanbanEnabled
        ? { current: f.kanbanQuantity, suggested: 0, unit: f.kanbanUnit }
        : suggestedKanban(f, leaving ? -perProduction : perProduction),
      hasStockCheck: f.stockCheckEnabled,
    });
  }
  const rank = (l: AdviceLine) => (l.reason === "unusual" || l.reason === "only-here" ? 0 : 1);
  return lines.sort((a, b) => rank(a) - rank(b) || (b.changeShare ?? Infinity) - (a.changeShare ?? Infinity) || a.name.localeCompare(b.name));
}

/**
 * Has the change itself changed in a way that makes dismissed lines worth a
 * fresh look (Graeme, 9 Dec 2026)? A line dismissed as "not a problem" was
 * judged against these numbers: extend the drop, raise the batches, move it
 * or swap the recipe, and the answer may be different.
 */
export function dismissalsAreStale(
  before: Pick<MenuChange, "kind" | "recipeId" | "productionFrom" | "deliveryFrom" | "endDate" | "productionDays" | "batchesPerProduction">,
  after: Pick<MenuChange, "kind" | "recipeId" | "productionFrom" | "deliveryFrom" | "endDate" | "productionDays" | "batchesPerProduction">,
): boolean {
  return before.kind !== after.kind
    || before.recipeId !== after.recipeId
    || before.productionFrom !== after.productionFrom
    || before.deliveryFrom !== after.deliveryFrom
    || (before.endDate ?? null) !== (after.endDate ?? null)
    || (before.productionDays ?? null) !== (after.productionDays ?? null)
    || before.batchesPerProduction !== after.batchesPerProduction;
}

/** The calendar phase for a change: its title and the days it covers. */
export function calendarPhaseFor(c: Pick<MenuChange, "kind" | "recipeName" | "productionFrom" | "deliveryFrom" | "endDate">): { title: string; startDate: string; endDate: string } {
  const label = c.kind === "drop" ? "Product drop" : c.kind === "launch" ? "Product launch" : "Leaving the menu";
  const startDate = c.productionFrom;
  const last = c.kind === "retire" ? c.deliveryFrom : c.endDate ?? c.deliveryFrom;
  return { title: `${label}: ${c.recipeName}`, startDate, endDate: last < startDate ? startDate : last };
}
