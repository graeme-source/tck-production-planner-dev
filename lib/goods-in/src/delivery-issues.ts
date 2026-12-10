/**
 * Delivery issues reported to the supplier, with photos (Graeme, 2026-10-16).
 * Pure; no database, no React. The receive dialog and the server both use
 * these. Objective D (goods-in checks every time) and C (stock stays right).
 *
 * "Today 8 bags of chicken with use-by the 17th came in; I took one picture
 * of all 8 bags showing the date and sent it to the account manager James.
 * Make that the process." And the same for broken or damaged items.
 *
 * An ISSUE LINE is a receive line that is either
 *   - short shelf life (accepted anyway, or rejected) — shelf-life.ts, or
 *   - marked as a problem by the receiver, for some or all of what arrived,
 *     kept or rejected (damageReportFor): damaged / broken, short shelf life
 *     or something else.
 *
 * Rejecting for shelf life by hand (Graeme, 10 Dec 2026): the shelf-life
 * rule only speaks when the WHOLE line's use-by is under the ingredient's
 * minimum, and its "Reject it" sends the whole line back. On 9 Dec 10 kg of
 * a 22.5 kg chicken delivery went back for its date, the rest was kept, the
 * photos were taken — and no report went, because a part rejection had
 * nowhere to be recorded. The problem mark now takes a reason, so some or
 * all of any line can be rejected (or kept) for its shelf life, minimum set
 * or not, and the supplier is told the same way.
 *
 * When a receive has any NEW issue line (not reported on an earlier save):
 *   - at least one photo (up to MAX_ISSUE_PHOTOS) of every affected item, its
 *     use-by date or damage showing, must be taken and uploaded, and the
 *     receiver must tick "All 8 packs are in the photo(s) …" (issuePhotoGate —
 *     enforced on the server too; there is no "can't take a photo" escape);
 *   - ONE email to the supplier's account manager lists every new issue line,
 *     with the photos attached (deliveryIssueReportEmail).
 */
import { shortDayLabel, longDayLabel, shelfLifePhrase, type ShelfLifeDecision } from "./shelf-life";

/** Photos per receive — enough for 8 packs that won't fit one shot. */
export const MAX_ISSUE_PHOTOS = 4;

export type DeliveryIssueKind = "short_shelf_life" | "damaged" | "other";
export type DamageDisposition = "kept" | "rejected";

/** Why the receiver marked some of a line as a problem. The table is still
 *  called "damage" (migration 0199); the reason came later (0433). */
export type DamageReason = "damaged" | "short_shelf_life" | "other";
export const DAMAGE_REASONS: readonly DamageReason[] = ["damaged", "short_shelf_life", "other"];

/** A stored or sent reason, or "damaged" for anything else (rows from before
 *  the reason existed). */
export function damageReasonOf(v: string | null | undefined): DamageReason {
  return v === "short_shelf_life" || v === "other" ? v : "damaged";
}

/** What the receiver still has to fill in on a problem mark before it can be
 *  saved, in words; null when it is complete. Screen and server agree. */
export function problemMarkMissing(d: {
  reason?: DamageReason | null;
  quantity: number;
  disposition: DamageDisposition | null | undefined;
  note?: string | null;
  useByDate?: string | null;
}, arrived?: number): string | null {
  if (!(Number(d.quantity) > 0)) return "enter how many";
  if (arrived != null && Number(d.quantity) > arrived) return "no more than arrived";
  const reason = damageReasonOf(d.reason);
  if (reason === "short_shelf_life" && !/^\d{4}-\d{2}-\d{2}/.test(String(d.useByDate ?? ""))) return "enter the use-by date on them";
  if (reason === "other" && !d.note?.trim()) return "say what's wrong";
  if (d.disposition !== "kept" && d.disposition !== "rejected") return "choose Keep or Reject";
  return null;
}

// ── Damaged / broken ───────────────────────────────────────────────────────

export interface DamageInput {
  /** How many are affected, in the line's unit. */
  quantity: number;
  /** Kept (we'll use what we can) or rejected (sent back / not received). */
  disposition: DamageDisposition;
  note?: string | null;
  /** Why (absent = damaged, as before the reason existed). */
  reason?: DamageReason | null;
  /** Short shelf life only: the use-by date on the affected ones. */
  useByDate?: string | null;
}

/** What the line books in after damage: the damaged quantity comes off what
 *  arrived when it's rejected; kept damage changes nothing. Never below 0. */
export function receivedAfterDamage(arrived: number, damage: DamageInput | null | undefined): number {
  const a = Math.max(0, Number(arrived) || 0);
  if (!damage || damage.disposition !== "rejected") return a;
  const d = Math.max(0, Number(damage.quantity) || 0);
  return Math.max(0, Math.round((a - Math.min(d, a)) * 10000) / 10000);
}

/** The damage the server records for a saved line, or null when there's
 *  nothing real to record: no quantity, or "kept" damage on a line where
 *  nothing was kept. Kept damage can't exceed what was booked in. */
export function damageReportFor(input: {
  /** What was saved as received (after any rejection). */
  quantityReceived: number;
  damage: DamageInput | null | undefined;
}): { quantity: number; disposition: DamageDisposition; note: string | null; reason: DamageReason; useByDate: string | null } | null {
  const d = input.damage;
  if (!d) return null;
  const qty = Number(d.quantity);
  if (!Number.isFinite(qty) || qty <= 0) return null;
  const received = Math.max(0, Number(input.quantityReceived) || 0);
  const note = d.note?.trim() ? d.note.trim().slice(0, 300) : null;
  const reason = damageReasonOf(d.reason);
  const day = /^\d{4}-\d{2}-\d{2}/.exec(String(d.useByDate ?? ""));
  const useByDate = reason === "short_shelf_life" && day ? day[0] : null;
  if (d.disposition === "kept") {
    if (received <= 0) return null;
    return { quantity: Math.min(qty, received), disposition: "kept", note, reason, useByDate };
  }
  return { quantity: qty, disposition: "rejected", note, reason, useByDate };
}

/** Re-opening a saved delivery: the received box shows what ARRIVED, so a
 *  rejected damaged quantity is added back on (it's taken off again when
 *  saved — receivedAfterDamage). A line whose whole delivery was rejected as
 *  damaged was still received at the door, so it reopens as Received. */
export function reopenDamagedLine(input: {
  savedQuantity: number;
  damage: { quantity: number; disposition: DamageDisposition } | null | undefined;
}): { arrived: number; wasReceived: boolean } {
  const saved = Math.max(0, Number(input.savedQuantity) || 0);
  const d = input.damage;
  if (!d || d.disposition !== "rejected") return { arrived: saved, wasReceived: saved > 0 };
  const arrived = saved + Math.max(0, Number(d.quantity) || 0);
  return { arrived, wasReceived: arrived > 0 };
}

// ── Which lines are issues ─────────────────────────────────────────────────

export interface IssueLineFacts {
  lineId: number;
  name: string;
  /** Short shelf life on this line: accepted anyway, rejected, or none. */
  shelfLife: ShelfLifeDecision | null;
  /** Already reported on an earlier save. */
  shelfLifeReported?: boolean;
  /** The problem mark (damaged / short shelf life / something else). */
  damage: DamageInput | null;
  damageReported?: boolean;
  /** "8 packs" — what's affected, for the photo prompt. */
  shelfLifeQuantityText?: string;
  damageQuantityText?: string;
}

export interface IssueLine {
  lineId: number;
  kind: DeliveryIssueKind;
  name: string;
  quantityText: string;
  alreadyReported: boolean;
}

/** Every issue on the receive, one entry per line + kind (a line can be both
 *  short-dated and damaged). */
export function issueLinesOf(lines: IssueLineFacts[]): IssueLine[] {
  const out: IssueLine[] = [];
  for (const l of lines) {
    if (l.shelfLife) {
      out.push({ lineId: l.lineId, kind: "short_shelf_life", name: l.name, quantityText: l.shelfLifeQuantityText ?? "", alreadyReported: !!l.shelfLifeReported });
    }
    if (l.damage && Number(l.damage.quantity) > 0) {
      out.push({ lineId: l.lineId, kind: damageReasonOf(l.damage.reason), name: l.name, quantityText: l.damageQuantityText ?? "", alreadyReported: !!l.damageReported });
    }
  }
  return out;
}

/** The issues that this save will report (and need the photo). */
export function newIssueLines(issues: IssueLine[]): IssueLine[] {
  return issues.filter(i => !i.alreadyReported);
}

/** The issue lines whose ingredient has no supplier product code — the
 *  receive dialog hints "add it in Ingredients" (never blocks the save);
 *  the email then just leaves the code out. One entry per line, in order;
 *  a line with no ingredient (a miscellaneous line) can't take a code. */
export function issueLinesMissingCode(
  issues: IssueLine[],
  lineFacts: Map<number, { ingredientId: number | null; productCode: string | null | undefined }>,
): Array<{ lineId: number; name: string; ingredientId: number }> {
  const out: Array<{ lineId: number; name: string; ingredientId: number }> = [];
  const seen = new Set<number>();
  for (const i of issues) {
    if (seen.has(i.lineId)) continue;
    seen.add(i.lineId);
    const f = lineFacts.get(i.lineId);
    if (!f || f.ingredientId == null) continue;
    if (cleanCode(f.productCode)) continue;
    out.push({ lineId: i.lineId, name: i.name, ingredientId: f.ingredientId });
  }
  return out;
}

/** "8 packs of Diced Chicken"; without a quantity just the name. */
function itemPhrase(i: Pick<IssueLine, "name" | "quantityText">): string {
  return i.quantityText ? `${i.quantityText} of ${i.name}` : i.name;
}

function joinAnd(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** The camera prompt: "Lay out all 8 packs of Diced Chicken so every use-by
 *  date can be read, then take the photo." */
export function photoPromptText(issues: IssueLine[]): string {
  const sl = issues.filter(i => i.kind === "short_shelf_life");
  const dm = issues.filter(i => i.kind === "damaged");
  const other = issues.filter(i => i.kind === "other");
  // A line both short-dated and damaged is one set of items. Two
  // short-dated lots of one line (some rejected for their date by hand,
  // the rest accepted short-dated) are two lots to lay out.
  const items: Array<Pick<IssueLine, "name" | "quantityText">> = [];
  const seenLines = new Set<number>();
  const seenLots = new Set<string>();
  for (const i of sl) {
    const lot = `${i.lineId}|${i.quantityText}`;
    if (seenLots.has(lot)) continue;
    seenLots.add(lot);
    seenLines.add(i.lineId);
    items.push(i);
  }
  for (const i of [...dm, ...other]) {
    if (seenLines.has(i.lineId)) continue;
    seenLines.add(i.lineId);
    items.push(i);
  }
  const all = joinAnd(items.map(itemPhrase));
  const what = [sl.length ? "every use-by date" : "", dm.length ? "all the damage" : "", other.length ? "what's wrong" : ""].filter(Boolean);
  const how = what.length === 1 && sl.length ? "so every use-by date can be read" : `so ${joinAnd(what)} can be seen`;
  return `Lay out all ${all} ${how}, then take the photo. Add more photos if they don't all fit in one (up to ${MAX_ISSUE_PHOTOS}).`;
}

/** "2 bags" → "2 damaged bags". */
function damagedPhrase(i: Pick<IssueLine, "name" | "quantityText">): string {
  const m = /^([\d.,]+)\s+(.+)$/.exec(i.quantityText);
  const qty = m ? `${m[1]} damaged ${m[2]}` : i.quantityText ? `damaged ${i.quantityText}` : "damaged";
  return `${qty} of ${i.name}`;
}

/** The tick-box before saving: "All 8 packs of Diced Chicken are in the
 *  photo(s) with their use-by dates showing." */
export function photoConfirmationText(issues: IssueLine[]): string {
  const sl = joinAnd(issues.filter(i => i.kind === "short_shelf_life").map(itemPhrase));
  const dm = joinAnd(issues.filter(i => i.kind === "damaged").map(damagedPhrase));
  const other = joinAnd(issues.filter(i => i.kind === "other").map(itemPhrase));
  if (!other) {
    if (sl && dm) return `All ${sl} (use-by dates showing) and ${dm} (damage showing) are in the photo(s).`;
    if (sl) return `All ${sl} are in the photo(s) with their use-by dates showing.`;
    if (dm) return `All ${dm} are in the photo(s), with the damage showing.`;
    return "All the affected items are in the photo(s).";
  }
  const parts = [sl ? `${sl} (use-by dates showing)` : "", dm ? `${dm} (damage showing)` : "", `${other} (what's wrong showing)`].filter(Boolean);
  return `All ${joinAnd(parts)} are in the photo(s).`;
}

// ── The photo gate (client AND server) ─────────────────────────────────────

export interface PhotoGate {
  /** A photo is needed for this save at all. */
  required: boolean;
  ok: boolean;
  /** What's missing, in words, when not ok. */
  message: string | null;
}

/** Saving a receive with any NEW issue line needs at least one uploaded
 *  photo and the "all items are in the photo(s)" tick. Mandatory — there is
 *  no "can't take a photo" way round it (Graeme, 2026-10-16). Re-saving
 *  issues already reported needs nothing new. */
export function issuePhotoGate(input: {
  newIssueCount: number;
  uploadedPhotoCount: number;
  allItemsConfirmed: boolean;
}): PhotoGate {
  if (input.newIssueCount <= 0) return { required: false, ok: true, message: null };
  if (input.uploadedPhotoCount <= 0) {
    return { required: true, ok: false, message: "Take a photo of the affected items to finish receiving this delivery." };
  }
  if (input.uploadedPhotoCount > MAX_ISSUE_PHOTOS) {
    return { required: true, ok: false, message: `Up to ${MAX_ISSUE_PHOTOS} photos — remove one.` };
  }
  if (!input.allItemsConfirmed) {
    return { required: true, ok: false, message: "Tick to confirm every affected item is in the photo(s) to finish receiving this delivery." };
  }
  return { required: true, ok: true, message: null };
}

// ── The one email to the supplier ──────────────────────────────────────────

export type ShelfLifeEmailIssue = {
  kind: "short_shelf_life";
  productName: string;
  /** The supplier's product code (ingredients.supplier_part_number), kept
   *  exactly as stored ("70946", "A 125111"); blank/null = not printed. */
  productCode?: string | null;
  /** "20 kg", "8 packs" — already formatted. */
  quantityText: string;
  useByDate: string;
  days: number;
  /** The ingredient's agreed minimum; null when it has none (a rejection
   *  made by hand on an ingredient with no minimum set). */
  minDays: number | null;
  decision: ShelfLifeDecision;
  /** The receiver's note, when they wrote one. */
  note?: string | null;
};

/** A problem that is neither damage nor shelf life — the receiver's own
 *  words say what ("wrong product sent", "bags not sealed"). */
export type OtherEmailIssue = {
  kind: "other";
  productName: string;
  productCode?: string | null;
  quantityText: string;
  note: string | null;
  disposition: DamageDisposition;
};

export type DamagedEmailIssue = {
  kind: "damaged";
  productName: string;
  productCode?: string | null;
  quantityText: string;
  note: string | null;
  disposition: DamageDisposition;
};

export type DeliveryEmailIssue = ShelfLifeEmailIssue | DamagedEmailIssue | OtherEmailIssue;

/** Under the minimum the supplier agreed — as opposed to a date that is
 *  within it (or has no minimum) but too short for us to use. */
function belowAgreedMinimum(i: ShelfLifeEmailIssue): boolean {
  return i.minDays != null && i.days < i.minDays;
}

export interface DeliveryIssueEmailInput {
  supplierName: string;
  /** Our account number with the supplier (suppliers.account_number);
   *  blank/null = the line is left out. */
  accountNumber?: string | null;
  recipientName?: string | null;
  /** Our order number (the purchase order id). */
  orderNumber: number | string;
  deliveryDate: string;
  issues: DeliveryEmailIssue[];
  photoCount: number;
  receivedByName?: string | null;
}

export interface DeliveryIssueEmail {
  subject: string;
  text: string;
  html: string;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function firstName(name: string | null | undefined): string | null {
  const n = name?.trim();
  if (!n) return null;
  return n.split(/\s+/)[0] ?? null;
}

function daysPhrase(n: number): string {
  return `${n} ${n === 1 ? "day" : "days"}`;
}

/** A stored code or account number, trimmed; blank/null → null, so it is
 *  left out rather than printed as "null". */
export function cleanCode(v: string | null | undefined): string | null {
  const t = typeof v === "string" ? v.trim() : "";
  return t ? t : null;
}

/** One issue as a heading + fact rows. The product code (when there is one)
 *  comes first, so the account manager can find the line straight away. */
function issueBlock(i: DeliveryEmailIssue): { heading: string; facts: Array<[string, string]> } {
  const code = cleanCode(i.productCode);
  const codeFacts: Array<[string, string]> = code ? [["Product code", code]] : [];
  if (i.kind === "short_shelf_life") {
    const facts: Array<[string, string]> = [
      ...codeFacts,
      ["Quantity", i.quantityText],
      ["Use-by date received", longDayLabel(i.useByDate)],
      ["Shelf life on arrival", shelfLifePhrase(i.days)],
    ];
    if (i.minDays != null) facts.push(["Minimum shelf life agreed", daysPhrase(i.minDays)]);
    if (i.note?.trim()) facts.push(["Note", i.note.trim()]);
    facts.push(["What we did", i.decision === "accepted" ? "Accepted (to be used or frozen before the use-by date)" : "Rejected — not received into our stock"]);
    return { heading: `${i.productName} — short shelf life`, facts };
  }
  if (i.kind === "other") {
    const facts: Array<[string, string]> = [...codeFacts, ["Quantity", i.quantityText]];
    if (i.note?.trim()) facts.push(["What was wrong", i.note.trim()]);
    facts.push(["What we did", i.disposition === "kept" ? "Kept (we'll use what we can)" : "Rejected — not received into our stock"]);
    return { heading: `${i.productName} — ${i.disposition === "kept" ? "problem on delivery" : "rejected on delivery"}`, facts };
  }
  const facts: Array<[string, string]> = [...codeFacts, ["Quantity damaged", i.quantityText]];
  if (i.note?.trim()) facts.push(["Damage", i.note.trim()]);
  facts.push(["What we did", i.disposition === "kept" ? "Kept (we'll use what we can)" : "Rejected — not received into our stock"]);
  return { heading: `${i.productName} — damaged / broken`, facts };
}

/** "Photo attached showing all 8 packs and their use-by dates." */
export function photoSentenceFor(issues: DeliveryEmailIssue[], photoCount: number): string {
  const sl = issues.filter(i => i.kind === "short_shelf_life");
  const dm = issues.filter(i => i.kind === "damaged");
  const other = issues.filter(i => i.kind === "other");
  // One mention per product — except two short-dated lots of one product
  // (some rejected, the rest accepted), which are both in the photo.
  const items = joinAnd(issues
    .filter((i, idx) => issues.findIndex(j => j.productName === i.productName
      && (i.kind !== "short_shelf_life" || j.kind !== "short_shelf_life" || j.quantityText === i.quantityText)) === idx)
    .map(i => (i.quantityText ? `${i.quantityText} of ${i.productName}` : i.productName)));
  const showing = joinAnd([sl.length ? "their use-by dates" : "", dm.length ? "the damage" : "", other.length ? "what was wrong" : ""].filter(Boolean));
  const head = photoCount === 1 ? "Photo attached" : `${photoCount} photos attached`;
  return `${head} showing all ${items} and ${showing}.`;
}

/** Plain, polite, factual: what arrived, what was wrong with each item, what
 *  we did about it — with the photos attached. From The Calzone Kitchen. */
export function deliveryIssueReportEmail(r: DeliveryIssueEmailInput): DeliveryIssueEmail {
  const greeting = firstName(r.recipientName) ? `Dear ${firstName(r.recipientName)},` : "Hello,";
  const day = shortDayLabel(r.deliveryDate);
  const kinds = new Set(r.issues.map(i => i.kind));
  const label = kinds.size > 1
    ? "Problems with our delivery"
    : kinds.has("damaged") ? "Damaged on delivery"
    : kinds.has("other") ? (r.issues.every(i => i.kind === "other" && i.disposition === "rejected") ? "Rejected on delivery" : "Problem with our delivery")
    : "Short shelf life on delivery";
  // The subject names the product only when there's one — and then its code.
  const onlyCode = r.issues.length === 1 ? cleanCode(r.issues[0]!.productCode) : null;
  const subject = r.issues.length === 1
    ? `${label} — ${r.issues[0]!.productName}${onlyCode ? ` (code ${onlyCode})` : ""} — ${day} (our order #${r.orderNumber})`
    : `${label} — ${r.issues.length} items — ${day} (our order #${r.orderNumber})`;

  const shelfLifeIssues = r.issues.filter((i): i is ShelfLifeEmailIssue => i.kind === "short_shelf_life");
  // "Than agreed" only when every short-dated item really is under its
  // agreed minimum; otherwise the date is simply too short for us to use.
  const allBelowMinimum = shelfLifeIssues.length > 0 && shelfLifeIssues.every(belowAgreedMinimum);
  const anyRejected = r.issues.some(i => (i.kind === "short_shelf_life" ? i.decision === "rejected" : i.disposition === "rejected"));
  const one = r.issues.length === 1;
  const what = kinds.has("other")
    ? (one ? "there was a problem with an item" : "there were problems with some items")
    : kinds.size > 1
    ? "some items arrived short-dated or damaged"
    : kinds.has("damaged") ? (one ? "an item arrived damaged" : "some items arrived damaged")
    : allBelowMinimum
    ? (one ? "an item arrived with less shelf life than agreed" : "some items arrived with less shelf life than agreed")
    : (one ? "an item arrived with too little shelf life for us to use" : "some items arrived with too little shelf life for us to use");
  const intro = `Our delivery on ${longDayLabel(r.deliveryDate)} (our order #${r.orderNumber}) had a problem: ${what}.`;
  const photo = r.photoCount > 0 ? photoSentenceFor(r.issues, r.photoCount) : "No photo could be attached.";
  const shelfLifeInFuture = allBelowMinimum ? "meet the agreed minimum shelf life" : "arrive with a longer shelf life";
  const ask = kinds.has("other") || (kinds.has("damaged") && !kinds.has("short_shelf_life"))
    ? "Please could you look into this and let us know what will be done about it — a credit or replacement for anything we've rejected."
    : kinds.has("damaged")
    ? `Please could you look into this, let us know what will be done about it, and make sure future deliveries arrive undamaged and ${shelfLifeInFuture}.`
    : anyRejected
    ? `Please could you look into this and let us know what will be done about it — a credit or replacement for what we've rejected — and make sure future deliveries ${shelfLifeInFuture}.`
    : `Please could you look into this and let us know what will be done to make sure future deliveries ${shelfLifeInFuture}.`;
  const signOff = ["Kind regards,", "The Calzone Kitchen"];
  const blocks = r.issues.map(issueBlock);
  const accountNumber = cleanCode(r.accountNumber);
  const general: Array<[string, string]> = [
    ...(accountNumber ? [["Account number", accountNumber] as [string, string]] : []),
    ["Supplier", r.supplierName],
    ["Our order number", `#${r.orderNumber}`],
    ["Delivery date", longDayLabel(r.deliveryDate)],
  ];
  if (r.receivedByName?.trim()) general.push(["Checked in by", r.receivedByName.trim()]);

  const text = [
    greeting,
    "",
    intro,
    "",
    ...general.map(([k, v]) => `${k}: ${v}`),
    "",
    ...blocks.flatMap(b => [b.heading, ...b.facts.map(([k, v]) => `  ${k}: ${v}`), ""]),
    photo,
    "",
    ask,
    "",
    ...signOff,
    "",
    "(This report was sent automatically from our goods-in check.)",
  ].join("\n");

  const row = ([k, v]: [string, string]) =>
    `<tr><td style="padding:4px 12px 4px 0;color:#555;vertical-align:top;">${escapeHtml(k)}</td><td style="padding:4px 0;font-weight:600;">${escapeHtml(v)}</td></tr>`;
  const html = `<!DOCTYPE html>
<html>
<body style="font-family: sans-serif; max-width: 600px; margin: 24px auto; color: #222; line-height: 1.45;">
  <p>${escapeHtml(greeting)}</p>
  <p>${escapeHtml(intro)}</p>
  <table style="border-collapse:collapse;margin:12px 0;">${general.map(row).join("")}</table>
  ${blocks.map(b => `<h3 style="margin:16px 0 4px;font-size:16px;">${escapeHtml(b.heading)}</h3>
  <table style="border-collapse:collapse;margin:0 0 8px;">${b.facts.map(row).join("")}</table>`).join("\n  ")}
  <p><strong>${escapeHtml(photo)}</strong></p>
  <p>${escapeHtml(ask)}</p>
  <p>${signOff.map(escapeHtml).join("<br>")}</p>
  <p style="color:#888;font-size:12px;">This report was sent automatically from our goods-in check.</p>
</body>
</html>`;

  return { subject, text, html };
}

// ── What the receiver is told ──────────────────────────────────────────────

export type IssueEmailStatus = "pending" | "sent" | "failed" | "no_address" | "skipped";

/** The server's answer for one save: what was reported and whether it went. */
export interface DeliveryIssueOutcome {
  supplierName: string;
  recipientName: string | null;
  /** The issues reported by THIS save (empty = nothing new). */
  reported: Array<{ lineId: number; kind: DeliveryIssueKind; ingredientName: string }>;
  /** Issues already reported on an earlier save, not re-sent. */
  alreadyReported: number;
  /** Null when nothing new was reported. */
  emailStatus: IssueEmailStatus | null;
  emailError: string | null;
  photoCount: number;
}

/** "Emailed James Clarke at Brakes with 2 photos about the Diced Chicken and
 *  the Eggs" — or what went wrong, so someone else can tell them. */
export function issueEmailToldText(o: DeliveryIssueOutcome): { ok: boolean; text: string } | null {
  if (!o.reported.length || !o.emailStatus) return null;
  const at = o.supplierName || "the supplier";
  const who = o.recipientName?.trim() ? `${o.recipientName.trim()} at ${at}` : at;
  const names = [...new Set(o.reported.map(r => r.ingredientName))];
  const about = `the ${joinAnd(names)}`;
  const photos = o.photoCount === 1 ? " with the photo" : o.photoCount > 1 ? ` with ${o.photoCount} photos` : "";
  switch (o.emailStatus) {
    case "sent":
      return { ok: true, text: `Emailed ${who}${photos} about ${about}.` };
    case "no_address":
      return { ok: false, text: `${at} have no account manager email set, so they weren't told about ${about}. Add it on the supplier's record and tell a manager.` };
    case "skipped":
      return { ok: false, text: `Email to ${at} not sent — this copy of the app doesn't send emails. The report on ${about} is recorded.` };
    default:
      return { ok: false, text: `Couldn't email ${who} about ${about}${o.emailError ? ` (${o.emailError})` : ""}. The report is recorded — tell a manager so they can let ${at} know.` };
  }
}

/** One recorded issue's email status in words — the reopened delivery. */
export function issueEmailStatusText(r: {
  emailStatus: string; emailError: string | null; emailedToName: string | null;
}, supplierName: string): { ok: boolean; text: string } {
  const who = r.emailedToName ? `${r.emailedToName} at ${supplierName}` : supplierName;
  switch (r.emailStatus) {
    case "sent": return { ok: true, text: `Emailed ${who}.` };
    case "no_address": return { ok: false, text: `Email not sent — ${supplierName} has no account manager email set.` };
    case "skipped": return { ok: false, text: "Email not sent — this copy of the app doesn't send emails." };
    case "pending": return { ok: false, text: "Email still being sent (or the send was interrupted)." };
    default: return { ok: false, text: `Email failed${r.emailError ? `: ${r.emailError}` : ""}. Tell ${supplierName} directly.` };
  }
}
