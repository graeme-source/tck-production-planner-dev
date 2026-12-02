/** Money and percentages the way the reports print them. Pure. */

/** £119.5K, -£7.7K, £556.0K, £1.23M, £640 — one decimal in thousands, as in
 *  the July 2026 report. */
export function kMoney(n: number): string {
  const sign = n < 0 ? "-" : "";
  const a = Math.abs(n);
  if (a >= 999_500) return `${sign}£${(a / 1_000_000).toFixed(2)}M`;
  if (a >= 1000) return `${sign}£${(a / 1000).toFixed(1)}K`;
  return `${sign}£${Math.round(a)}`;
}

/** £36.51 — two decimals, for averages like AOV. */
export const pounds2 = (n: number) => `${n < 0 ? "-" : ""}£${Math.abs(n).toFixed(2)}`;

/** £1,234 */
export const pounds0 = (n: number) => `${n < 0 ? "-" : ""}£${Math.round(Math.abs(n)).toLocaleString("en-GB")}`;

export const pct1 = (n: number | null) => (n == null || !Number.isFinite(n) ? "—" : `${n.toFixed(1)}%`);

export const round2 = (n: number) => Math.round(n * 100) / 100;
