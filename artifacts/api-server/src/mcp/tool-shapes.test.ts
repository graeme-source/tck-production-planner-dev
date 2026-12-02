import { describe, expect, it } from "vitest";
import { assertNoSecrets, balanceSheetLines, monthEnd, monthsBetween, pnlRows, secretValues, type BucketTotals } from "./tool-shapes";
import { consentCsp, isAllowedRedirect, hashSecret, newSecret, redirectWith } from "./oauth-rules";

// Graeme, 2 Dec 2026: the read-only MCP connector for Claude.
describe("month ranges", () => {
  it("lists months, rejects bad or too-long ranges", () => {
    expect(monthsBetween("2025-11", "2026-02", 24)).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
    expect(monthsBetween("2026-03", "2026-01", 24)).toBeNull();
    expect(monthsBetween("2026-13", "2026-14", 24)).toBeNull();
    expect(monthsBetween("2024-01", "2026-12", 24)).toBeNull();
    expect(monthEnd("2026-02")).toBe("2026-02-28");
  });
});

describe("get_pnl shape", () => {
  const z = [0, 0];
  const t: BucketTotals = {
    income: [100000, 120000], food: [30000, 33000], packaging: [5000, 6000], courier: [8000, 9000], payment_fees: [2000, 2400],
    production_labour: [15000, 16000], other_cost_of_sales: z, advertising: [10000, 14000], overhead: [12000, 12000], below_line: [1000, 1000],
  };
  it("revenue, cost of sales, gross margin, labour, ads, overheads, net", () => {
    const r = pnlRows(["2026-10", "2026-11"], t);
    expect(r.months[0]).toMatchObject({ revenue: 100000, cost_of_sales: 60000, gross_profit: 40000, gross_margin_pct: 40, production_labour: 15000, ad_spend: 10000, overheads: 12000, net_profit: 17000 });
    expect(r.total.revenue).toBe(220000);
    expect(r.total.net_profit).toBe(17000 + (120000 - 66400 - 14000 - 12000 - 1000));
    expect(r.summary).toMatch(/^2026-10 to 2026-11: revenue £220,000, gross margin/);
  });
});

describe("balance sheet parsing", () => {
  it("keeps sections and accounts with their amounts", () => {
    const rows = [{ Header: { ColData: [{ value: "ASSETS" }] }, Rows: { Row: [
      { Header: { ColData: [{ value: "Current Assets" }] }, Rows: { Row: [{ ColData: [{ value: "Business Account" }, { value: "12345.678" }] }] }, Summary: { ColData: [{ value: "Total Current Assets" }, { value: "12345.68" }] } },
    ] }, Summary: { ColData: [{ value: "Total Assets" }, { value: "50000" }] } }];
    expect(balanceSheetLines(rows)).toEqual([
      { name: "ASSETS", depth: 0, amount: 50000 },
      { name: "Current Assets", depth: 1, amount: 12345.68 },
      { name: "Business Account", depth: 2, amount: 12345.68 },
    ]);
  });
});

describe("no secrets ever go out", () => {
  const secrets = secretValues({ KLAVIYO_API_KEY: "pk_live_abcdefghijklmnop", NODE_ENV: "production", SHORT_KEY: "x", SESSION_SECRET: "s3cr3t-session-value" });
  it("collects key/secret/token-named values", () => {
    expect(secrets).toEqual(["pk_live_abcdefghijklmnop", "s3cr3t-session-value"]);
  });
  it("refuses output containing one, or a credential pattern", () => {
    expect(() => assertNoSecrets('{"a":"pk_live_abcdefghijklmnop"}', secrets)).toThrow(/secret/);
    expect(() => assertNoSecrets('{"a":"Bearer abcdefghijklmnopqrstuvwxyz123"}', secrets)).toThrow(/credential/);
    expect(() => assertNoSecrets('{"a":"postgres://u:p@host/db"}', secrets)).toThrow(/credential/);
    expect(() => assertNoSecrets('{"revenue":1200}', secrets)).not.toThrow();
  });
});

describe("OAuth rules", () => {
  it("only Claude's callback in production; localhost too on a test server", () => {
    expect(isAllowedRedirect("https://claude.ai/api/mcp/auth_callback", { production: true })).toBe(true);
    expect(isAllowedRedirect("https://claude.com/api/mcp/auth_callback", { production: true })).toBe(true);
    expect(isAllowedRedirect("https://evil.example/cb", { production: true })).toBe(false);
    expect(isAllowedRedirect("http://claude.ai/api/mcp/auth_callback", { production: true })).toBe(false);
    expect(isAllowedRedirect("https://claude.ai.evil.example/cb", { production: true })).toBe(false);
    expect(isAllowedRedirect("http://localhost:6274/oauth/callback", { production: true })).toBe(false);
    expect(isAllowedRedirect("http://localhost:6274/oauth/callback", { production: false })).toBe(true);
  });
  it("secrets are random and stored hashed; redirects carry the code and state", () => {
    const a = newSecret();
    expect(a).not.toBe(newSecret());
    expect(hashSecret(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(redirectWith("https://claude.ai/api/mcp/auth_callback", { code: "c1", state: "s1", error: undefined }))
      .toBe("https://claude.ai/api/mcp/auth_callback?code=c1&state=s1");
  });
});

// Regression (2 Dec 2026): Allow created the code but the Planner's
// form-action 'self' stopped the browser going back to claude.ai.
describe("consent page policy", () => {
  it("lets the Allow form hand back to Claude, and nowhere else on live", () => {
    const live = consentCsp({ production: true });
    expect(live).toMatch(/form-action 'self' https:\/\/claude\.ai https:\/\/claude\.com/);
    expect(live).not.toContain("localhost");
    expect(live).toContain("frame-ancestors 'none'");
    expect(consentCsp({ production: false })).toContain("http://localhost:*");
  });
});
