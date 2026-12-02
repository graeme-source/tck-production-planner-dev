import { describe, expect, it, vi, beforeEach } from "vitest";

// Graeme, 2 Dec 2026: only his account can authorise the MCP connector, and
// every token use re-checks it. No database here — the store is mocked.
const store = vi.hoisted(() => ({
  users: new Map<number, { email: string | null; active: boolean }>(),
  tokens: new Map<string, { kind: "access" | "refresh"; clientId: string; userId: number; scopes: string[]; resource: string | null; expiresAt: Date; grantExpiresAt?: Date }>(),
  issued: [] as Array<{ grantExpiresAt: Date }>,
  codes: new Map<string, { clientId: string; userId: number; codeChallenge: string; redirectUri: string; scopes: string[]; resource: string | null }>(),
  used: new Set<string>(),
  revoked: [] as string[],
  saved: [] as unknown[],
}));

vi.mock("./oauth-store", () => ({
  userEmail: async (id: number) => store.users.get(id) ?? null,
  findToken: async (raw: string) => store.tokens.get(raw) ?? null,
  findCode: async (clientId: string, code: string) => { const c = store.codes.get(code); return c && c.clientId === clientId ? c : null; },
  useCode: async (code: string) => { if (store.used.has(code)) return false; store.used.add(code); return true; },
  issueTokens: async (a: { grantExpiresAt: Date }) => { store.issued.push(a); return { access: "new-access", refresh: "new-refresh", expiresIn: 3600 }; },
  revokeToken: async (raw: string) => { store.revoked.push(raw); },
  createRequest: async () => "req-1",
  getClient: async () => undefined,
  saveClient: async (c: unknown) => { store.saved.push(c); },
}));

import { FOUNDER_EMAIL } from "@workspace/feature-registry";
import { PlannerOAuthProvider, isConnectorUser } from "./oauth-provider";

const FOUNDER = 1;
const MANAGER = 2;
const LEFT = 3;
const client = { client_id: "claude-1", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] } as never;
const provider = new PlannerOAuthProvider();
const hour = () => new Date(Date.now() + 3600_000);

beforeEach(() => {
  store.users.clear(); store.tokens.clear(); store.codes.clear(); store.used.clear(); store.revoked.length = 0; store.saved.length = 0; store.issued.length = 0;
  store.users.set(FOUNDER, { email: FOUNDER_EMAIL, active: true });
  store.users.set(MANAGER, { email: "manager@example.com", active: true });
  store.users.set(LEFT, { email: FOUNDER_EMAIL, active: false });
});

describe("only the founder's account", () => {
  it("isConnectorUser: founder yes; any other account, or a deactivated one, no", async () => {
    expect(await isConnectorUser(FOUNDER)).toBe(true);
    expect(await isConnectorUser(MANAGER)).toBe(false);
    expect(await isConnectorUser(LEFT)).toBe(false);
    expect(await isConnectorUser(99)).toBe(false);
  });

  it("an access token is accepted for the founder and refused for anyone else", async () => {
    store.tokens.set("tok-founder", { kind: "access", clientId: "claude-1", userId: FOUNDER, scopes: ["planner:read"], resource: null, expiresAt: hour() });
    store.tokens.set("tok-manager", { kind: "access", clientId: "claude-1", userId: MANAGER, scopes: ["planner:read"], resource: null, expiresAt: hour() });
    const ok = await provider.verifyAccessToken("tok-founder");
    expect(ok.extra).toEqual({ userId: FOUNDER });
    await expect(provider.verifyAccessToken("tok-manager")).rejects.toThrow(/can't use the connector/);
    await expect(provider.verifyAccessToken("nonsense")).rejects.toThrow(/Invalid or expired/);
  });

  it("a refresh token can't be used as an access token", async () => {
    store.tokens.set("refresh-1", { kind: "refresh", clientId: "claude-1", userId: FOUNDER, scopes: [], resource: null, expiresAt: hour() });
    await expect(provider.verifyAccessToken("refresh-1")).rejects.toThrow();
  });

  it("a code is exchanged once, for the founder only", async () => {
    store.codes.set("code-f", { clientId: "claude-1", userId: FOUNDER, codeChallenge: "x", redirectUri: "https://claude.ai/api/mcp/auth_callback", scopes: ["planner:read"], resource: null });
    store.codes.set("code-m", { clientId: "claude-1", userId: MANAGER, codeChallenge: "x", redirectUri: "https://claude.ai/api/mcp/auth_callback", scopes: ["planner:read"], resource: null });
    const t = await provider.exchangeAuthorizationCode(client, "code-f", undefined, "https://claude.ai/api/mcp/auth_callback");
    expect(t).toMatchObject({ access_token: "new-access", refresh_token: "new-refresh", token_type: "bearer" });
    await expect(provider.exchangeAuthorizationCode(client, "code-f")).rejects.toThrow(/already used/);
    await expect(provider.exchangeAuthorizationCode(client, "code-m")).rejects.toThrow(/can't use the connector/);
    await expect(provider.exchangeAuthorizationCode({ client_id: "someone-else" } as never, "code-f")).rejects.toThrow(/Invalid or expired/);
  });

  it("refresh tokens rotate, and stop working for anyone who isn't the founder", async () => {
    store.tokens.set("r-f", { kind: "refresh", clientId: "claude-1", userId: FOUNDER, scopes: ["planner:read"], resource: null, expiresAt: hour() });
    store.tokens.set("r-m", { kind: "refresh", clientId: "claude-1", userId: MANAGER, scopes: ["planner:read"], resource: null, expiresAt: hour() });
    await provider.exchangeRefreshToken(client, "r-f");
    expect(store.revoked).toContain("r-f");
    await expect(provider.exchangeRefreshToken(client, "r-m")).rejects.toThrow(/can't use the connector/);
  });

  it("clients can only register Claude's own callback", async () => {
    await expect(provider.clientsStore.registerClient!({ redirect_uris: ["https://evil.example/cb"] } as never)).rejects.toThrow(/redirect_uris/);
    await provider.clientsStore.registerClient!({ client_id: "c2", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] } as never);
    expect(store.saved).toHaveLength(1);
  });
});

// Graeme, 2 Dec 2026: approve again every 30 days, however often it's used.
describe("the 30-day approval", () => {
  it("Allow starts 30 days; a refresh keeps the same end, never extends it", async () => {
    store.codes.set("code-30", { clientId: "claude-1", userId: FOUNDER, codeChallenge: "x", redirectUri: "https://claude.ai/api/mcp/auth_callback", scopes: ["planner:read"], resource: null });
    await provider.exchangeAuthorizationCode(client, "code-30");
    const days = (store.issued[0]!.grantExpiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.99);
    expect(days).toBeLessThanOrEqual(30);
    const end = new Date(Date.now() + 5 * 86_400_000);
    store.tokens.set("r-5", { kind: "refresh", clientId: "claude-1", userId: FOUNDER, scopes: ["planner:read"], resource: null, expiresAt: end, grantExpiresAt: end });
    await provider.exchangeRefreshToken(client, "r-5");
    expect(store.issued[1]!.grantExpiresAt).toEqual(end);
  });
});
