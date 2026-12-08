/**
 * A courier invoice's consignment lines — PURE (Graeme, 8 Dec 2026;
 * Objective I: know what delivery really costs, postcode by postcode).
 * "There are some fringe postcodes that get charged out at a much higher
 * rate ... collate a list of postcodes."
 *
 * Works on the invoice's text rows (pdf-plain-text.ts). A consignment row
 * ends: delivery postcode, five piece counts, the weight in kg, a two-letter
 * service, then the price —
 *
 *   0023716 30/11/2026 Home Delivery Witham CM8 2UG 1 0 0 0 0 5 LW £4.72
 *   Your Ref: #140887 0023716 Collection by 030 - ...
 *
 * A line marked F.O.C. (free of charge) is kept at £0.
 *
 * Only the postcode DISTRICT (the outward half, "CM8") is kept: it is all
 * the analysis needs, and a full postcode is a customer's address.
 */
export interface CourierLine {
  consignment: string;
  /** YYYY-MM-DD */
  sentDate: string;
  outwardCode: string;
  kg: number;
  service: string;
  price: number;
  /** The order it was for, as printed ("#140887"); null when not printed. */
  orderRef: string | null;
}

export interface CourierInvoice {
  lines: CourierLine[];
  /** "13%" Fuel Surcharge → 13; null when the invoice shows none. */
  fuelPct: number | null;
  /** The invoice's own GOODS total (lines + fuel), for checking the read. */
  goods: number | null;
}

const HEAD = /^(\d{6,8}) (\d{2})\/(\d{2})\/(\d{4})\b/;
const TAIL = /\b([A-Z]{1,2}\d[A-Z\d]?) ?(\d[A-Z]{2}) (\d+) (\d+) (\d+) (\d+) (\d+) (\d+) ([A-Z]{2})(?: .*?)? ?(?:£([\d,]+\.\d{2})|(F\.O\.C\.))$/;
const money = (s: string) => Number(s.replace(/,/g, ""));

export function parseCourierInvoice(rows: readonly string[]): CourierInvoice {
  const lines: CourierLine[] = [];
  let fuelPct: number | null = null, goods: number | null = null;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!.replace(/\s+/g, " ").trim();
    const fuel = /(\d+(?:\.\d+)?)% ?Fuel Surcharge/i.exec(row);
    if (fuel) fuelPct = Number(fuel[1]);
    const g = /GOODS: ?£([\d,]+\.\d{2})/i.exec(row);
    if (g) goods = money(g[1]!);
    const head = HEAD.exec(row);
    const tail = head ? TAIL.exec(row) : null;
    if (!head || !tail) continue;
    const ref = /Your Ref: ?(\S+)/i.exec(rows[i + 1] ?? "");
    lines.push({
      consignment: head[1]!, sentDate: `${head[4]}-${head[3]}-${head[2]}`,
      outwardCode: tail[1]!, kg: Number(tail[8]), service: tail[9]!, price: tail[10] ? money(tail[10]) : 0,
      orderRef: ref && ref[1] !== head[1] ? ref[1]! : null,
    });
  }
  return { lines, fuelPct, goods };
}

/**
 * Does the read add up? The lines plus the fuel surcharge should come to the
 * invoice's GOODS total. Within 1% counts (other small charges can sit on an
 * invoice); null when the invoice prints no total to check against.
 */
export function courierReadChecks(inv: CourierInvoice): { linesTotal: number; expected: number | null; ok: boolean | null } {
  const linesTotal = Math.round(inv.lines.reduce((n, l) => n + l.price * 100, 0)) / 100;
  if (inv.goods == null) return { linesTotal, expected: null, ok: null };
  const expected = Math.round(linesTotal * (1 + (inv.fuelPct ?? 0) / 100) * 100) / 100;
  return { linesTotal, expected, ok: Math.abs(expected - inv.goods) <= Math.max(1, inv.goods * 0.01) };
}
