/**
 * What the connector's open lookup (run_query, describe_data) may read
 * (Graeme, 6 Dec 2026: "give you access to all the data in the planner",
 * customers kept hidden). Everything in the Planner's database is readable
 * EXCEPT what this file holds back:
 *   - sign-in material and keys: whole tables of sessions, tokens and
 *     invites, and any column whose name says password, token, secret, key
 *     or hash; a settings row whose key says the same has its value blanked;
 *   - customer contact details: names, emails, phones, postcodes and the
 *     raw Shopify order (replaced by a copy with those parts removed);
 *   - new starters' form answers (bank details, NI number) and file bytes.
 * The rules go by NAME, so a table or column added later is covered without
 * anyone remembering this file. Pure and unit-tested; the database work is
 * in tools.ts. Objective I.
 */

export interface ColumnInfo { table: string; column: string; type: string }

/** Tables nothing is read from. */
const WITHHELD_TABLES = new Set(["sessions", "password_resets", "user_invites", "push_subscriptions"]);
const WITHHELD_TABLE_PREFIXES = ["mcp_oauth_"];

const SECRET_NAME = /(password|passwd|secret|token|credential|api_?key|private_key|_enc$|_hash$|^p256dh$|^auth$)/i;
/** The same test written for Postgres, for settings rows (key → value). */
const SECRET_NAME_SQL = "(password|passwd|secret|token|credential|api_?key|private_key)";
const CUSTOMER_NAME = /^(customer|consignee|recipient|shipping|billing)_(name|first_name|last_name|full_name|email|phone|mobile|address\w*|postcode|zip)$|^postcode$|^post_code$/i;
const STAFF_PRIVATE_NAME = /(bank|sort_code|account_number|ni_number|national_insurance|passport|iban)/i;
/** Named one by one: whole documents that hold private details. */
const WITHHELD_COLUMNS = new Set(["starter_form_submissions.answers", "starter_form_submissions.body"]);
const BINARY_TYPES = new Set(["bytea"]);

export type Withheld = "sign-in or key" | "customer contact detail" | "private staff detail" | "file contents";

export function tableWithheld(table: string): boolean {
  return WITHHELD_TABLES.has(table) || WITHHELD_TABLE_PREFIXES.some(p => table.startsWith(p));
}

/** Why a column is held back, or null when it can be read. */
export function columnWithheld(c: ColumnInfo): Withheld | null {
  if (SECRET_NAME.test(c.column)) return "sign-in or key";
  if (CUSTOMER_NAME.test(c.column)) return "customer contact detail";
  if (STAFF_PRIVATE_NAME.test(c.column) || WITHHELD_COLUMNS.has(`${c.table}.${c.column}`)) return "private staff detail";
  if (BINARY_TYPES.has(c.type)) return "file contents";
  return null;
}

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

// The Shopify order as stored, with the customer taken out: only these
// top-level parts are kept (an allow-list, so a new Shopify field stays out
// until it is added here), and the nested parts that can carry a name, a
// gift message or card details are trimmed.
const ORDER_KEYS = [
  "id", "name", "order_number", "created_at", "updated_at", "processed_at", "cancelled_at", "cancel_reason", "closed_at",
  "currency", "total_price", "subtotal_price", "total_tax", "total_discounts", "total_line_items_price", "total_weight",
  "current_total_price", "current_subtotal_price", "current_total_discounts", "current_total_tax", "total_outstanding",
  "total_shipping_price_set", "financial_status", "fulfillment_status", "tags", "source_name", "discount_codes",
  "discount_applications", "shipping_lines", "payment_gateway_names", "taxes_included", "test", "app_id",
  "landing_site", "referring_site",
];
const trimmed = (key: string, drop: string[]) =>
  `'${key}', (SELECT jsonb_agg(e ${drop.map(d => `- '${d}'`).join(" ")}) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(payload->'${key}') = 'array' THEN payload->'${key}' ELSE '[]'::jsonb END) e)`;
export const SAFE_ORDER_PAYLOAD = `(
    (SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb) FROM jsonb_each(payload) AS kv(k, v) WHERE k IN (${ORDER_KEYS.map(k => `'${k}'`).join(", ")}))
    || jsonb_build_object(
      'customer', jsonb_build_object('id', payload->'customer'->'id', 'orders_count', payload->'customer'->'orders_count'),
      'shipping_area', jsonb_build_object('country_code', payload->'shipping_address'->'country_code', 'outward_postcode', upper(split_part(trim(payload->'shipping_address'->>'zip'), ' ', 1))),
      ${trimmed("line_items", ["properties"])},
      ${trimmed("fulfillments", ["receipt", "origin_address", "destination", "line_items"])},
      ${trimmed("refunds", ["transactions", "note", "user_id"])}
    )
  )`;

/** Read-only stand-ins for every table that holds something withheld. They
 *  go in front of the query as WITH clauses, so the table's own name reaches
 *  the trimmed copy and the query never touches the real one. */
export function shadowTables(columns: readonly ColumnInfo[]): { ctes: string[]; withheld: Map<string, Array<{ column: string; why: Withheld }>> } {
  const byTable = new Map<string, ColumnInfo[]>();
  for (const c of columns) byTable.set(c.table, [...(byTable.get(c.table) ?? []), c]);
  for (const t of WITHHELD_TABLES) if (!byTable.has(t)) byTable.set(t, []);
  const ctes: string[] = [];
  const withheld = new Map<string, Array<{ column: string; why: Withheld }>>();
  for (const [table, cols] of byTable) {
    if (tableWithheld(table)) {
      ctes.push(`${q(table)} AS (SELECT 'withheld'::text AS withheld WHERE false)`);
      continue;
    }
    const held = cols.flatMap(c => { const why = columnWithheld(c); return why ? [{ column: c.column, why }] : []; });
    const names = new Set(cols.map(c => c.column));
    const settings = names.has("key") && names.has("value");
    const orders = table === "shopify_orders_cache" && names.has("payload");
    if (!held.length && !settings && !orders) continue;
    if (held.length) withheld.set(table, held);
    const heldNames = new Set(held.map(h => h.column));
    const select = cols.filter(c => !heldNames.has(c.column)).map(c => {
      if (settings && c.column === "value") return `CASE WHEN "key" ~* '${SECRET_NAME_SQL}' THEN NULL ELSE "value" END AS "value"`;
      if (orders && c.column === "payload") return `${SAFE_ORDER_PAYLOAD} AS "payload"`;
      return q(c.column);
    });
    ctes.push(`${q(table)} AS (SELECT ${select.length ? select.join(", ") : "NULL::text AS withheld"} FROM public.${q(table)})`);
  }
  return { ctes, withheld };
}

export class QueryRefused extends Error {}

const DENIED_WORDS = /\b(public|information_schema|pg_\w*|\w*_to_xml\w*|\w*xmlschema\w*|ts_stat|dblink\w*|lo_\w+|set_config|current_setting)\b/i;

/** Checks a lookup is one plain SELECT that can't step round the stand-in
 *  tables, and returns it tidied. Throws QueryRefused with the reason. */
export function checkQuery(input: string): string {
  const sql = input.trim().replace(/;\s*$/, "").trim();
  if (!sql) throw new QueryRefused("Give a SELECT query.");
  if (sql.length > 20_000) throw new QueryRefused("That query is too long.");
  if (!/^(select|with)\b/i.test(sql)) throw new QueryRefused("Only SELECT queries can be run (start with SELECT or WITH).");
  if (sql.includes("\\")) throw new QueryRefused("Backslashes aren't allowed in a query.");
  if (/u&['"]/i.test(sql)) throw new QueryRefused("Unicode-escaped names and strings (U&) aren't allowed.");
  let code = "";
  let depth = 0;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]!;
    if (ch === "'" || ch === '"') {
      // A string or a quoted name: runs to the matching quote; a doubled quote stays inside.
      let j = i + 1;
      for (;; j++) {
        if (j >= sql.length) throw new QueryRefused("A quote in the query isn't closed.");
        if (sql[j] === ch) { if (sql[j + 1] === ch) j++; else break; }
      }
      // A quoted name is still a name, so it is checked; a string's text is not.
      code += ch === '"' ? ` ${sql.slice(i + 1, j)} ` : " '' ";
      i = j;
      continue;
    }
    if (ch === "$") throw new QueryRefused("Dollar signs aren't allowed in a query (no $-quoting or parameters).");
    if (ch === ";") throw new QueryRefused("One query at a time: no semicolons.");
    if ((ch === "-" && sql[i + 1] === "-") || (ch === "/" && sql[i + 1] === "*")) throw new QueryRefused("Comments aren't allowed in a query.");
    if (ch === "(") depth++;
    if (ch === ")" && --depth < 0) throw new QueryRefused("The brackets in the query don't match.");
    code += ch;
  }
  if (depth !== 0) throw new QueryRefused("The brackets in the query don't match.");
  const denied = DENIED_WORDS.exec(code);
  if (denied) throw new QueryRefused(`"${denied[1]}" can't be used here. Name tables on their own (no schema), and use describe_data to see tables and columns.`);
  return sql;
}

/** The query as it is actually run: stand-in tables first, the lookup inside
 *  brackets so it stays a single SELECT, and one row more than the cap so a
 *  cut-off result can be told from a complete one. */
export function wrapQuery(checked: string, ctes: readonly string[], limit: number): string {
  const head = ctes.length ? `WITH ${ctes.join(",\n")}\n` : "";
  return `${head}SELECT * FROM (\n${checked}\n) AS planner_lookup LIMIT ${Math.trunc(limit) + 1}`;
}

// Keys dropped from any JSON that comes back nested in a cell: a second net
// under the column rules, for JSON stored in tables other than the orders.
const PERSONAL_JSON_KEYS = new Set([
  "email", "contact_email", "phone", "first_name", "last_name", "address1", "address2", "zip", "latitude", "longitude",
  "shipping_address", "billing_address", "default_address", "browser_ip", "client_details", "payment_details", "receipt",
  "note_attributes", "customer_email", "customer_name", "customer_first_name", "customer_phone",
]);

const MAX_CELL_CHARS = 2_000;

function tidy(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value.length > MAX_CELL_CHARS ? `${value.slice(0, MAX_CELL_CHARS)}… [cut, ${value.length} characters]` : value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Uint8Array) return `[file contents withheld, ${value.length} bytes]`;
  if (Array.isArray(value)) return value.map(tidy);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (PERSONAL_JSON_KEYS.has(k.toLowerCase()) || SECRET_NAME.test(k)) continue;
      out[k] = tidy(v);
    }
    return out;
  }
  return value;
}

/** One result cell made safe to send: long text cut, files and personal
 *  JSON keys dropped. */
export const tidyCell = (value: unknown): unknown => tidy(value);

/** Rows cut to the cap and to a total size, so one lookup can't flood the reply. */
export function fitRows(rows: unknown[][], limit: number, maxChars = 150_000): { rows: unknown[][]; truncated: boolean } {
  const out: unknown[][] = [];
  let size = 0;
  for (const row of rows.slice(0, limit)) {
    const tidied = row.map(tidyCell);
    size += JSON.stringify(tidied).length;
    if (size > maxChars && out.length) return { rows: out, truncated: true };
    out.push(tidied);
  }
  return { rows: out, truncated: rows.length > limit };
}
