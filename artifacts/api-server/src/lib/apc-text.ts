/**
 * Text APC will accept on a booking (Graeme, 10 Dec 2026). Objective F.
 *
 * APC refuses a booking outright when a text field holds a character it
 * does not allow, and the packer is left to work out which one:
 *
 *   #142224 — "CREATION FAILED — Delivery City: Allowed only A-Z 0-9 & : !
 *             # £ $ ' ( ) * + , - . / ; < = > @ [ ] _ { } Space"
 *             (an apostrophe typed on a phone, which is a curly one);
 *   #140918 — "WRONG XML STRING": the order note, sent as the delivery
 *             instruction, ended in an emoji.
 *
 * Both were fixed by hand in Shopify and booked again. "I'd like you to
 * automate that fix … remove any apostrophes because they shouldn't be
 * allowed in delivery addresses." So every text field is cleaned as the
 * booking is built — the order in Shopify is not touched:
 *
 *   - accents come off the letter (é → e), curly quotes and long dashes
 *     become plain ones;
 *   - anything APC does not list as allowed (emoji, other symbols, other
 *     alphabets) becomes a space;
 *   - in ADDRESS fields apostrophes are removed altogether ("St Mary's
 *     Road" → "St Marys Road"); names keep a plain one (O'Brien has always
 *     booked).
 *
 * Pure: no database, no network. Used by services/apc.ts.
 */

/** APC's own list, from its refusal — minus < and >, which mean nothing in
 *  an address and are the two characters most likely to upset its XML. */
const NOT_ALLOWED = /[^A-Za-z0-9 &:!#£$'()*+,\-./;=@[\]_{}]/g;

const SINGLE_QUOTES = /[‘’‚‛′ʼʹ`´]/g;
const DOUBLE_QUOTES = /[“”„‟″«»"]/g;
const DASHES = /[‐‑‒–—―−]/g;

export interface ApcTextOptions {
  /** Address lines, town and county: no apostrophes at all. */
  address?: boolean;
}

/** The text as APC will take it. Never throws; empty in, empty out. */
export function apcText(value: string | null | undefined, opts: ApcTextOptions = {}): string {
  let s = String(value ?? "");
  // Quotes first: a stand-alone acute accent used as an apostrophe would
  // otherwise be split into a space and a mark by the next step.
  s = s.replace(SINGLE_QUOTES, "'");
  // An accented letter becomes the letter plus a combining mark, which is
  // then dropped. The pound sign has no such form, so it survives.
  s = s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  s = s
    .replace(DOUBLE_QUOTES, " ")
    .replace(DASHES, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u00DF/g, "ss").replace(/[\u00E6\u00C6]/g, "ae").replace(/[\u00F8\u00D8]/g, "o").replace(/[\u0153\u0152]/g, "oe");
  s = s.replace(NOT_ALLOWED, " ");
  if (opts.address) s = s.replace(/'/g, "");
  return s.replace(/\s+/g, " ").trim();
}

/** Address lines, town, county. */
export function apcAddressText(value: string | null | undefined): string {
  return apcText(value, { address: true });
}

/** Whether the clean-up changed a field (spacing aside), for the server
 *  log: null when the text went through as typed. Only the field's name
 *  comes back — a customer's address does not belong in a log line. */
export function apcTextChange(field: string, value: string | null | undefined, cleaned: string): { field: string } | null {
  const typed = String(value ?? "").replace(/\s+/g, " ").trim();
  return typed === cleaned ? null : { field };
}
