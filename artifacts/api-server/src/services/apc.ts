// Hypaship APC API v3 integration.
// Auth: Basic auth via `remote-user` header — base64(email:password).
// No token refresh needed — credentials are sent on every request.
//
// Training environment uses separate credentials: APC_TRAINING_USERNAME / APC_TRAINING_PASSWORD.
// If those are not set, production credentials are attempted but will likely fail on the
// training server (which rejects production accounts with a 419 Authentication Error).

import { explainAddressLoss, type AddressLoss } from "../lib/apc-address-loss";
import { apcAddressText, apcText, apcTextChange } from "../lib/apc-text";
import { buildCancelRequest, interpretCancelReply } from "../lib/apc-cancel";

const APC_API_BASE = process.env.APC_API_BASE ?? "https://apc.hypaship.com/api/3.0";
const APC_TRAINING_BASE = "https://apc-training.hypaship.com/api/3.0";
const APC_ACCOUNT_NUMBER = process.env.APC_ACCOUNT_NUMBER ?? "";
const APC_USERNAME = process.env.APC_USERNAME ?? "";
const APC_PASSWORD = process.env.APC_PASSWORD ?? "";
const APC_TRAINING_USERNAME = process.env.APC_TRAINING_USERNAME ?? "";
const APC_TRAINING_PASSWORD = process.env.APC_TRAINING_PASSWORD ?? "";
// Collection (pickup) contact details, sent explicitly on every order.
// 2026-09-11: APC started rejecting bookings with "Collection PhoneNumber:
// Please enter a phone number" — the account-default inheritance that had
// covered this since day one stopped being enough, killing all 118 of the
// day's bookings at once. Optional extras cover the case where APC demands
// the rest of the collection address explicitly too.
const APC_COLLECTION_PHONE = process.env.APC_COLLECTION_PHONE ?? "";
const APC_COLLECTION_COMPANY = process.env.APC_COLLECTION_COMPANY ?? "";
const APC_COLLECTION_ADDRESS1 = process.env.APC_COLLECTION_ADDRESS1 ?? "";
const APC_COLLECTION_ADDRESS2 = process.env.APC_COLLECTION_ADDRESS2 ?? "";
const APC_COLLECTION_CITY = process.env.APC_COLLECTION_CITY ?? "";
const APC_COLLECTION_POSTCODE = process.env.APC_COLLECTION_POSTCODE ?? "";

/** The Collection block for order payloads — only present when a phone is
 *  configured, and only carrying the fields that are set, so behaviour is
 *  byte-identical to before until APC_COLLECTION_PHONE exists. */
function collectionBlock(): Record<string, unknown> {
  if (!APC_COLLECTION_PHONE) return {};
  return {
    Collection: {
      ...(APC_COLLECTION_COMPANY ? { CompanyName: APC_COLLECTION_COMPANY.slice(0, 35) } : {}),
      ...(APC_COLLECTION_ADDRESS1 ? { AddressLine1: APC_COLLECTION_ADDRESS1 } : {}),
      ...(APC_COLLECTION_ADDRESS2 ? { AddressLine2: APC_COLLECTION_ADDRESS2 } : {}),
      ...(APC_COLLECTION_CITY ? { City: APC_COLLECTION_CITY } : {}),
      ...(APC_COLLECTION_POSTCODE ? { PostalCode: APC_COLLECTION_POSTCODE } : {}),
      // Always present once the block exists: the new Hypaship validator
      // walked straight from PhoneNumber to "Collection CountryCode: ERROR
      // COUNTRY CODE" (2026-09-11, second wave of the same outage).
      CountryCode: "GB",
      Contact: {
        ...(APC_COLLECTION_COMPANY ? { PersonName: APC_COLLECTION_COMPANY.slice(0, 35) } : {}),
        PhoneNumber: APC_COLLECTION_PHONE,
      },
    },
  };
}

function isConfigured(): boolean {
  return !!(APC_USERNAME && APC_PASSWORD && APC_ACCOUNT_NUMBER);
}

function isTrainingConfigured(): boolean {
  return !!(APC_TRAINING_USERNAME && APC_TRAINING_PASSWORD && APC_ACCOUNT_NUMBER);
}

function basicAuthHeader(apiBase?: string): string {
  const isTraining = apiBase?.startsWith(APC_TRAINING_BASE);
  const user = isTraining && APC_TRAINING_USERNAME ? APC_TRAINING_USERNAME : APC_USERNAME;
  const pass = isTraining && APC_TRAINING_PASSWORD ? APC_TRAINING_PASSWORD : APC_PASSWORD;
  const encoded = Buffer.from(`${user}:${pass}`).toString("base64");
  return `Basic ${encoded}`;
}

export function trainingCredentialsConfigured(): boolean {
  return isTrainingConfigured();
}

function todayDDMMYYYY(date?: Date): string {
  const d = date ?? new Date();
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

export interface ApcShipmentRequest {
  serviceCode: string;
  companyName?: string;
  recipient: {
    name: string;
    address1: string;
    address2?: string;
    city: string;
    postcode: string;
    country?: string;
    phone?: string;
    email?: string;
  };
  parcels: Array<{
    weight: number;
    length?: number;
    width?: number;
    height?: number;
  }>;
  reference?: string;
  specialInstructions?: string;
  collectionDate?: Date;
  apiBase?: string;
  /** Skip fetching the label PDF after booking. The fetch retries for up to
   *  ~12s when APC hasn't rendered the label yet, which dominates the cost of
   *  booking. Set this wherever the label isn't about to be printed — batch
   *  booking pulls each label live at print time instead. */
  skipLabel?: boolean;
}

export interface ApcShipmentResult {
  consignmentNumber: string;
  /** Empty when the caller asked to skip the label fetch — see `skipLabel`. */
  labelPdfBase64: string;
  trackingUrl?: string;
  warnings?: string[];
}

interface PlaceOrderResult {
  waybill: string;
  warnings: string[];
}

/** Something the app could not resolve confidently. These stop an address
 *  being booked blind — they surface on the packing queue for a human. */
export interface AddressReviewFlag {
  kind: "conflicting-postcode" | "town-too-long" | "truncated";
  message: string;
  /** For a shortened line: exactly what's lost, whether it matters, and a
   *  line that would fit without losing anything that does (2026-10-26). */
  loss?: AddressLoss;
}

export interface NormalisedAddress {
  address1: string;
  address2?: string;
  city: string;
  warnings: string[];
  /** Free text lifted out of an address line (delivery notes typed into
   *  address2). Callers should append it to the consignment Instructions
   *  rather than let it eat an address line. */
  instructions?: string;
  /** APC's County field, used as one more printed line for overflow — the
   *  rest of a long town ("Christchurch and Poole") or of address line 2
   *  (Graeme, 2026-10-26). Absent when nothing needed it. */
  county?: string;
  review: AddressReviewFlag[];
}

/** APC prints at most 30 characters of each address line on the label
 *  (integration guide §10.3 — the API itself takes up to 63), so lines are
 *  fitted to what PRINTS (2026-10-26; was 35, which APC accepted but the
 *  label cut short without anyone seeing). */
const ADDRESS_LINE_MAX = 30;

/** Loose UK postcode matcher — good enough to spot a postcode typed into a
 *  street line. Deliberately permissive about the inner space. */
const UK_POSTCODE_RE = /\b[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}\b/gi;

/** Components that carry no delivery information because the field they
 *  belong to is sent separately. */
const COUNTRY_COMPONENTS = new Set([
  "unitedkingdom", "greatbritain", "england", "scotland", "wales",
  "northernireland", "uk", "gb", "u k",
]);

/** Words a place name can end on ("Aston in Makerfield", "Newcastle upon
 *  Tyne", "Bourton on the Water"). Never leave a line dangling on one — that
 *  is how "Aston in Makerfield" became "Aston in". */
const CONNECTOR_WORDS = new Set([
  "in", "on", "upon", "under", "by", "le", "cum", "next", "super",
  "the", "of", "and", "at", "de", "la",
]);

/** Phrases that mean the customer typed a delivery note where an address
 *  line belongs. Kept tight on purpose: a false positive would delete part
 *  of a real address. */
const INSTRUCTION_HINTS = [
  /\bcan leave\b/i, /\bplease leave\b/i, /\bleave (it |in |with |at |by |round)/i,
  /\bif (out|no answer|nobody)\b/i, /\bsafe place\b/i, /\bknock\b/i,
  /\bring (the )?(bell|door)/i, /\bcall on arrival\b/i, /\bround the back\b/i,
];

const squash = (s: string | undefined) =>
  (s ?? "").replace(/\s+/g, " ").trim().replace(/^[,\s]+|[,\s]+$/g, "");
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const components = (line: string) => line.split(",").map(p => p.trim()).filter(Boolean);

/** Drop components that repeat an earlier one ("London, London, W3 2JH"). */
function dedupeComponents(line: string): string {
  const seen = new Set<string>();
  const kept = components(line).filter(part => {
    const k = key(part);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return kept.length > 0 ? kept.join(", ") : line;
}

/** Remove a town only when it is a SEPARATE trailing component — the line is
 *  exactly the town, or the town follows a comma or full stop. A town that
 *  merely ends the line is part of the place name ("Lower Darwen" ends with
 *  "Darwen" but is not a duplicate of it). */
function stripTrailingTown(line: string, town: string): string {
  if (!line || !town) return line;
  const l = line.trim(), t = town.trim();
  if (key(l) === key(t)) return "";
  if (!l.toLowerCase().endsWith(t.toLowerCase())) return line;
  const before = l.slice(0, l.length - t.length).trimEnd();
  if (before.endsWith(",") || before.endsWith(".")) {
    return before.replace(/[,.\s]+$/, "").trim();
  }
  return line;
}

/** Words that only dress up a town's name ("The Royal Town of Sutton
 *  Coldfield", "City of Westminster") — a part made of these plus the town is
 *  the town again. Deliberately short: anything else ("Sutton Coldfield
 *  House", "Flat 2") is never treated as a repeat. */
const TOWN_DRESSING = new Set(["the", "royal", "town", "city", "borough", "village", "of", "royalborough", "county", "metropolitan"]);

/** Is this part of a line just the town again, maybe dressed up? */
function restatesTown(part: string, town: string): boolean {
  const t = key(town);
  if (!t) return false;
  const k = key(part);
  if (k === t) return true;
  if (!k.endsWith(t)) return false;
  const words = part.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean);
  const townWords = town.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean);
  const prefix = words.slice(0, words.length - townWords.length);
  return prefix.length > 0 && prefix.every(w => TOWN_DRESSING.has(w));
}

/** Split a line to fit, preferring a real boundary over an arbitrary word
 *  gap: comma first, then full stop, then a word break that does not leave a
 *  connector word dangling. */
function splitToFit(line: string): { head: string; tail: string } {
  // Callers fit to the printed line length; see ADDRESS_LINE_MAX.
  if (line.length <= ADDRESS_LINE_MAX) return { head: line, tail: "" };

  const parts = components(line);
  if (parts.length > 1) {
    let head = "";
    let i = 0;
    for (; i < parts.length; i++) {
      const candidate = head ? `${head}, ${parts[i]}` : parts[i];
      if (candidate.length > ADDRESS_LINE_MAX) break;
      head = candidate;
    }
    if (head && i < parts.length) return { head, tail: parts.slice(i).join(", ") };
  }

  const dot = line.lastIndexOf(". ", ADDRESS_LINE_MAX);
  if (dot > 0) return { head: line.slice(0, dot + 1).trim(), tail: line.slice(dot + 2).trim() };

  // A connector binds the words on BOTH sides of it ("Aston in Makerfield"),
  // so a cut is only safe when neither the word before it nor the word after
  // it is a connector. Checking just the head would still strand "in
  // makerfield" on line 2.
  let cut = line.lastIndexOf(" ", ADDRESS_LINE_MAX);
  while (cut > 0) {
    const before = (line.slice(0, cut).trim().split(" ").pop() ?? "").toLowerCase();
    const after = (line.slice(cut + 1).trim().split(" ")[0] ?? "").toLowerCase();
    if (!CONNECTOR_WORDS.has(before) && !CONNECTOR_WORDS.has(after)) break;
    cut = line.lastIndexOf(" ", cut - 1);
  }
  if (cut > 0) return { head: line.slice(0, cut).trim(), tail: line.slice(cut + 1).trim() };

  return { head: line.slice(0, ADDRESS_LINE_MAX).trim(), tail: line.slice(ADDRESS_LINE_MAX).trim() };
}

/**
 * Reshape a Shopify address into APC's 30-character printed lines — the automated
 * version of carving an address up by hand before a CSV upload.
 *
 * Order matters: strip what is redundant BEFORE splitting, because most
 * over-long lines are only over-long because they repeat the postcode or
 * country we already send in their own fields. Removing those usually makes
 * the line fit with no split at all, which is what a human would do.
 *
 * Exported so address handling can be inspected and tested without booking
 * anything with APC — a wrong address only shows up as a failed delivery.
 */
export function normaliseAddress(
  address1: string,
  address2: string | undefined,
  city: string,
  opts: { postcode?: string; countryCode?: string } = {},
): NormalisedAddress {
  const warnings: string[] = [];
  const review: AddressReviewFlag[] = [];

  // First, only characters APC accepts (lib/apc-text.ts): no apostrophes,
  // emoji or accents in an address. Done before anything is measured or
  // split, so the lengths below are the lengths APC will see. Deliberately
  // NOT a warning: a warning sends the order to "needs a look" on the
  // booking screen, and the point is that nobody has to look (Graeme,
  // 10 Dec 2026). placeOrder logs what was changed.
  const cleanA1 = apcAddressText(address1);
  const cleanA2 = apcAddressText(address2);
  const cleanCity = apcAddressText(city);

  const originalA1 = squash(cleanA1);
  let a1 = originalA1;
  let a2 = squash(cleanA2);
  const rawCity = squash(cleanCity);
  const postcodeKey = key(opts.postcode ?? "");

  // A town too long for its line ("Bournemouth, Christchurch and Poole") is
  // split at a natural break and the rest goes on the County line, which
  // prints too — nothing lost, so nothing to flag. Only a town that can't be
  // split that way is cut short and flagged.
  let c = rawCity;
  let county: string | undefined;
  let townCut = false;
  if (c.length > ADDRESS_LINE_MAX) {
    const split = splitToFit(c);
    if (split.tail && split.head.length <= ADDRESS_LINE_MAX && split.tail.length <= ADDRESS_LINE_MAX) {
      c = split.head;
      county = split.tail;
    } else {
      c = c.slice(0, ADDRESS_LINE_MAX).trim();
      townCut = true;
      warnings.push(`City truncated from "${rawCity}" to "${c}"`);
    }
  }

  // ── 1. Lift delivery notes out of an address line ────────────────────────
  let instructions: string | undefined;
  const looksLikeNote = (s: string) =>
    s.length > ADDRESS_LINE_MAX && INSTRUCTION_HINTS.some(re => re.test(s));
  if (looksLikeNote(a2)) { instructions = a2; a2 = ""; }

  // ── 2. Remove what other fields already carry ────────────────────────────
  const stripRedundant = (line: string, label: string): string => {
    if (!line) return line;
    let out = line;

    // Postcodes: drop one that matches the order's postcode; flag one that
    // does not, because guessing between two postcodes ships to the wrong
    // address half the time.
    const found = out.match(UK_POSTCODE_RE) ?? [];
    for (const match of found) {
      if (postcodeKey && key(match) === postcodeKey) {
        out = out.replace(match, " ");
      } else if (postcodeKey) {
        review.push({
          kind: "conflicting-postcode",
          message: `${label} contains "${match}" but the order's postcode is "${opts.postcode}". Confirm which is right before booking.`,
        });
      }
    }

    out = components(out)
      .filter(part => !COUNTRY_COMPONENTS.has(key(part)))
      .join(", ");
    // A country name trailing without a comma ("… London United Kingdom").
    for (const word of ["United Kingdom", "Great Britain"]) {
      if (out.toLowerCase().endsWith(word.toLowerCase())) {
        out = out.slice(0, out.length - word.length).trim();
      }
    }

    return squash(dedupeComponents(squash(out)));
  };

  a1 = stripRedundant(a1, "Address line 1");
  a2 = stripRedundant(a2, "Address line 2");

  // ── 3. Duplicate town / duplicate line ───────────────────────────────────
  a1 = stripTrailingTown(a1, c);
  a2 = stripTrailingTown(a2, c);
  if (a2 && key(a1).includes(key(a2)) && key(a2).length > 3) a2 = "";
  if (!a1 && a2) { a1 = a2; a2 = ""; }
  if (!a1) a1 = originalA1.slice(0, ADDRESS_LINE_MAX);

  // ── 4. Fit to 30 characters, overflow cascading down (line 1 → 2 → County) ─
  const fitted = splitToFit(a1);
  a1 = fitted.head;
  if (fitted.tail) a2 = a2 ? `${fitted.tail}, ${a2}` : fitted.tail;

  // printed: what of line 2 is on the label (line 2 itself, plus anything
  // of it carried on the County line) — the rest is what was lost.
  let a2Cut: { full: string; printed?: string } | null = null;
  if (a2) {
    a2 = squash(dedupeComponents(a2));
    const a2Before = a2;
    if (a2.length > ADDRESS_LINE_MAX) {
      // First drop any part that only restates the town (it's on the town
      // line already) — "The Royal Town of Sutton Coldfield, Birmingham"
      // with town "Sutton Coldfield" is really just "Birmingham".
      // Nothing is lost, so no warning (a warning puts the order under
      // "needs a look").
      const trimmed = components(a2).filter(p => !restatesTown(p, c)).join(", ");
      if (trimmed) a2 = trimmed;
    }
    // Several comma parts that won't all go on one line ("Fruit & Vegetable
    // Market, New Covent Garden Market, Nine Elms Lane"): pack whole parts
    // onto line 2, then onto the County line when it's free — both print —
    // and only what STILL doesn't fit is lost and flagged. Before, an
    // overflow longer than one line was thrown away whole, County line
    // unused (Graeme, 9 Dec 2026: "there are three address lines we can use").
    const a2Parts = components(a2);
    if (a2.length > ADDRESS_LINE_MAX && a2Parts.length > 1 && a2Parts[0].length <= ADDRESS_LINE_MAX) {
      const take = (from: string[]): string => {
        let line = "";
        while (from.length && (line ? `${line}, ${from[0]}` : from[0]).length <= ADDRESS_LINE_MAX) {
          line = line ? `${line}, ${from.shift()}` : from.shift()!;
        }
        return line;
      };
      const rest = [...a2Parts];
      a2 = take(rest);
      let onCounty = "";
      if (!county && rest.length) {
        onCounty = take(rest);
        if (onCounty) county = onCounty;
      }
      if (rest.length) {
        warnings.push(`Address line 2 lost "${rest.join(", ")}" from "${a2Before}"`);
        a2Cut = { full: a2Before, printed: onCounty ? `${a2}, ${onCounty}` : a2 };
      }
    } else if (a2.length > ADDRESS_LINE_MAX) {
      const split = splitToFit(a2);
      // The rest of line 2 goes on the County line when it's free and fits:
      // it prints, so nothing is lost and nothing needs a look.
      if (!county && split.tail && split.head.length <= ADDRESS_LINE_MAX && split.tail.length <= ADDRESS_LINE_MAX) {
        a2 = split.head;
        county = split.tail;
      } else {
        a2 = split.head.slice(0, ADDRESS_LINE_MAX).trim();
        warnings.push(`Address line 2 truncated from "${a2Before}" to "${a2}"`);
        a2Cut = { full: a2Before };
      }
    }
  }
  // The review flags carry the label as it will print, so they're built
  // once every line is final.
  if (townCut) {
    review.push({
      kind: "town-too-long",
      message: `Town "${rawCity}" is ${rawCity.length} characters — APC allows ${ADDRESS_LINE_MAX}. Check the correct post town before booking.`,
      loss: explainAddressLoss({ field: "Town", original: rawCity, kept: c, address1: a1, address2: a2 || null, city: c, county: county ?? null, postcode: opts.postcode }),
    });
  }
  if (a2Cut) {
    const loss = explainAddressLoss({ field: "Address line 2", original: a2Cut.full, kept: a2Cut.printed ?? a2, address1: a1, address2: a2 || null, city: c, county: county ?? null, postcode: opts.postcode });
    review.push({
      kind: "truncated",
      message: `Address line 2 was too long and lost "${loss.lost || a2Cut.full.slice(a2.length).trim()}". Check the address before booking.`,
      loss,
    });
  }

  return {
    address1: a1,
    ...(a2 ? { address2: a2 } : {}),
    city: c,
    ...(county ? { county } : {}),
    warnings,
    ...(instructions ? { instructions } : {}),
    review,
  };
}

async function placeOrder(req: ApcShipmentRequest): Promise<PlaceOrderResult> {
  if (!APC_USERNAME || !APC_PASSWORD || !APC_ACCOUNT_NUMBER) {
    throw new Error("APC credentials not configured.");
  }

  const apiBase = req.apiBase ?? APC_API_BASE;
  const totalWeightKg = req.parcels.reduce((sum, p) => sum + p.weight, 0);
  const firstParcel = req.parcels[0] ?? { weight: totalWeightKg };

  // Postcode + country are passed in so the normaliser can drop them when a
  // customer has typed the whole address into the street line — they already
  // travel in their own fields.
  const addr = normaliseAddress(
    req.recipient.address1,
    req.recipient.address2,
    req.recipient.city,
    { postcode: req.recipient.postcode, countryCode: req.recipient.country },
  );

  // Anything the normaliser could not resolve confidently is a warning on the
  // booking, not a silent guess.
  for (const flag of addr.review) addr.warnings.push(flag.message);

  // Delivery notes typed into an address line belong in Instructions.
  // Cleaned BEFORE it is cut to length: an emoji is two characters to
  // JavaScript, and a cut through the middle of one is what APC answered
  // with "WRONG XML STRING" (#140918, 10 Dec 2026).
  const combinedInstructions = apcText([req.specialInstructions, addr.instructions]
    .filter(Boolean)
    .join(" "));

  const rawCompanyName = apcText(req.companyName ?? req.recipient.name);
  const personName = apcText(req.recipient.name);
  // What the clean-up changed, in the server log only — field names, not
  // the customer's details.
  const cleanedFields = [
    apcTextChange("Address line 1", req.recipient.address1, apcAddressText(req.recipient.address1)),
    apcTextChange("Address line 2", req.recipient.address2, apcAddressText(req.recipient.address2)),
    apcTextChange("Town", req.recipient.city, apcAddressText(req.recipient.city)),
    apcTextChange("Company", req.companyName ?? req.recipient.name, rawCompanyName),
    apcTextChange("Name", req.recipient.name, personName),
    apcTextChange("Instructions", [req.specialInstructions, addr.instructions].filter(Boolean).join(" "), combinedInstructions),
  ].flatMap(c => (c ? [c.field] : []));
  if (cleanedFields.length) console.log(`[APC] ${req.reference ?? "order"}: characters APC does not accept removed from ${cleanedFields.join(", ")}`);
  const companyName = rawCompanyName.slice(0, 35);
  if (rawCompanyName.length > 35) {
    addr.warnings.push(`Company name truncated from "${rawCompanyName}" to "${companyName}"`);
  }

  const payload = {
    Orders: {
      Order: {
        CollectionDate: todayDDMMYYYY(req.collectionDate),
        ReadyAt: "09:00",
        ClosedAt: "17:00",
        ...collectionBlock(),
        ProductCode: req.serviceCode,
        // Keep the "#" — the Shopify order name IS the reference everyone
        // searches Hypaship by, and stripping it produced "-131249", which
        // no one could find. APC accepts "#": the hand-raised consignments
        // uploaded from the spreadsheet have always carried it, which is why
        // reconcile-mode lookup tries the verbatim "#131249" form first.
        Reference: (req.reference ?? "").replace(/[^a-zA-Z0-9\-\.#]/g, "-").slice(0, 25),
        Delivery: {
          CompanyName: companyName,
          AddressLine1: addr.address1,
          ...(addr.address2 ? { AddressLine2: addr.address2 } : {}),
          PostalCode: req.recipient.postcode,
          City: addr.city,
          ...(addr.county ? { County: apcAddressText(addr.county) } : {}),
          CountryCode: req.recipient.country ?? "GB",
          Contact: {
            PersonName: personName.slice(0, 35),
            ...(req.recipient.phone ? { PhoneNumber: req.recipient.phone } : {}),
            ...(req.recipient.email ? { Email: req.recipient.email } : {}),
          },
          ...(combinedInstructions ? { Instructions: combinedInstructions.slice(0, 50) } : {}),
          Safeplace: "Allowed",
        },
        GoodsInfo: {
          GoodsValue: "1",
          GoodsDescription: "food",
          Fragile: "false",
        },
        ShipmentDetails: {
          NumberOfPieces: String(req.parcels.length),
          Items: {
            Item: req.parcels.length === 1
              ? {
                  Type: "PARCEL",
                  Weight: String(Math.max(0.01, firstParcel.weight).toFixed(3)),
                  Length: String(firstParcel.length ?? 0),
                  Width: String(firstParcel.width ?? 0),
                  Height: String(firstParcel.height ?? 0),
                }
              : req.parcels.map(p => ({
                  Type: "PARCEL",
                  Weight: String(Math.max(0.01, p.weight).toFixed(3)),
                  Length: String(p.length ?? 0),
                  Width: String(p.width ?? 0),
                  Height: String(p.height ?? 0),
                })),
          },
        },
      },
    },
  };

  const res = await fetch(`${apiBase}/Orders.json`, {
    method: "POST",
    headers: {
      "remote-user": basicAuthHeader(apiBase),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const text = await res.text();

  if (!res.ok) {
    let errMsg = `APC order creation failed (${res.status})`;
    try {
      const json = JSON.parse(text);
      // APC auth errors come back as top-level {"Messages": ...} without the "Orders" wrapper
      const desc = json?.Orders?.Messages?.Description
        ?? json?.Orders?.Order?.Messages?.Description
        ?? json?.Messages?.Description;
      if (desc && desc !== "SUCCESS") errMsg = desc;
    } catch {
      if (text && !text.trim().startsWith("<")) errMsg = text.slice(0, 300);
    }
    throw new Error(errMsg);
  }

  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`APC returned invalid JSON: ${text.slice(0, 200)}`);
  }

  const topCode = json?.Orders?.Messages?.Code;
  const orderCode = json?.Orders?.Order?.Messages?.Code;
  if (topCode !== "SUCCESS" || orderCode !== "SUCCESS") {
    // APC's Description can be as terse as "104 ERROR". Pull out the
    // per-field detail it ships alongside (ErrorFields), and translate the
    // known terse codes so the batch report explains itself (2026-08-26:
    // an Isle of Wight order failed with a bare "104 ERROR" — no service
    // for the postcode on the chosen product code).
    const msgs = json?.Orders?.Order?.Messages ?? json?.Orders?.Messages ?? {};
    const desc: string = msgs?.Description ?? "Unknown error";
    const rawFields = msgs?.ErrorFields?.ErrorField ?? msgs?.ErrorFields;
    const fieldList = rawFields ? (Array.isArray(rawFields) ? rawFields : [rawFields]) : [];
    const details = fieldList
      .map((f: { FieldName?: string; ErrorMessage?: string; Message?: string }) =>
        [f?.FieldName, f?.ErrorMessage ?? f?.Message].filter(Boolean).join(": "))
      .filter(Boolean)
      .join("; ");
    let explained = details ? `${desc} — ${details}` : desc;
    if (/^104\b/i.test(desc)) {
      explained += " (APC rejected the booking data — most often the service code isn't offered for this postcode/route. Check which services APC's portal offers for this address.)";
    }
    throw new Error(`APC order failed: ${explained}`);
  }

  const waybill: string = json?.Orders?.Order?.WayBill;
  if (!waybill) {
    throw new Error("APC returned no WayBill number in order response");
  }

  const warnings: string[] = [...addr.warnings];
  const orderWarnings = json?.Orders?.Order?.Warnings;
  if (orderWarnings) {
    const warnList = Array.isArray(orderWarnings) ? orderWarnings : [orderWarnings];
    for (const w of warnList) {
      const msg = typeof w === "string" ? w : w?.Description ?? w?.Message ?? JSON.stringify(w);
      if (msg) warnings.push(msg);
    }
  }
  const topWarnings = json?.Orders?.Warnings;
  if (topWarnings) {
    const warnList = Array.isArray(topWarnings) ? topWarnings : [topWarnings];
    for (const w of warnList) {
      const msg = typeof w === "string" ? w : w?.Description ?? w?.Message ?? JSON.stringify(w);
      if (msg) warnings.push(msg);
    }
  }

  return { waybill, warnings };
}

/**
 * Pull the label PDF(s) for a waybill, as base64.
 *
 * `markPrinted` defaults to FALSE (changed 2026-08-20). It used to default to
 * true, which meant APC's printed flag was set the moment the app ASKED for a
 * label — so it was set by prints that failed, and by background pre-prints of
 * orders nobody had opened. The flag effectively meant "the app touched this
 * once", and nothing in this codebase reads it.
 *
 * If a meaningful printed state is ever wanted, set it at the point a physical
 * label is confirmed in hand (the bench label scan), not on fetch.
 */
async function fetchLabel(
  waybill: string,
  apiBaseIn?: string,
  retries = 4,
  delayMs = 3000,
  markPrinted = false,
): Promise<string[]> {
  const apiBase = apiBaseIn ?? APC_API_BASE;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) {
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }

    const url = `${apiBase}/Orders/${waybill}.json?searchtype=CarrierWaybill&labelformat=PDF&labels=True&markprinted=${markPrinted ? "True" : "False"}`;

    const res = await fetch(url, {
      method: "GET",
      headers: {
        "remote-user": basicAuthHeader(apiBase),
        "Content-Type": "application/json",
      },
    });

    if (!res.ok) {
      if (attempt < retries) continue;
      const text = await res.text();
      throw new Error(`APC label fetch failed (${res.status}): ${text.slice(0, 200)}`);
    }

    let json: any;
    try {
      json = await res.json();
    } catch {
      if (attempt < retries) continue;
      throw new Error("APC label response was not valid JSON");
    }

    const item = json?.Orders?.Order?.ShipmentDetails?.Items?.Item;

    if (Array.isArray(item)) {
      const labels = item
        .map((it: any) => it?.Label?.Content as string | undefined)
        .filter((c: string | undefined): c is string => !!c);
      if (labels.length > 0) return labels;
    } else if (item?.Label?.Content) {
      return [item.Label.Content as string];
    }

    // Label not ready yet — retry
    if (attempt < retries) continue;
  }

  throw new Error("APC label was not available after multiple retries");
}

export async function createShipment(req: ApcShipmentRequest): Promise<ApcShipmentResult> {
  if (!isConfigured()) {
    throw new Error("APC credentials not configured. Set APC_USERNAME, APC_PASSWORD and APC_ACCOUNT_NUMBER environment variables.");
  }

  const apiBase = req.apiBase ?? APC_API_BASE;

  const { waybill, warnings } = await placeOrder(req);

  // Fetching the label is the SLOW half of booking: APC often isn't ready to
  // render one the instant the order is placed, so fetchLabel retries — up to
  // five attempts three seconds apart. That is fine when the label is about to
  // be printed, and pure waste when it isn't.
  //
  // Batch booking doesn't print anything; the packing screen pulls each label
  // live at print time. It was still paying that retry loop per order, which
  // is why booking 17 consignments took over five minutes (2026-08-21).
  const labels = req.skipLabel ? [] : await fetchLabel(waybill, apiBase);

  // The CUSTOMER-facing link — apcTrackingUrl, always. The Hypaship portal
  // URL (apc.hypaship.com/tracking?...) is a logged-in back-office page that
  // 404s for the public; booking with it here sent 200+ customers a dead
  // link between 2026-08-21 and 2026-08-25, because this value is stored on
  // apc_consignments and then wins over the fulfil-time URL.
  const trackingUrl = apcTrackingUrl(waybill, req.recipient.postcode);

  return {
    consignmentNumber: waybill,
    labelPdfBase64: labels[0] ?? "",
    trackingUrl,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export interface ApcServiceCodes {
  smallWeekday: string;
  largeWeekday: string;
  smallFriday: string;
  largeFriday: string;
  weightThresholdGrams: number;
}

function getDefaultServiceCodes(): ApcServiceCodes {
  return {
    smallWeekday: process.env.APC_SERVICE_CODE_SMALL_WEEKDAY ?? "",
    largeWeekday: process.env.APC_SERVICE_CODE_LARGE_WEEKDAY ?? "",
    smallFriday: process.env.APC_SERVICE_CODE_SMALL_FRIDAY ?? "",
    largeFriday: process.env.APC_SERVICE_CODE_LARGE_FRIDAY ?? "",
    weightThresholdGrams: Number(process.env.APC_WEIGHT_THRESHOLD_GRAMS ?? 5000),
  };
}

export interface PostcodeCheckResult {
  available: boolean;
  reason?: string;
}

/**
 * Check whether a specific APC service code can deliver to a given
 * postcode by attempting a test booking on APC's TRAINING server.
 *
 * APC's ServiceAvailability endpoint doesn't list depot-specific
 * product codes (like WL16, WD16) — only generic APC-prefixed codes.
 * The only reliable validation is to POST an order with the target
 * service code and postcode to the training API. If APC rejects it,
 * the postcode/code combo is invalid. If it accepts, we immediately
 * cancel the test order.
 *
 * Results are cached per (postcode, serviceCode) for 5 minutes so a
 * batch of 80+ orders with overlapping postcodes is fast.
 */

// Short-lived cache: (postcode|serviceCode) → result.
const validationCache = new Map<string, { result: PostcodeCheckResult; ts: number }>();
const CACHE_TTL_MS = 5 * 60 * 1000;

export async function checkPostcodeService(
  postcode: string,
  serviceCode: string,
  _apiBase?: string, // ignored — always uses training for validation
): Promise<PostcodeCheckResult> {
  if (!APC_USERNAME || !APC_PASSWORD || !APC_ACCOUNT_NUMBER) {
    throw new Error("APC credentials not configured.");
  }

  const cleanPostcode = postcode.replace(/\s+/g, "").toUpperCase();
  const formattedPostcode = cleanPostcode.length > 3
    ? `${cleanPostcode.slice(0, -3)} ${cleanPostcode.slice(-3)}`
    : cleanPostcode;

  // Cache check — same (postcode, serviceCode) combo doesn't need
  // another round-trip within a 5-minute window.
  const cacheKey = `${formattedPostcode}|${serviceCode.toUpperCase()}`;
  const cached = validationCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.result;
  }

  // Use the next weekday as collection date (APC rejects past dates
  // and may reject weekends).
  const collDate = new Date();
  collDate.setDate(collDate.getDate() + 1);
  while (collDate.getDay() === 0 || collDate.getDay() === 6) {
    collDate.setDate(collDate.getDate() + 1);
  }
  const collectionDate = todayDDMMYYYY(collDate);

  // Training credentials — fall back to production creds if training-
  // specific ones aren't set (some APC accounts use the same login).
  const tUser = APC_TRAINING_USERNAME || APC_USERNAME;
  const tPass = APC_TRAINING_PASSWORD || APC_PASSWORD;
  const authHeader = `Basic ${Buffer.from(`${tUser}:${tPass}`).toString("base64")}`;

  const payload = {
    Orders: {
      Order: {
        CollectionDate: collectionDate,
        ReadyAt: "09:00",
        ClosedAt: "17:00",
        ...collectionBlock(),
        ProductCode: serviceCode,
        Reference: `VALIDATE-${cleanPostcode.slice(0, 15)}`,
        Delivery: {
          CompanyName: "Validation Check",
          AddressLine1: "1 Test Street",
          PostalCode: formattedPostcode,
          City: "Test",
          CountryCode: "GB",
          Contact: { PersonName: "Validation" },
        },
        GoodsInfo: {
          GoodsValue: "1",
          GoodsDescription: "validation",
          Fragile: "false",
        },
        ShipmentDetails: {
          NumberOfPieces: "1",
          Items: {
            Item: {
              Type: "PARCEL",
              Weight: "1",
              Length: "30",
              Width: "20",
              Height: "15",
              Value: "15",
            },
          },
        },
      },
    },
  };

  const url = `${APC_TRAINING_BASE}/Orders.json`;
  console.log(`[APC Validate] POST ${url} — testing ${serviceCode} → ${formattedPostcode}`);

  let res: globalThis.Response;
  let rawText: string;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "remote-user": authHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    rawText = await res.text();
  } catch (err) {
    throw new Error(`APC training API unreachable: ${err instanceof Error ? err.message : String(err)}`);
  }

  let json: any;
  try {
    json = JSON.parse(rawText);
  } catch {
    console.error(`[APC Validate] non-JSON (HTTP ${res.status}):`, rawText.slice(0, 500));
    throw new Error(`APC training returned non-JSON (HTTP ${res.status}) — check training credentials`);
  }

  // SYSTEM failures must THROW, never masquerade as a postcode rejection.
  // On 2026-08-20 the training login expired (HTTP 419, code 100019) and
  // every order on the despatch screen went red with "Service LW16
  // rejected for <postcode>" — a fleet of phantom postcode issues that
  // were really one auth problem. Auth errors come back with a TOP-LEVEL
  // Messages node and no Orders node at all.
  const systemMsg = json?.Messages;
  if (res.status === 401 || res.status === 419 || systemMsg?.Code === "Authentication Error" || !json?.Orders) {
    const desc = systemMsg?.Description ?? `HTTP ${res.status}`;
    throw new Error(`APC training auth/system error (not a postcode problem): ${desc}`);
  }

  const topCode = json?.Orders?.Messages?.Code;
  const orderCode = json?.Orders?.Order?.Messages?.Code;
  const orderDesc = json?.Orders?.Order?.Messages?.Description
    ?? json?.Orders?.Messages?.Description;

  if (topCode === "SUCCESS" && orderCode === "SUCCESS") {
    // Test booking accepted → postcode + service is valid.
    // Cancel immediately so training doesn't accumulate junk orders.
    const waybill = json?.Orders?.Order?.WayBill;
    if (waybill) {
      // Fixed 2026-08-20: this passed an OBJECT into a string parameter, so
      // the DELETE hit /Orders/[object Object].json and every validation
      // booking stayed in the training account forever.
      cancelShipment(waybill, APC_TRAINING_BASE).catch(err =>
        console.warn(`[APC Validate] cancel ${waybill} failed:`, err),
      );
    }
    console.log(`[APC Validate] ${formattedPostcode} ✓ ${serviceCode}`);
    const result: PostcodeCheckResult = { available: true };
    validationCache.set(cacheKey, { result, ts: Date.now() });
    return result;
  }

  // APC rejected — extract the reason (e.g. "Service WL16 is not
  // available to KY11 2NS").
  const reason = orderDesc && orderDesc !== "SUCCESS"
    ? orderDesc
    : `Service ${serviceCode} rejected for ${formattedPostcode}`;
  console.log(`[APC Validate] ${formattedPostcode} ✗ ${serviceCode} — ${reason}`);
  const result: PostcodeCheckResult = { available: false, reason };
  validationCache.set(cacheKey, { result, ts: Date.now() });
  return result;
}

export interface AddParcelRequest {
  waybill: string;
  parcel: {
    weight: number;
    length?: number;
    width?: number;
    height?: number;
  };
  apiBase?: string;
}

export interface AddParcelResult {
  labelPdfs: string[];
  warnings: string[];
}

export async function addParcel(req: AddParcelRequest): Promise<AddParcelResult> {
  if (!isConfigured()) {
    throw new Error("APC credentials not configured.");
  }

  const apiBase = req.apiBase ?? APC_API_BASE;

  const payload = {
    Orders: {
      Order: {
        WayBill: req.waybill,
        ShipmentDetails: {
          Items: {
            Item: {
              Type: "PARCEL",
              Weight: String(Math.max(0.01, req.parcel.weight).toFixed(3)),
              Length: String(req.parcel.length ?? 0),
              Width: String(req.parcel.width ?? 0),
              Height: String(req.parcel.height ?? 0),
            },
          },
        },
      },
    },
  };

  const res = await fetch(`${apiBase}/Orders.json`, {
    method: "PUT",
    headers: {
      "remote-user": basicAuthHeader(apiBase),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const text = await res.text();

  if (!res.ok) {
    let errMsg = `APC add parcel failed (${res.status})`;
    try {
      const json = JSON.parse(text);
      const desc = json?.Orders?.Messages?.Description ?? json?.Orders?.Order?.Messages?.Description;
      if (desc && desc !== "SUCCESS") errMsg = desc;
    } catch {
      errMsg = text || errMsg;
    }
    throw new Error(errMsg);
  }

  let json: Record<string, unknown>;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`APC returned invalid JSON: ${text.slice(0, 200)}`);
  }

  const body = json as Record<string, any>;
  const topCode = body?.Orders?.Messages?.Code;
  const orderCode = body?.Orders?.Order?.Messages?.Code;
  if (topCode !== "SUCCESS" || (orderCode && orderCode !== "SUCCESS")) {
    const desc = body?.Orders?.Order?.Messages?.Description
      ?? body?.Orders?.Messages?.Description ?? "Unknown error";
    throw new Error(`APC add parcel failed: ${desc}`);
  }

  const warnings: string[] = [];
  const orderWarnings = body?.Orders?.Order?.Warnings;
  if (orderWarnings) {
    const warnList = Array.isArray(orderWarnings) ? orderWarnings : [orderWarnings];
    for (const w of warnList) {
      const msg = typeof w === "string" ? w : w?.Description ?? w?.Message ?? JSON.stringify(w);
      if (msg) warnings.push(msg);
    }
  }

  const labelPdfs = await fetchLabel(req.waybill, apiBase);

  return { labelPdfs, warnings };
}

// ── Label-barcode ↔ waybill matching ───────────────────────────────────────
// An APC label carries TWO barcodes: the long item barcode, and a short
// depot/route code (e.g. "080"). Only the long one identifies the parcel, so a
// short scan must be reported as "wrong barcode on the label", never as
// "wrong label for this order".
//
// The two long forms share a 14-digit core (see the identifier glossary in the
// APC API v3 guide):
//   item barcode   (17) = <14-digit core><3-digit item no>   03036990014368 + 001
//   consignment id (22) = <8-digit send date><14-digit core> 20260728 + 03036990014368
//
// Matching on the core therefore works whichever barcode the scanner reads,
// and every parcel of a multi-box consignment matches the same consignment —
// which is what we want for the add-parcel flow.
//
// The send date lives ONLY in the 22-digit form, so a scanned item barcode can
// never be turned into a waybill on its own. Always take the waybill from the
// API (lookupOrderByReference) and use the scan purely to verify it.

export type ApcBarcodeParse =
  | { ok: true; core: string; itemNumber: string | null; format: "item" | "consignment" | "core"; digits: string }
  | { ok: false; reason: "empty" | "too-short" | "unrecognised-length"; digits: string };

/** Reduce a raw scanner string to the 14-digit consignment core. */
export function parseApcBarcode(scanned: string): ApcBarcodeParse {
  const digits = (scanned ?? "").replace(/\D/g, "");
  if (!digits) return { ok: false, reason: "empty", digits };
  // The depot/route barcode is far too short to be a parcel identifier.
  if (digits.length < 14) return { ok: false, reason: "too-short", digits };
  if (digits.length === 14) return { ok: true, core: digits, itemNumber: null, format: "core", digits };
  if (digits.length === 17) return { ok: true, core: digits.slice(0, 14), itemNumber: digits.slice(14), format: "item", digits };
  if (digits.length === 22) return { ok: true, core: digits.slice(8), itemNumber: null, format: "consignment", digits };
  return { ok: false, reason: "unrecognised-length", digits };
}

/** The 14-digit core of a 22-digit APC waybill (or of a bare core). */
export function waybillCore(waybill: string): string | null {
  const digits = (waybill ?? "").replace(/\D/g, "");
  if (digits.length === 22) return digits.slice(8);
  if (digits.length === 14) return digits;
  return null;
}

/** True when a scanned label barcode belongs to the given consignment. */
export function barcodeMatchesWaybill(scanned: string, waybill: string): boolean {
  const parsed = parseApcBarcode(scanned);
  const core = waybillCore(waybill);
  return parsed.ok && core !== null && parsed.core === core;
}

/** APC's Reference field allows only letters, numbers and dashes, so a Shopify
 *  order name like "#131377" has to be reduced before it can be sent or
 *  looked up. Leading/trailing dashes are trimmed so "#131377" resolves to
 *  "131377" rather than "-131377". */
export function sanitiseApcReference(reference: string): string {
  return (reference ?? "")
    .replace(/[^a-zA-Z0-9-]/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 25);
}

export interface ApcOrderLookup {
  /** 22-digit consignment identifier — the number Shopify wants. */
  waybill: string | null;
  reference: string | null;
  consigneeName: string | null;
  consigneeCompany: string | null;
  consigneePostcode: string | null;
  productCode: string | null;
  /** Per-parcel item barcodes, when APC returns them. */
  itemNumbers: string[];
}

/**
 * Look up a consignment by OUR reference (the Shopify order number).
 *
 * Read-only: passes labels=False and markprinted=False explicitly so a lookup
 * can never mark a label as printed — `markprinted` defaults to "Conditional"
 * in the API, and fetchLabel() deliberately sets it True, so being explicit
 * here matters.
 *
 * Returns null when APC has no consignment for that reference — which is the
 * signal that the reference was mistyped during the manual upload.
 */
/**
 * Look up a consignment by OUR reference (the Shopify order number).
 *
 * Tries the reference VERBATIM first. The API guide says the Reference field
 * allows "only letters, numbers, or - (dash)", but that isn't enforced on the
 * CSV bulk-import path: verified 2026-07-28 against a live consignment, where
 * APC had stored "#131377" complete with the hash. Sanitising first therefore
 * produced a false "not found". The "#" is percent-encoded into the path by
 * encodeURIComponent, so it queries cleanly.
 *
 * The sanitised form is tried as a fallback because createShipment() strips
 * the reference before booking, so consignments raised through the API carry a
 * different string from the ones uploaded by hand.
 */
export async function lookupOrderByReference(
  reference: string,
  apiBase?: string,
): Promise<(ApcOrderLookup & { matchedReferenceForm: string }) | null> {
  const all = await lookupOrdersByReference(reference, apiBase);
  return all[0] ?? null;
}

/**
 * All consignments APC holds for a reference, newest first (the waybill's
 * leading 8 digits are the send date, so a plain descending sort orders by
 * date raised).
 *
 * One reference can genuinely match several consignments: an order that was
 * skipped and later re-tagged gets uploaded to Hypaship twice, and APC keeps
 * both. The API then returns Orders.Order as an ARRAY — callers that assume a
 * single object silently read "not found" (this blocked packing of #132045 /
 * #132031 on 2026-08-06).
 */
export async function lookupOrdersByReference(
  reference: string,
  apiBase?: string,
): Promise<Array<ApcOrderLookup & { matchedReferenceForm: string }>> {
  const verbatim = (reference ?? "").trim();
  const sanitised = sanitiseApcReference(reference);
  if (!verbatim && !sanitised) throw new Error("Reference is empty.");

  // Deduped, verbatim first.
  const candidates = Array.from(new Set([verbatim, sanitised].filter(Boolean)));

  for (const candidate of candidates) {
    const hits = await lookupOrders(candidate, "Reference", apiBase);
    if (hits.length) {
      return hits
        .sort((a, b) => (b.waybill ?? "").localeCompare(a.waybill ?? ""))
        .map(h => ({ ...h, matchedReferenceForm: candidate }));
    }
  }
  return [];
}

/** Look up a consignment by its 22-digit APC waybill. Read-only, same
 *  no-side-effects guarantees as lookupOrderByReference — useful for asking
 *  "what reference does APC actually hold for this parcel?" when a lookup by
 *  our own reference comes back empty. */
export async function lookupOrderByWaybill(
  waybill: string,
  apiBase?: string,
): Promise<ApcOrderLookup | null> {
  const digits = (waybill ?? "").replace(/\D/g, "");
  if (digits.length !== 22) throw new Error("Waybill must be 22 digits.");
  return lookupOrder(digits, "CarrierWaybill", apiBase);
}

async function lookupOrder(
  key: string,
  searchtype: "Reference" | "CarrierWaybill" | "OrderNumber",
  apiBase?: string,
): Promise<ApcOrderLookup | null> {
  const hits = await lookupOrders(key, searchtype, apiBase);
  return hits[0] ?? null;
}

async function lookupOrders(
  key: string,
  searchtype: "Reference" | "CarrierWaybill" | "OrderNumber",
  apiBase?: string,
): Promise<ApcOrderLookup[]> {
  if (!isConfigured()) {
    throw new Error("APC credentials not configured.");
  }

  const base = apiBase ?? APC_API_BASE;

  const url = `${base}/Orders/${encodeURIComponent(key)}.json`
    + `?searchtype=${searchtype}&labels=False&markprinted=False`;

  const res = await fetch(url, {
    method: "GET",
    headers: {
      "remote-user": basicAuthHeader(base),
      "Content-Type": "application/json",
    },
  });

  const text = await res.text();

  if (!res.ok) {
    // A reference APC doesn't know is a normal, expected outcome — not an
    // error the caller should have to catch.
    if (res.status === 404) return [];
    let errMsg = `APC ${searchtype} lookup failed (${res.status})`;
    try {
      const json = JSON.parse(text);
      const desc = json?.Orders?.Messages?.Description ?? json?.Messages?.Description;
      if (desc && desc !== "SUCCESS") errMsg = desc;
    } catch {
      if (text && !text.trim().startsWith("<")) errMsg = text.slice(0, 300);
    }
    throw new Error(errMsg);
  }

  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`APC returned invalid JSON: ${text.slice(0, 200)}`);
  }

  // One order comes back as an object, several as an array — a reference
  // uploaded twice (skip → re-tag → re-upload) matches multiple consignments.
  const rawOrder = json?.Orders?.Order;
  const orders: any[] = Array.isArray(rawOrder) ? rawOrder : rawOrder ? [rawOrder] : [];

  return orders.flatMap((order: any) => {
    // Some "not found" responses come back 200 with a non-SUCCESS message.
    const waybill: string | null = order?.WayBill ?? null;
    if (!waybill) return [];

    const rawItem = order?.ShipmentDetails?.Items?.Item;
    const items = rawItem ? (Array.isArray(rawItem) ? rawItem : [rawItem]) : [];

    return [{
      waybill,
      reference: order?.Reference ?? null,
      consigneeName: order?.Delivery?.Contact?.PersonName ?? null,
      consigneeCompany: order?.Delivery?.CompanyName ?? null,
      consigneePostcode: order?.Delivery?.PostalCode ?? null,
      productCode: order?.ProductCode ?? null,
      itemNumbers: items
        .map((it: any) => it?.ItemNumber)
        .filter((n: unknown): n is string => typeof n === "string"),
    }];
  });
}

/** Customer-facing tracking link. APC's WordPress site (apc.co.uk) prefills
 *  the parcel-tracker widget from `consignment` + `postcode` query params and
 *  its JS auto-submits the search when BOTH are present — so this link lands
 *  the customer straight on their parcel's status. The old
 *  apc-overnight.com/track-parcel.php URL now 301s to the apc.co.uk homepage
 *  and DROPS its params (verified 2026-08-03), so it must not be used. */
export function apcTrackingUrl(waybill: string, postcode: string | null | undefined): string {
  const wb = encodeURIComponent(waybill);
  const pc = (postcode ?? "").toUpperCase().replace(/\s+/g, "");
  if (!pc) return `https://apc.co.uk/?consignment=${wb}`;
  // Inward code is always the last 3 characters of a UK postcode; APC's
  // widget expects the two halves space-separated ("DY12 1RB"), and "+"
  // encodes a space in a query string.
  const formatted = pc.length > 3
    ? `${pc.slice(0, pc.length - 3)}+${pc.slice(-3)}`
    : pc;
  return `https://apc.co.uk/?consignment=${wb}&postcode=${formatted}`;
}

/**
 * Raw tracking history for ONE consignment — read-only.
 *
 * GET /Tracks/{waybill}.json?searchtype=CarrierWaybill&history=yes. Never the
 * multi-consignment /Tracks.json, which is a consuming queue (see
 * ~/.claude/reference/apc-api-notes.md). searchtype must be set or APC looks
 * the 22 digits up as an order number and says "NO TRACK FOUND".
 *
 * Short timeout: this runs on the packing path, and an APC outage must cost
 * the packer seconds, not a hang. The caller decides what "unreachable"
 * means; nothing here throws for a consignment APC doesn't know (404 → null).
 * Parse the result with parseTrackingResponse (lib/apc-consignment-reuse.ts).
 */
export async function fetchTrackingRaw(
  waybill: string,
  opts: { apiBase?: string; timeoutMs?: number } = {},
): Promise<unknown | null> {
  if (!isConfigured()) throw new Error("APC credentials not configured.");
  const digits = (waybill ?? "").replace(/\D/g, "");
  if (digits.length !== 22) throw new Error("Waybill must be 22 digits.");
  const base = opts.apiBase ?? APC_API_BASE;
  const url = `${base}/Tracks/${digits}.json?searchtype=CarrierWaybill&history=yes`;
  const res = await fetch(url, {
    method: "GET",
    headers: {
      "remote-user": basicAuthHeader(base),
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(opts.timeoutMs ?? 4000),
  });
  const text = await res.text();
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`APC tracking failed (${res.status})`);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("APC tracking returned invalid JSON");
  }
}

/**
 * Cancel a consignment. APC's guide (v3.1.2, section 7) says this is a PUT to
 * /Orders/{waybill}.json?searchtype=CarrierWaybill with body
 * {"CancelOrder":{"Order":{"Status":"CANCELLED"}}}; success comes back as
 * CancelOrder.Messages Code 121 "Order Cancelled". The old code sent a DELETE,
 * which the guide doesn't document (found 19 Oct 2026 building the reschedule
 * cancel prompt). Request + reply handling are pure and tested in
 * lib/apc-cancel.ts.
 */
export async function cancelShipment(waybill: string, apiBase?: string): Promise<void> {
  if (!isConfigured()) {
    throw new Error("APC credentials not configured.");
  }
  const base = apiBase ?? APC_API_BASE;
  const req = buildCancelRequest(base, waybill);
  const res = await fetch(req.url, {
    method: req.method,
    headers: {
      "remote-user": basicAuthHeader(base),
      "Content-Type": "application/json",
    },
    body: req.body,
  });
  const text = await res.text();
  const outcome = interpretCancelReply(res.status, text);
  if (!outcome.ok) throw new Error(outcome.error);
}

export { isConfigured, getDefaultServiceCodes, APC_TRAINING_BASE, fetchLabel };
