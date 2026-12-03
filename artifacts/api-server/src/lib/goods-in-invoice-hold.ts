/**
 * Delivery invoice scans held back from Finance — the rule (Graeme, 3 Dec
 * 2026: "I'm not ready to transfer that across yet, and the accountant's
 * still expecting to have to put it on themselves when they pick up the
 * physical copies"). Objectives D and I.
 *
 * A scan on a delivery is always kept (2 Dec: three photos were lost to a
 * test mode that saved nothing) and always read and checked against the
 * order. WHERE it's kept is the switch:
 *
 *   held (the default)  with the delivery only — goods_in_invoice_photos.
 *                       Finance never sees it: not in the invoice library,
 *                       the Inbox, the duplicate check or unposted spend.
 *   to Finance          the invoice library, as it was on 2 Dec.
 *
 * Only an explicit "on" sends scans to Finance, so a missing or mangled
 * setting can't put invoices in front of the accountant by accident. Pure.
 */
export const GOODS_IN_INVOICE_TO_FINANCE_SETTING = "goods_in_invoice_to_finance";

export function scansGoToFinance(settingValue: string | null | undefined): boolean {
  return (settingValue ?? "").trim().toLowerCase() === "on";
}

export interface ScanStamp { id: number; createdAt: Date; held: boolean }

/** The scan a delivery shows: the most recent, wherever it's kept. */
export function latestScan(held: ScanStamp | null | undefined, inFinance: ScanStamp | null | undefined): ScanStamp | null {
  if (!held) return inFinance ?? null;
  if (!inFinance) return held;
  return inFinance.createdAt.getTime() > held.createdAt.getTime() ? inFinance : held;
}
