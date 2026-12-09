/**
 * Bulk order changes — find upcoming orders by postcode, product or delivery
 * day, and move their delivery date together with one email (Graeme,
 * 9 Dec 2026: an APC depot swamped after Black Friday said "don't send
 * perishable goods to this postcode"). Objective C. Pure, tested alongside;
 * the Shopify reads and writes are services/bulk-order-changes.ts.
 *
 * The move itself is NOT here: every order goes through the one delivery-date
 * move the reschedule pop-up uses (services/order-delivery-move.ts —
 * rescheduleTags + withDeliveryDate + one Shopify write). This file is the
 * search and the editable email.
 */
import { friendlyDate, plainEmailHtml } from "./order-reschedule";
import { withChooseDayButton } from "./apc-issue-emails";
import { zapietDeliveryDate } from "./dispatch-cutoff-rules";

const DATE_TAG = /^\d{4}-\d{2}-\d{2}$/;

/** The order's delivery date: its date tag (what decides what goes out),
 *  else Zapiet's Delivery-Date when it hasn't been tagged yet. */
export function orderDeliveryDate(
  tags: string | null | undefined,
  noteAttributes: ReadonlyArray<{ name: string; value: string }> | null | undefined,
): { date: string | null; source: "tag" | "checkout" | null } {
  const tag = (tags ?? "").split(",").map(t => t.trim()).filter(t => DATE_TAG.test(t)).sort()[0];
  if (tag) return { date: tag, source: "tag" };
  const z = zapietDeliveryDate(noteAttributes as never);
  return z ? { date: z, source: "checkout" } : { date: null, source: null };
}

const compact = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** A UK postcode's outward code ("SS1" of "SS1 2AB"); the whole thing when it is too short to split. */
export function outwardCode(postcode: string | null | undefined): string {
  const c = compact(postcode ?? "");
  return c.length >= 5 ? c.slice(0, -3) : c;
}

/**
 * Does a postcode match what was typed? Matches on postcode boundaries, so
 * "S" is Sheffield only (not SS, SA…) and "LU7" is not LU70:
 *   - letters only ("SS")            → the postcode AREA is exactly that
 *   - a district ("LU7", "SW1")      → the outward code is that, or that plus a letter (SW1A)
 *   - longer ("LU7 1", "LU7 1AB")    → the postcode starts with it
 */
export function postcodeMatches(postcode: string | null | undefined, typed: string): boolean {
  const q = compact(typed);
  if (!q) return true;
  const full = compact(postcode ?? "");
  if (!full) return false;
  const outward = outwardCode(postcode);
  if (/^[A-Z]+$/.test(q)) return (/^[A-Z]+/.exec(outward)?.[0] ?? "") === q;
  if (q.length > outward.length) return full.startsWith(q);
  if (outward === q) return true;
  return outward.startsWith(q) && /^[A-Z]$/.test(outward.slice(q.length));
}

/** "LU7, SS" → ["LU7", "SS"]: several areas in one search, split on commas. */
export function postcodeTerms(typed: string | null | undefined): string[] {
  return [...new Set((typed ?? "").split(/[,;\n]+/).map(compact).filter(Boolean))];
}

export interface BulkOrderLine { title: string; quantity: number }

/** One upcoming order, as the search shows it. */
export interface BulkOrderRow {
  id: number;
  name: string;
  customerName: string;
  hasEmail: boolean;
  postcode: string | null;
  town: string | null;
  /** When the order was placed (ISO). */
  orderedAt: string;
  /** The London day it was placed, YYYY-MM-DD. */
  orderedDay: string;
  tags: string[];
  /** A subscription order (new or renewal), by Shopify's subscription tags. */
  subscription: boolean;
  deliveryDate: string | null;
  /** tag = tagged for that day; checkout = booked at checkout, not tagged yet. */
  dateSource: "tag" | "checkout" | null;
  lines: BulkOrderLine[];
  /** Subscription renewals held for later carry "waiting". */
  waiting: boolean;
  /** Products made to order for this date — why the tool won't move it. */
  lockedReason: string | null;
  adminUrl: string;
}

export interface BulkOrderSearch {
  postcode?: string | null;
  product?: string | null;
  /** A Shopify tag on the order (exact, any case). Several, comma-separated = has ALL of them. */
  tag?: string | null;
  /** only = subscription orders; exclude = everything else. */
  subscription?: "only" | "exclude" | null;
  /** Delivery date range, YYYY-MM-DD, inclusive. */
  from?: string | null;
  to?: string | null;
  /** Order (placed) date range, YYYY-MM-DD, inclusive. */
  orderedFrom?: string | null;
  orderedTo?: string | null;
  /** ordered = by when it was placed (the default); delivery = by delivery date; postcode = A to Z. */
  sort?: "ordered" | "delivery" | "postcode" | null;
  /** Which way. Left out: newest order first, soonest delivery first, postcode A to Z. */
  dir?: "asc" | "desc" | null;
}

const tagTerms = (typed: string | null | undefined) => (typed ?? "").split(",").map(t => t.trim().toLowerCase()).filter(Boolean);

/** True when no filter is set — the list is then simply the recent orders. */
export function isEmptySearch(s: BulkOrderSearch): boolean {
  return postcodeTerms(s.postcode).length === 0 && !(s.product ?? "").trim() && tagTerms(s.tag).length === 0
    && !s.subscription && !s.from && !s.to && !s.orderedFrom && !s.orderedTo;
}

/**
 * The orders that pass every filter set (filters combine with AND). Newest
 * order first by default, like Numbers → Every order; or soonest delivery
 * first, undated last.
 */
export function searchOrders(rows: readonly BulkOrderRow[], s: BulkOrderSearch): BulkOrderRow[] {
  const terms = postcodeTerms(s.postcode);
  const words = (s.product ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const tags = tagTerms(s.tag);
  const byOrder = (a: BulkOrderRow, b: BulkOrderRow) => b.orderedAt.localeCompare(a.orderedAt) || b.name.localeCompare(a.name, undefined, { numeric: true });
  const out = rows
    .filter(r => terms.length === 0 || terms.some(t => postcodeMatches(r.postcode, t)))
    .filter(r => words.length === 0 || r.lines.some(l => words.every(w => l.title.toLowerCase().includes(w))))
    .filter(r => tags.length === 0 || tags.every(t => r.tags.some(x => x.toLowerCase() === t)))
    .filter(r => !s.subscription || (s.subscription === "only") === r.subscription)
    .filter(r => (!s.from && !s.to) || (r.deliveryDate != null && (!s.from || r.deliveryDate >= s.from) && (!s.to || r.deliveryDate <= s.to)))
    .filter(r => (!s.orderedFrom || r.orderedDay >= s.orderedFrom) && (!s.orderedTo || r.orderedDay <= s.orderedTo));
  // Undated orders and orders with no postcode go last, whichever way it is sorted.
  const flip = (s.dir ?? (s.sort === "delivery" || s.sort === "postcode" ? "asc" : "desc")) === "desc" ? -1 : 1;
  const lastIfMissing = (x: string | null, y: string | null, cmp: (x: string, y: string) => number) =>
    x == null || y == null ? (x == null ? 1 : 0) - (y == null ? 1 : 0) : flip * cmp(x, y);
  if (s.sort === "delivery") {
    return out.sort((a, b) => lastIfMissing(a.deliveryDate, b.deliveryDate, (x, y) => x.localeCompare(y)) || byOrder(a, b));
  }
  if (s.sort === "postcode") {
    const pc = (r: BulkOrderRow) => compact(r.postcode ?? "") || null;
    return out.sort((a, b) => lastIfMissing(pc(a), pc(b), (x, y) => x.localeCompare(y, undefined, { numeric: true })) || byOrder(a, b));
  }
  return out.sort((a, b) => (flip === -1 ? byOrder(a, b) : byOrder(b, a)));
}

/** "postcode SS · product pie · delivery 10 Dec to 12 Dec" — kept with the record of what was done. */
export function searchSummary(s: BulkOrderSearch): string {
  const parts: string[] = [];
  const terms = postcodeTerms(s.postcode);
  if (terms.length) parts.push(`postcode ${terms.join(", ")}`);
  if ((s.product ?? "").trim()) parts.push(`product "${s.product!.trim()}"`);
  if (tagTerms(s.tag).length) parts.push(`tag ${tagTerms(s.tag).join(" + ")}`);
  if (s.subscription) parts.push(s.subscription === "only" ? "subscription orders" : "not subscription orders");
  if (s.from && s.to) parts.push(s.from === s.to ? `delivery ${s.from}` : `delivery ${s.from} to ${s.to}`);
  else if (s.from) parts.push(`delivery from ${s.from}`);
  else if (s.to) parts.push(`delivery up to ${s.to}`);
  if (s.orderedFrom && s.orderedTo) parts.push(s.orderedFrom === s.orderedTo ? `ordered ${s.orderedFrom}` : `ordered ${s.orderedFrom} to ${s.orderedTo}`);
  else if (s.orderedFrom) parts.push(`ordered from ${s.orderedFrom}`);
  else if (s.orderedTo) parts.push(`ordered up to ${s.orderedTo}`);
  return parts.join(" · ") || "all recent orders";
}

// ── The editable email ──────────────────────────────────────────────────────

/** The words that are swapped per customer. */
export const PLACEHOLDERS = ["{first_name}", "{order_number}", "{old_date}", "{new_date}", "{link}", "{sender_name}"] as const;

export const DEFAULT_SUBJECT = "Your Calzone Kitchen order {order_number} — new delivery date";

/** The starting words; the sender edits them for each run. */
export const DEFAULT_BODY = `Hi {first_name}

I'm sorry to let you know that we've had to change the delivery date of your order {order_number}. It was due on {old_date} and is now booked for {new_date}.

If {new_date} suits you, you don't need to do anything.

If you'd prefer a different day, you can choose one here — it only takes a minute:

{link}

Sorry for the change, and thank you for choosing The Calzone Kitchen.

Kind regards
{sender_name}`;

export type BulkAction = "reschedule" | "email_only";

/** Email only (Graeme, 9 Dec 2026: "not take any action but email the
 *  customers ... a general message"): nothing on the order changes. The
 *  words start nearly empty because every one of these is different. */
export const EMAIL_ONLY_SUBJECT = "About your Calzone Kitchen order {order_number}";
export const EMAIL_ONLY_BODY = `Hi {first_name}

I'm getting in touch about your order {order_number}, due for delivery on {old_date}.

[Write your message here]

Kind regards
{sender_name}`;

/** Used in place of the link's paragraph when no link could be made. */
export const NO_LINK_LINE = "Just reply to this email with the day you'd like and we'll move it for you.";

/** Anything in {braces} that isn't one of ours — almost always a typo that would reach the customer. */
export function unknownPlaceholders(text: string): string[] {
  const known = new Set<string>(PLACEHOLDERS);
  return [...new Set(text.match(/\{[^{}\n]*\}/g) ?? [])].filter(p => !known.has(p));
}

/** Why these words can't be sent (empty = fine). */
export function emailProblems(subject: string, body: string, action: BulkAction = "reschedule"): string[] {
  const out: string[] = [];
  if (/\[write your message here\]/i.test(body)) out.push("Replace [Write your message here] with your message.");
  if (action === "email_only" && (subject.includes("{new_date}") || body.includes("{new_date}"))) out.push("{new_date} can't be used in an email-only message — no date is being changed.");
  if (!subject.trim()) out.push("The email needs a subject.");
  if (body.trim().length < 20) out.push("The email needs a message.");
  const unknown = [...unknownPlaceholders(subject), ...unknownPlaceholders(body)];
  if (unknown.length) out.push(`${unknown.join(", ")} isn't one of the words that get filled in — use ${PLACEHOLDERS.join(", ")}.`);
  if (subject.includes("{link}")) out.push("The link can't go in the subject.");
  return out;
}

export interface EmailValues {
  firstName: string;
  orderName: string;
  oldDate: string | null;
  /** Null for an email only (no date is changing). */
  newDate: string | null;
  senderName: string;
  link: string | null;
  /** False for an email only: the link goes in only where the words ask for it. */
  addLinkIfMissing?: boolean;
}

export interface RenderedEmail { subject: string; body: string; html: string; withLink: boolean }

/**
 * The email for one customer. The link always goes: where the words have no
 * {link}, it is added as its own paragraph before the sign-off's place (the
 * end). With no link to give, a paragraph that is only {link} becomes "just
 * reply"; a {link} inside a sentence is dropped.
 */
export function renderEmail(subject: string, body: string, v: EmailValues): RenderedEmail {
  const fill = (s: string) => s
    .replaceAll("{first_name}", v.firstName)
    .replaceAll("{order_number}", v.orderName)
    .replaceAll("{old_date}", v.oldDate ? friendlyDate(v.oldDate) : "its original date")
    .replaceAll("{new_date}", v.newDate ? friendlyDate(v.newDate) : "")
    .replaceAll("{sender_name}", v.senderName);
  let text = body.replace(/\r\n/g, "\n").trim();
  if (v.link) {
    if (!text.includes("{link}") && v.addLinkIfMissing !== false) text = `${text}\n\nYou can choose a different delivery day here:\n\n{link}`;
  } else {
    text = text.split(/\n\n+/).map(p => (p.trim() === "{link}" ? NO_LINK_LINE : p.replaceAll("{link}", "").replace(/[ \t]+$/gm, ""))).join("\n\n");
  }
  // A link that sits in its own paragraph becomes the green button in the HTML.
  const paragraphs = fill(text).split(/\n\n+/).map(p => (v.link && p.trim() === "{link}" ? v.link : p.replaceAll("{link}", v.link ?? "")));
  const out = paragraphs.join("\n\n");
  return {
    subject: fill(subject).replaceAll("{link}", "").replace(/\s+/g, " ").trim(),
    body: out,
    html: withChooseDayButton(plainEmailHtml(out), v.link),
    withLink: !!v.link && out.includes(v.link),
  };
}

// ── Whether one order can go ────────────────────────────────────────────────

export interface MoveCheckInput {
  /** The date the screen showed when it was ticked. */
  shownDate: string | null;
  /** The order's date read from Shopify just now. */
  currentDate: string | null;
  /** Null for an email only. */
  toDate: string | null;
  lockedReason: string | null;
  fulfilled: boolean;
  cancelled: boolean;
  /** Email only: nothing moves, so only "can it be emailed" matters. */
  action?: BulkAction;
  hasEmail?: boolean;
}

/** Why this order is left alone (null = move it). Checked again at send time, from Shopify. */
export function skipReason(i: MoveCheckInput): string | null {
  if (i.cancelled) return "Cancelled since the search.";
  if (i.fulfilled) return "Already sent.";
  if (i.action === "email_only") return i.hasEmail === false ? "No email address on the order." : null;
  if (i.toDate == null) return "No new delivery date was chosen.";
  if (i.lockedReason) return i.lockedReason;
  if (i.currentDate == null) return "Has no delivery date now — set one from the dashboard.";
  if (i.currentDate === i.toDate) return `Already booked for ${friendlyDate(i.toDate)}.`;
  if (i.shownDate != null && i.currentDate !== i.shownDate) return `Its delivery date changed to ${friendlyDate(i.currentDate)} since the search — search again.`;
  return null;
}
