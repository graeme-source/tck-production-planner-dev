// Saving a cost spread on a transaction or an Inbox invoice (Graeme, 1 Dec
// 2026; rules in cost-spread.ts). Shared by the two routes. Objective I.
import { z } from "zod/v4";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { isValidSpread } from "./cost-spread";
import { logFinEvent } from "./invoice-store";

export const spreadBodySchema = z.object({
  spread: z.object({
    kind: z.enum(["prepayment", "capital"]),
    months: z.number().int().positive(),
    from: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  }).nullable(),
});
export type SpreadBody = z.infer<typeof spreadBodySchema>;

/** Set (or clear, with null) the spread on a line or invoice. false = no such row. */
export async function saveSpread(entity: "line" | "invoice", id: number, body: SpreadBody, userId: number | null): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const s = body.spread;
  if (s && !isValidSpread(s)) return { ok: false, status: 400, error: "Choose 12 months, 3 years or 5 years" };
  const kind = s?.kind ?? null;
  const months = s?.months ?? null;
  const from = s ? `${s.from}-01` : null;
  const r = entity === "line"
    ? await db.execute(sql`UPDATE fin_lines SET spread_kind = ${kind}, spread_months = ${months}, spread_from = ${from}, updated_at = NOW() WHERE id = ${id} RETURNING id`)
    : await db.execute(sql`UPDATE fin_invoices SET spread_kind = ${kind}, spread_months = ${months}, spread_from = ${from}, updated_at = NOW() WHERE id = ${id} RETURNING id`);
  if (!(r.rows ?? []).length) return { ok: false, status: 404, error: "Not found" };
  // An invoice on a transaction: the transaction takes the same spread.
  if (entity === "invoice") {
    await db.execute(sql`
      UPDATE fin_lines l SET spread_kind = ${kind}, spread_months = ${months}, spread_from = ${from}, updated_at = NOW()
        FROM fin_invoices i WHERE i.id = ${id} AND i.line_id = l.id
    `);
  }
  await logFinEvent(entity, id, s ? "spread_set" : "spread_cleared", userId, s ? { kind, months, from: s.from } : {});
  return { ok: true };
}
