/**
 * Monthly averages on the P&L headline cards (Graeme, 1 Dec 2026): each
 * total ÷ the months that count. A month counts when it's finished and had
 * income — the month we're in (part-finished, and with this morning's empty
 * Income) would drag every average down. Objective I. Pure.
 */
export interface AverageMonths {
  /** Column indexes that count. */
  indexes: number[];
}

/** Which months count: finished (before `currentMonth`, "YYYY-MM") and with income. */
export function monthsForAverage(monthKeys: string[], incomeAmounts: number[] | undefined, currentMonth: string): AverageMonths {
  const indexes: number[] = [];
  monthKeys.forEach((key, i) => {
    if (key.slice(0, 7) >= currentMonth) return;
    if (!incomeAmounts || Math.abs(incomeAmounts[i] ?? 0) < 0.005) return;
    indexes.push(i);
  });
  return { indexes };
}

/** The average of a line over those months; null when none count. */
export function monthlyAverage(amounts: number[] | undefined, months: AverageMonths): number | null {
  if (!amounts || months.indexes.length === 0) return null;
  const sum = months.indexes.reduce((s, i) => s + (amounts[i] ?? 0), 0);
  return sum / months.indexes.length;
}
