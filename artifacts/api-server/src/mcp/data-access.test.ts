import { describe, expect, it } from "vitest";
import { checkQuery, columnWithheld, fitRows, QueryRefused, shadowTables, tableWithheld, tidyCell, wrapQuery, type ColumnInfo } from "./data-access";

// Graeme, 6 Dec 2026: the connector may read every Planner table, but never
// sign-in material or keys, and never customer contact details.
const col = (table: string, column: string, type = "text"): ColumnInfo => ({ table, column, type });

describe("what is held back", () => {
  it("holds back whole tables of sessions, tokens and invites", () => {
    for (const t of ["sessions", "password_resets", "user_invites", "push_subscriptions", "mcp_oauth_tokens", "mcp_oauth_clients"]) expect(tableWithheld(t)).toBe(true);
    for (const t of ["recipes", "app_users", "mcp_tool_calls", "production_plans"]) expect(tableWithheld(t)).toBe(false);
  });

  it("holds back passwords, PINs, tokens and keys by name, on any table", () => {
    for (const c of ["password_hash", "pin_hash", "private_pin_hash", "access_token_enc", "refresh_token_enc", "password_enc", "token", "api_key", "klaviyo_apikey", "client_secret"]) {
      expect(columnWithheld(col("anything", c))).toBe("sign-in or key");
    }
  });

  it("holds back customer contact details but keeps the customer id", () => {
    for (const c of ["customer_name", "customer_first_name", "customer_email", "consignee_name", "consignee_postcode", "postcode", "shipping_address1"]) {
      expect(columnWithheld(col("apc_booking_issues", c))).toBe("customer contact detail");
    }
    expect(columnWithheld(col("lucky_order_winners", "customer_id"))).toBeNull();
    expect(columnWithheld(col("marketing_events", "customer_group"))).toBeNull();
  });

  it("holds back new starters' answers, bank details and file bytes; leaves ordinary columns alone", () => {
    expect(columnWithheld(col("starter_form_submissions", "answers", "jsonb"))).toBe("private staff detail");
    expect(columnWithheld(col("people", "bank_sort_code"))).toBe("private staff detail");
    expect(columnWithheld(col("person_documents", "data", "bytea"))).toBe("file contents");
    for (const c of ["name", "email", "batches_target", "pinned", "is_topping", "salt_g", "spinach_kg"]) expect(columnWithheld(col("recipes", c))).toBeNull();
  });
});

describe("stand-in tables", () => {
  const columns = [
    col("app_users", "id", "integer"), col("app_users", "name"), col("app_users", "password_hash"), col("app_users", "pin_hash"),
    col("recipes", "id", "integer"), col("recipes", "name"),
    col("founder_settings", "key"), col("founder_settings", "value"),
    col("shopify_orders_cache", "id", "bigint"), col("shopify_orders_cache", "payload", "jsonb"),
    col("mcp_oauth_tokens", "token_hash"),
  ];
  const { ctes, withheld } = shadowTables(columns);
  const cte = (t: string) => ctes.find(c => c.startsWith(`"${t}" AS`));

  it("gives a table with a secret column a copy without it", () => {
    expect(cte("app_users")).toBe(`"app_users" AS (SELECT "id", "name" FROM public."app_users")`);
    expect(withheld.get("app_users")?.map(h => h.column)).toEqual(["password_hash", "pin_hash"]);
  });

  it("leaves a table with nothing to hide alone", () => {
    expect(cte("recipes")).toBeUndefined();
  });

  it("empties withheld tables, even ones the catalogue didn't list", () => {
    expect(cte("mcp_oauth_tokens")).toContain("WHERE false");
    expect(cte("sessions")).toContain("WHERE false");
  });

  it("blanks a settings value whose key names a secret", () => {
    expect(cte("founder_settings")).toContain(`CASE WHEN "key" ~* '(password|passwd|secret|token|credential|api_?key|private_key)' THEN NULL ELSE "value" END AS "value"`);
  });

  it("replaces the stored Shopify order with one that has no customer in it", () => {
    const orders = cte("shopify_orders_cache")!;
    expect(orders).toContain(`AS "payload"`);
    expect(orders).toContain("'customer', jsonb_build_object('id'");
    expect(orders).not.toMatch(/'(email|phone|billing_address|note|note_attributes|client_details|payment_details|contact_email)'[,)]/);
    expect(orders).toContain("- 'properties'");
  });
});

describe("checkQuery", () => {
  const refused = (sql: string) => expect(() => checkQuery(sql)).toThrow(QueryRefused);

  it("passes a plain SELECT and a WITH, dropping a trailing semicolon", () => {
    expect(checkQuery("  SELECT name FROM recipes WHERE name = 'it''s; fine -- really' ; ")).toBe("SELECT name FROM recipes WHERE name = 'it''s; fine -- really'");
    expect(checkQuery("with x as (select 1 as n) select n from x")).toContain("with x");
  });

  it("refuses anything that isn't a single SELECT", () => {
    refused("");
    refused("DELETE FROM recipes");
    refused("UPDATE recipes SET name = 'x'");
    refused("SELECT 1; DROP TABLE recipes");
    refused("SELECT 1 -- hidden");
    refused("SELECT 1 /* hidden */");
  });

  it("refuses ways round the stand-in tables", () => {
    refused("SELECT * FROM public.app_users");
    refused('SELECT * FROM "public"."app_users"');
    refused("SELECT * FROM PUBLIC . app_users");
    refused("SELECT * FROM pg_catalog.pg_authid");
    refused("SELECT pg_read_file('/etc/passwd')");
    refused("SELECT query_to_xml('select * from app_users', true, false, '')");
    refused("SELECT table_to_xml('app_users', true, false, '')");
    refused("SELECT set_config('role', 'postgres', true)");
    refused("SELECT * FROM information_schema.columns");
    refused("SELECT 1) AS q CROSS JOIN app_users WHERE (true");
    refused("SELECT $$x$$");
    refused("SELECT E'a\\'b'");
    refused(`SELECT * FROM U&"!0070ublic" UESCAPE '!'.app_users`);
    refused("SELECT 'unclosed");
  });

  it("does not mind a denied word inside a string", () => {
    expect(checkQuery("SELECT 1 WHERE 'public' = 'pg_class'")).toBeTruthy();
  });
});

describe("wrapQuery", () => {
  it("puts the stand-ins first and asks for one row more than the cap", () => {
    expect(wrapQuery("SELECT 1", [`"a" AS (SELECT 1)`, `"b" AS (SELECT 2)`], 200)).toBe(`WITH "a" AS (SELECT 1),\n"b" AS (SELECT 2)\nSELECT * FROM (\nSELECT 1\n) AS planner_lookup LIMIT 201`);
    expect(wrapQuery("SELECT 1", [], 5)).toBe("SELECT * FROM (\nSELECT 1\n) AS planner_lookup LIMIT 6");
  });
});

describe("tidying results", () => {
  it("drops personal and secret keys from nested JSON, cuts long text, hides file bytes", () => {
    expect(tidyCell({ id: 1, email: "a@b.c", shipping_address: { zip: "X" }, items: [{ sku: "A", first_name: "Jane", api_key: "k" }] })).toEqual({ id: 1, items: [{ sku: "A" }] });
    expect(String(tidyCell("x".repeat(5000)))).toMatch(/^x{2000}… \[cut, 5000 characters\]$/);
    expect(tidyCell(new Uint8Array(12))).toBe("[file contents withheld, 12 bytes]");
    expect(tidyCell(new Date("2026-12-06T10:00:00Z"))).toBe("2026-12-06T10:00:00.000Z");
  });

  it("caps rows and says when it cut them", () => {
    const rows = Array.from({ length: 6 }, (_, i) => [i]);
    expect(fitRows(rows, 5)).toEqual({ rows: rows.slice(0, 5), truncated: true });
    expect(fitRows(rows.slice(0, 5), 5).truncated).toBe(false);
    expect(fitRows([["a".repeat(1500)], ["b".repeat(1500)]], 10, 2000)).toMatchObject({ truncated: true, rows: [["a".repeat(1500)]] });
  });
});
