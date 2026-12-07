/**
 * Committed use: what other production plans will still take out of the
 * stock figure the Orders page starts from (Graeme, 7 Dec 2026 — Objectives
 * C and B). Pure: no database. lib/outstanding-prep.ts gathers the inputs.
 *
 *   order = selected plan's requirement + surplus
 *         + committed use of OTHER plans − stock figure − due in
 *
 * Every plan item is broken into USE COMPONENTS — one per ingredient line,
 * each with a quantity (raw, the ingredient's own unit) and WHEN it leaves
 * the shelf. A component's share still to come off is the part not yet
 * inside the stock figure it's compared with:
 *
 *   - "units": prep tins / Raw Meat trays, each its share of the line; a
 *     unit ticked at or before the count is inside the count
 *     (isTinOutstanding — the long-standing still-to-prep rule).
 *   - "batches": mixing or building batches, each its share; a batch
 *     completed at or before the count is inside it.
 *   - "made": a sub-recipe ticked as made (sub_recipe_completions), all at
 *     once at that moment.
 *   - "prepDay": a made-ahead sub-recipe with nothing ticked to go by —
 *     taken as made on its plan's prep day before that day's stock count
 *     (prep-station counts are end-of-prep counts). Inside a count made on
 *     or after the prep day; outstanding against an earlier count.
 *
 * Two timings per component. PHYSICAL is when the stock really leaves the
 * shelf, and is right against a real count (count / last-check basis).
 * LEDGER is when the running-stock ledger (lib/stock-ledger-data.ts) takes
 * it off its expected figure — sub-recipe ingredients at the mixing or
 * building batch that uses them — and is right against the expected basis,
 * where anything the ledger has already taken off must not come off again.
 */
import { outstandingLineQty, type DirectLineChannel } from "./stock-usage-rules";

export type UseTiming =
  | { kind: "units"; count: number; tickedAtMs: ReadonlyMap<number, number>; only?: ReadonlySet<number> }
  | { kind: "batches"; batches: number; done: ReadonlyArray<{ atMs: number; fraction: number }> }
  | { kind: "made"; atMs: number }
  | { kind: "prepDay"; day: string }
  | { kind: "none" };

export type UseSource = "prep" | "mixing" | "build" | "subRecipe";

export interface UseComponent {
  ingredientId: number;
  qty: number;
  source: UseSource;
  physical: UseTiming;
  /** Defaults to physical. */
  ledger?: UseTiming;
}

/** The stock figure a component is compared with: when it was counted
 *  (null = never — everything counts) and that moment's London date. With
 *  `ledger` the figure is the running-stock expected one, so ledger timing
 *  applies and `atMs` is "now". */
export interface StockFigureTime {
  atMs: number | null;
  day: string | null;
  ledger: boolean;
}

/** Share (0…1) of a timing not yet inside the stock figure. */
export function outstandingShare(t: UseTiming, at: StockFigureTime): number {
  switch (t.kind) {
    case "none":
      return 0;
    case "units":
      // The shared tin rule (lib/stock-usage-rules.ts), as a share.
      return outstandingLineQty({ unitCount: t.count, rawQty: 1, tickedAtMs: t.tickedAtMs, checkedAtMs: at.atMs, only: t.only });
    case "batches": {
      if (!(t.batches > 0)) return 0;
      let done = 0;
      if (at.atMs != null) for (const d of t.done) if (d.atMs <= at.atMs) done += Math.max(0, d.fraction);
      return Math.max(0, t.batches - Math.min(t.batches, done)) / t.batches;
    }
    case "made":
      return at.atMs != null && t.atMs <= at.atMs ? 0 : 1;
    case "prepDay":
      return at.day != null && at.day >= t.day ? 0 : 1;
  }
}

/** What one component still takes off the given stock figure. */
export function componentOutstanding(c: UseComponent, at: StockFigureTime): number {
  if (!(c.qty > 0)) return 0;
  const timing = at.ledger ? (c.ledger ?? c.physical) : c.physical;
  return c.qty * outstandingShare(timing, at);
}

// ── Building one plan item's components ─────────────────────────────────

/** Where a plan stands against today. */
export interface PlanScope {
  /** Its prep day relative to today. A past prep day's unticked tins are
   *  missed ticks, not future use — only deferred ones still count. */
  prepWhen: "past" | "today" | "future";
  /** Produced between today and the selected plan's production day: its
   *  mixing and building (and anything made on the day) still come out of
   *  the stock the order starts from. */
  inWindow: boolean;
  /** London date of its prep day. */
  prepDay: string;
}

export interface ItemDirectLine {
  ingredientId: number;
  /** lineChannel — a marinade line already follows its meat. */
  channel: DirectLineChannel;
  /** The meat this line marinades (null for an ordinary line). */
  marinadeFor: number | null;
  /** Raw quantity for the whole plan item. */
  rawQty: number;
  /** prepUnitCount for this line (prep lines; 0 = none). */
  tinCount: number;
}

export interface ItemSubLine {
  subRecipeId: number;
  /** subRecipeLineChannel — where the ledger estimates its use. */
  channel: "mixing" | "build";
  madeOnProductionDay: boolean;
  /** sub_recipe_completions for this plan (null = not ticked). */
  madeAtMs: number | null;
  /** Batches it records as made: 0 = the stock of it already covered the
   *  plan, so none of its ingredients were used (null = not asked). */
  madeBatches?: number | null;
  /** Its ingredients for the whole plan item (nested sub-recipes flat). */
  components: Array<{ ingredientId: number; rawQty: number }>;
}

export interface ItemUseInput {
  scope: PlanScope;
  batches: number;
  direct: ItemDirectLine[];
  subs: ItemSubLine[];
  /** Raw Meat station runs (lib/raw-meat-trays.ts loadRawMeatRuns). */
  trayMeats: ReadonlyMap<number, { rawQty: number; trays: number | null }>;
  /** Earliest tick per tin/tray number, for an ingredient's units here. */
  ticks: (ingredientId: number) => ReadonlyMap<number, number>;
  /** Deferred tin/tray numbers for an ingredient's units here. */
  deferred: (ingredientId: number) => ReadonlySet<number>;
  mixingDone: ReadonlyArray<{ atMs: number; fraction: number }>;
  buildDone: ReadonlyArray<{ atMs: number; fraction: number }>;
}

/**
 * One plan item's use components. What counts depends on the plan's scope:
 *  - tins and trays: today's or a future prep day (inside the window) —
 *    every unit; a past prep day — deferred units only;
 *  - mixing and building lines, and sub-recipes made on the production day:
 *    only plans produced inside the window;
 *  - made-ahead sub-recipes (gap 2): with a tray-counted raw meat in them,
 *    in step with that meat's trays (the beef, onions, mushrooms and wine
 *    of a braise go into the pot together); else when ticked as made;
 *    else on the prep day (see "prepDay"). Past prep days: only trays
 *    deferred.
 */
export function itemUseComponents(input: ItemUseInput): UseComponent[] {
  const { scope } = input;
  const out: UseComponent[] = [];
  const prepCounts = scope.prepWhen !== "future" || scope.inWindow;
  const units = (ownerId: number, count: number): UseTiming => {
    if (!prepCounts || count <= 0) return { kind: "none" };
    return {
      kind: "units",
      count,
      tickedAtMs: input.ticks(ownerId),
      only: scope.prepWhen === "past" ? input.deferred(ownerId) : undefined,
    };
  };
  const batchTiming = (channel: "mixing" | "build"): UseTiming => scope.inWindow
    ? { kind: "batches", batches: input.batches, done: channel === "mixing" ? input.mixingDone : input.buildDone }
    : { kind: "none" };

  const trayOf = (iid: number) => {
    const t = input.trayMeats.get(iid);
    return t && t.trays != null ? { rawQty: t.rawQty, trays: t.trays } : null;
  };

  // Sub-recipe share of each tray-counted meat (the tray run covers both).
  const subMeatQty = new Map<number, number>();
  for (const s of input.subs) for (const c of s.components) {
    if (trayOf(c.ingredientId)) subMeatQty.set(c.ingredientId, (subMeatQty.get(c.ingredientId) ?? 0) + c.rawQty);
  }

  // Tray-counted meats: the direct share, on the trays.
  // (Its sub-recipe share is added with the sub-recipes below.)
  for (const iid of input.trayMeats.keys()) {
    const tray = trayOf(iid);
    if (!tray) continue;
    const directShare = Math.max(0, tray.rawQty - (subMeatQty.get(iid) ?? 0));
    out.push({ ingredientId: iid, qty: directShare, source: "prep", physical: units(iid, tray.trays) });
  }

  // Direct lines.
  const lineOf = (iid: number) => input.direct.find(l => l.ingredientId === iid && l.marinadeFor == null);
  for (const line of input.direct) {
    if (line.marinadeFor == null && trayOf(line.ingredientId)) continue; // on the trays above
    if (line.channel === "prep") {
      // A marinade goes with each tin/tray of its meat.
      let timing: UseTiming;
      if (line.marinadeFor != null) {
        const meatTray = trayOf(line.marinadeFor);
        timing = meatTray
          ? units(line.marinadeFor, meatTray.trays)
          : units(line.marinadeFor, lineOf(line.marinadeFor)?.tinCount ?? 0);
      } else {
        timing = units(line.ingredientId, line.tinCount);
      }
      out.push({ ingredientId: line.ingredientId, qty: line.rawQty, source: "prep", physical: timing });
    } else {
      out.push({ ingredientId: line.ingredientId, qty: line.rawQty, source: line.channel, physical: batchTiming(line.channel) });
    }
  }

  // Sub-recipes.
  for (const s of input.subs) {
    const ledger = batchTiming(s.channel);
    if (s.madeOnProductionDay) {
      for (const c of s.components) out.push({ ingredientId: c.ingredientId, qty: c.rawQty, source: "subRecipe", physical: ledger });
      continue;
    }
    // Made ahead: a tray-counted meat in it sets the pace for the lot.
    const meat = s.components.map(c => c.ingredientId).find(id => trayOf(id) != null);
    let physical: UseTiming;
    if (meat != null) physical = units(meat, trayOf(meat)!.trays);
    else if (scope.prepWhen === "past" || !prepCounts) physical = { kind: "none" };
    else if (s.madeAtMs != null) physical = s.madeBatches === 0 ? { kind: "none" } : { kind: "made", atMs: s.madeAtMs };
    else physical = { kind: "prepDay", day: scope.prepDay };
    // Outside the window the ledger never sees this plan's batches before
    // the selected plan; fall back to the physical timing.
    const ledgerTiming = scope.inWindow ? ledger : physical;
    for (const c of s.components) {
      out.push({ ingredientId: c.ingredientId, qty: c.rawQty, source: "subRecipe", physical, ledger: ledgerTiming });
    }
  }
  return out;
}
