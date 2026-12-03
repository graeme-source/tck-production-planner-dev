/**
 * A one-off delivery from a supplier we'll never set up (Graeme, 3 Dec 2026):
 * "we order things from obscure suppliers that we just order once from … we
 * need to just be able to type a miscellaneous supplier name in there and
 * also take a picture of the delivery note or invoice … it can just create
 * the record for us." The pure half — no database, no network.
 *
 *   - the typed supplier name, tidied;
 *   - the tool Claude fills in from a photo of the invoice or delivery note
 *     (who it's from and what's on it), and tidying what comes back into the
 *     lines the Add delivery list holds.
 *
 * Objectives D (every delivery goes through goods-in) and F (no supplier
 * set-up for something bought once).
 */

export const ONE_OFF_SUPPLIER_NAME_MAX = 120;

/** "  Bob's   Fridge Repairs " → "Bob's Fridge Repairs"; nothing typed → null. */
export function cleanOneOffSupplierName(raw: string | null | undefined): string | null {
  const t = (raw ?? "").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, ONE_OFF_SUPPLIER_NAME_MAX) : null;
}

/** The name to show for an order: the typed one when it has one. */
export function shownSupplierName(supplierName: string, oneOffSupplierName: string | null | undefined): string {
  return cleanOneOffSupplierName(oneOffSupplierName) ?? supplierName;
}

export const ONE_OFF_DELIVERY_TOOL = {
  name: "record_delivery_paperwork",
  description: "Record who the invoice or delivery note is from and every item on it.",
  input_schema: {
    type: "object",
    properties: {
      supplier_name: { type: ["string", "null"], description: "The business that sent the goods (the seller), not The Calzone Kitchen. Null if it can't be read." },
      lines: {
        type: "array",
        items: {
          type: "object",
          properties: {
            description: { type: "string", description: "The item, as the paperwork words it" },
            quantity: { type: ["number", "null"], description: "How many were sent" },
            unit: { type: ["string", "null"], description: "The paperwork's unit: each, box, kg, roll … Null if none is shown" },
            unit_price: { type: ["number", "null"], description: "Price per unit before VAT, if shown" },
            is_charge: { type: "boolean", description: "True for delivery, carriage, postage or other charges that aren't goods" },
          },
          required: ["description", "quantity", "unit", "unit_price", "is_charge"],
        },
      },
    },
    required: ["supplier_name", "lines"],
  },
} as const;

export function oneOffDeliveryPrompt(): string {
  return [
    "This is a photo of an invoice or delivery note for goods delivered to The Calzone Kitchen.",
    "Record who sent them and every item on it with the tool.",
    "supplier_name is the seller's trading name as printed (letterhead or \"sold by\"), never The Calzone Kitchen and never the courier.",
    "One line per item. Delivery, carriage and postage are is_charge = true.",
    "Leave anything you can't read with confidence as null rather than guessing.",
  ].join("\n");
}

export interface OneOffReadLine {
  description: string;
  quantity: number;
  unit: string;
  unitPrice: number | null;
}

export interface OneOffReading {
  supplierName: string | null;
  lines: OneOffReadLine[];
}

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[£,\s]/g, "")) : NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * Tidy Claude's answer into list lines. Charges (delivery, postage) aren't
 * goods, so they're left off. A quantity that couldn't be read becomes 1 —
 * the person at the door sees and corrects it before anything is saved.
 */
export function normaliseOneOffReading(raw: unknown): OneOffReading {
  const r = (raw ?? {}) as { supplier_name?: unknown; lines?: unknown };
  const lines: OneOffReadLine[] = [];
  for (const l of Array.isArray(r.lines) ? r.lines.slice(0, 100) : []) {
    const x = (l ?? {}) as Record<string, unknown>;
    if (x.is_charge === true) continue;
    const description = typeof x.description === "string" ? x.description.replace(/\s+/g, " ").trim().slice(0, 500) : "";
    if (!description) continue;
    const q = num(x.quantity);
    const price = num(x.unit_price);
    const unit = typeof x.unit === "string" ? x.unit.trim().slice(0, 40) : "";
    lines.push({
      description,
      quantity: q != null && q > 0 && q <= 100000 ? q : 1,
      unit: unit || "each",
      unitPrice: price != null && price >= 0 && price <= 1000000 ? price : null,
    });
  }
  return {
    supplierName: cleanOneOffSupplierName(typeof r.supplier_name === "string" ? r.supplier_name : null),
    lines,
  };
}
