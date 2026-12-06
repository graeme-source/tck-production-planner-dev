/**
 * The database side of the connector's open lookup (describe_data and
 * run_query; Graeme, 6 Dec 2026). What may be read is decided in
 * data-access.ts. A lookup runs in a READ ONLY transaction with a time
 * limit, behind stand-in tables that leave out sign-in material and
 * customer contact details, and is always rolled back. Objective I.
 */
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { checkQuery, columnWithheld, fitRows, QueryRefused, shadowTables, tableWithheld, wrapQuery, type ColumnInfo } from "./data-access";

const CATALOGUE_TTL_MS = 5 * 60_000;
const QUERY_TIMEOUT_MS = 20_000;
export const DEFAULT_ROWS = 200;
export const MAX_ROWS = 1_000;

let cached: { at: number; columns: ColumnInfo[] } | null = null;

async function catalogue(): Promise<ColumnInfo[]> {
  if (cached && Date.now() - cached.at < CATALOGUE_TTL_MS) return cached.columns;
  const r = await db.execute<{ t: string; c: string; d: string }>(sql`
    SELECT table_name AS t, column_name AS c, data_type AS d FROM information_schema.columns
     WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`);
  const columns = r.rows.map(x => ({ table: x.t, column: x.c, type: x.d }));
  cached = { at: Date.now(), columns };
  return columns;
}

/** For tests. */
export function forgetCatalogue(): void { cached = null; }

export const WHAT_IS_WITHHELD = "Held back everywhere: passwords, PINs, tokens and keys; customer names, emails, phones and postcodes (orders keep the customer id and the first half of the postcode); new starters' form answers; file contents.";

export async function describeData(table?: string, search?: string) {
  const columns = await catalogue();
  const readable = columns.filter(c => !tableWithheld(c.table));
  if (table) {
    const name = table.trim().toLowerCase();
    const own = readable.filter(c => c.table === name);
    if (!own.length) return { summary: `No readable table called "${name}". Call describe_data with search to find it.`, table: name, columns: [] };
    const cols = own.filter(c => !columnWithheld(c)).map(c => ({ column: c.column, type: c.type }));
    const held = own.flatMap(c => { const why = columnWithheld(c); return why ? [{ column: c.column, why }] : []; });
    return {
      summary: `${name}: ${cols.length} readable columns${held.length ? `, ${held.length} held back` : ""}.`,
      table: name, columns: cols, withheld_columns: held,
      ...(name === "shopify_orders_cache" ? { note: "payload is the Shopify order with the customer removed: customer.id, shipping_area.outward_postcode, line_items, refunds, fulfillments and the order totals remain." } : {}),
    };
  }
  if (search) {
    const needle = search.trim().toLowerCase();
    const hits = new Map<string, string[]>();
    for (const c of readable) {
      if (columnWithheld(c)) continue;
      const inTable = c.table.includes(needle);
      if (!inTable && !c.column.includes(needle)) continue;
      const list = hits.get(c.table) ?? [];
      if (c.column.includes(needle)) list.push(c.column);
      hits.set(c.table, list);
    }
    const matches = [...hits].slice(0, 80).map(([t, cols]) => ({ table: t, matching_columns: cols }));
    return { summary: `${hits.size} tables match "${needle}"${hits.size > 80 ? " (first 80 shown)" : ""}.`, matches };
  }
  const counts = await db.execute<{ t: string; n: string }>(sql`
    SELECT c.relname AS t, GREATEST(c.reltuples, 0)::bigint::text AS n FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'`);
  const rowsOf = new Map(counts.rows.map(x => [x.t, Number(x.n)]));
  const tables = [...new Set(readable.map(c => c.table))].map(t => ({ table: t, approx_rows: rowsOf.get(t) ?? null }));
  return {
    summary: `${tables.length} tables can be read with run_query. ${WHAT_IS_WITHHELD}`,
    how: "Call describe_data with table for a table's columns, or with search to find a table or column by part of its name. Timestamps are stored in UTC.",
    tables,
  };
}

export async function runQuery(input: string, limit = DEFAULT_ROWS) {
  const checked = checkQuery(input);
  const cap = Math.min(Math.max(Math.trunc(limit) || DEFAULT_ROWS, 1), MAX_ROWS);
  const { ctes } = shadowTables(await catalogue());
  const text = wrapQuery(checked, ctes, cap);
  const client = await pool.connect();
  try {
    await client.query("BEGIN TRANSACTION READ ONLY");
    await client.query(`SET LOCAL statement_timeout = ${QUERY_TIMEOUT_MS}`);
    const r = await client.query({ text, rowMode: "array" });
    const names = r.fields.map(f => f.name);
    const fitted = fitRows(r.rows as unknown[][], cap);
    return {
      summary: `${fitted.rows.length} row${fitted.rows.length === 1 ? "" : "s"}${fitted.truncated ? " (cut off: there were more; total with count/sum or narrow the query)" : ""}.`,
      columns: names, rows: fitted.rows, truncated: fitted.truncated,
    };
  } catch (err) {
    const e = err as { code?: string; message?: string };
    if (e.code === "57014") throw new QueryRefused("That query took too long (20 seconds). Narrow the dates or total it instead of listing rows.");
    // 42xxx: the query itself is wrong (unknown column, syntax); 22xxx: bad value or cast; 0Axxx: not supported here. Safe to say why.
    if (typeof e.code === "string" && /^(42|22|0A)/.test(e.code)) throw new QueryRefused(`The query didn't run: ${String(e.message).slice(0, 300)}`);
    if (e.code === "25006") throw new QueryRefused("This connector only reads: nothing can be changed.");
    throw err;
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
  }
}
