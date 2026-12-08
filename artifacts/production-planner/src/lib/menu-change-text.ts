/**
 * Plain-English wording for the menu-change ordering advice (the rules that
 * decide WHAT to say are the server's: api lib/menu-change-advice.ts).
 * Objective C.
 */
import { format, parseISO } from "date-fns";

export type MenuChangeKind = "drop" | "launch" | "retire";

export const KIND_LABEL: Record<MenuChangeKind, string> = {
  drop: "Product drop",
  launch: "Product launch",
  retire: "Leaving the menu",
};

export const KIND_HELP: Record<MenuChangeKind, string> = {
  drop: "A few delivery days only — not on the normal menu or in subscriptions.",
  launch: "Added to the menu as a new recipe or special.",
  retire: "Coming off the menu. The dates are the LAST production and delivery days.",
};

export interface AdviceLineText {
  name: string;
  unit: string;
  reason: "unusual" | "more" | "only-here" | "less";
  timing: "order-now" | "give-notice" | "check-shelf-life" | "run-down" | "review";
  perProduction: number;
  total: number | null;
  normalPerProductionDay: number;
  riskFree: boolean;
  otherRecipes: string[];
  shelfLifeDays: number | null;
  packs: number | null;
  packName: string;
  deliverOn: string | null;
  supplierName: string | null;
}

export const dayText = (iso: string) => format(parseISO(iso), "EEE d MMM");

/** 3.39 → "3.4", 24 → "24", 0.226 → "0.23" — never a long decimal. */
export function qtyText(n: number, unit: string): string {
  const abs = Math.abs(n);
  const rounded = abs >= 100 ? Math.round(n) : abs >= 10 ? Math.round(n * 10) / 10 : Math.round(n * 100) / 100;
  return `${rounded.toLocaleString("en-GB")} ${unit}`;
}

export function packsText(packs: number, packName: string): string {
  const plural = packName.endsWith("x") || packName.endsWith("s") ? `${packName}es` : `${packName}s`;
  return `${packs} ${packs === 1 ? packName : plural}`;
}

function listText(names: string[]): string {
  if (names.length <= 2) return names.join(" and ");
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}

/** Why this ingredient is on the list. */
export function whyText(l: AdviceLineText): string {
  const use = `${qtyText(l.perProduction, l.unit)} a production day`;
  const normal = l.normalPerProductionDay > 0 ? ` (normally ${qtyText(l.normalPerProductionDay, l.unit)})` : "";
  switch (l.reason) {
    case "unusual": return `Not used by anything else on the menu. Needs ${use}${l.total != null ? `, ${qtyText(l.total, l.unit)} in all` : ""}.`;
    case "more": return `We'll use an extra ${use}${normal}${l.total != null ? ` — ${qtyText(l.total, l.unit)} more in all` : ""}.`;
    case "only-here": return `Only this recipe uses it. Stop reordering and buy just enough for the last productions (${use}).`;
    case "less": return `We'll use ${use} less${normal}. Still used in ${listText(l.otherRecipes)}.`;
  }
}

/** What to do about it, and when. */
export function whenText(l: AdviceLineText): string {
  const pack = l.packs != null ? ` — about ${packsText(l.packs, l.packName)}` : "";
  const from = l.supplierName ? ` from ${l.supplierName}` : "";
  switch (l.timing) {
    case "order-now":
      return l.riskFree
        ? `Order extra now${pack}. No risk: it keeps, and ${listText(l.otherRecipes)} ${l.otherRecipes.length === 1 ? "uses" : "use"} it anyway.`
        : `Order now${pack}. It keeps (${l.shelfLifeDays} days), so get it in early.`;
    case "give-notice":
      return `Short shelf life (${l.shelfLifeDays} days), so don't order early. Give notice${from} now, for delivery ${l.deliverOn ? dayText(l.deliverOn) : "just before production"}${pack}.`;
    case "check-shelf-life":
      return `No shelf life recorded, so check before ordering early${pack}.`;
    case "run-down":
      return "Run the stock down so nothing is left over.";
    case "review":
      return "Consider a lower stock level once it has left.";
  }
}
