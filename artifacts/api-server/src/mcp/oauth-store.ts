/**
 * The MCP connector's OAuth storage (Graeme, 2 Dec 2026; migration 0414).
 * Codes and tokens are kept only as hashes (oauth-rules.ts hashSecret).
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { cappedExpiry, hashSecret, inSeconds, newSecret, ACCESS_TTL_S, CODE_TTL_S, REFRESH_TTL_S, REQUEST_TTL_S } from "./oauth-rules";

// ── Clients ────────────────────────────────────────────────────────────────

export async function getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
  const r = await db.execute<{ client_info: OAuthClientInformationFull }>(sql`SELECT client_info FROM mcp_oauth_clients WHERE client_id = ${clientId}`);
  return r.rows[0]?.client_info;
}

export async function saveClient(info: OAuthClientInformationFull): Promise<void> {
  await db.execute(sql`
    INSERT INTO mcp_oauth_clients (client_id, client_info) VALUES (${info.client_id}, ${JSON.stringify(info)}::jsonb)
    ON CONFLICT (client_id) DO UPDATE SET client_info = EXCLUDED.client_info
  `);
}

// ── Pending authorisations (waiting for Allow) ───────────────────────────

export interface RequestParams {
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  scopes: string[];
  resource?: string;
}

export async function createRequest(clientId: string, params: RequestParams): Promise<string> {
  const id = newSecret();
  await db.execute(sql`
    INSERT INTO mcp_oauth_requests (id, client_id, params, expires_at)
    VALUES (${id}, ${clientId}, ${JSON.stringify(params)}::jsonb, ${inSeconds(REQUEST_TTL_S).toISOString()})
  `);
  return id;
}

export async function getOpenRequest(id: string): Promise<{ clientId: string; params: RequestParams } | null> {
  const r = await db.execute<{ client_id: string; params: RequestParams }>(sql`
    SELECT client_id, params FROM mcp_oauth_requests
     WHERE id = ${id} AND decided_at IS NULL AND expires_at > now()
  `);
  const row = r.rows[0];
  return row ? { clientId: row.client_id, params: row.params } : null;
}

/** Marks it decided; false when it was already decided or has expired. */
export async function decideRequest(id: string): Promise<boolean> {
  const r = await db.execute(sql`
    UPDATE mcp_oauth_requests SET decided_at = now()
     WHERE id = ${id} AND decided_at IS NULL AND expires_at > now()
  `);
  return (r as unknown as { rowCount?: number }).rowCount === 1;
}

// ── Codes ──────────────────────────────────────────────────────────────────

export async function createCode(args: { clientId: string; userId: number; params: RequestParams }): Promise<string> {
  const code = newSecret();
  await db.execute(sql`
    INSERT INTO mcp_oauth_codes (code_hash, client_id, user_id, code_challenge, redirect_uri, scopes, resource, expires_at)
    VALUES (${hashSecret(code)}, ${args.clientId}, ${args.userId}, ${args.params.codeChallenge}, ${args.params.redirectUri},
            ${`{${args.params.scopes.map(s => `"${s.replace(/"/g, "")}"`).join(",")}}`}::text[], ${args.params.resource ?? null},
            ${inSeconds(CODE_TTL_S).toISOString()})
  `);
  return code;
}

export interface CodeRow {
  clientId: string; userId: number; codeChallenge: string; redirectUri: string; scopes: string[]; resource: string | null;
}

/** An unused, unexpired code for this client. */
export async function findCode(clientId: string, code: string): Promise<CodeRow | null> {
  const r = await db.execute<{ client_id: string; user_id: number; code_challenge: string; redirect_uri: string; scopes: string[]; resource: string | null }>(sql`
    SELECT client_id, user_id, code_challenge, redirect_uri, scopes, resource FROM mcp_oauth_codes
     WHERE code_hash = ${hashSecret(code)} AND client_id = ${clientId} AND used_at IS NULL AND expires_at > now()
  `);
  const row = r.rows[0];
  return row ? { clientId: row.client_id, userId: Number(row.user_id), codeChallenge: row.code_challenge, redirectUri: row.redirect_uri, scopes: row.scopes ?? [], resource: row.resource } : null;
}

/** One use only: true when this call used it. */
export async function useCode(code: string): Promise<boolean> {
  const r = await db.execute(sql`UPDATE mcp_oauth_codes SET used_at = now() WHERE code_hash = ${hashSecret(code)} AND used_at IS NULL`);
  return (r as unknown as { rowCount?: number }).rowCount === 1;
}

// ── Tokens ─────────────────────────────────────────────────────────────────

export interface TokenRow { kind: "access" | "refresh"; clientId: string; userId: number; scopes: string[]; resource: string | null; expiresAt: Date; grantExpiresAt: Date }

/** New access + refresh tokens, neither outliving the approval they come from. */
export async function issueTokens(args: { clientId: string; userId: number; scopes: string[]; resource: string | null; grantExpiresAt: Date }) {
  const access = newSecret();
  const refresh = newSecret();
  const scopes = `{${args.scopes.map(s => `"${s.replace(/"/g, "")}"`).join(",")}}`;
  const accessEnd = cappedExpiry(ACCESS_TTL_S, args.grantExpiresAt);
  const refreshEnd = cappedExpiry(REFRESH_TTL_S, args.grantExpiresAt);
  const grant = args.grantExpiresAt.toISOString();
  await db.execute(sql`
    INSERT INTO mcp_oauth_tokens (token_hash, kind, client_id, user_id, scopes, resource, expires_at, grant_expires_at) VALUES
      (${hashSecret(access)}, 'access', ${args.clientId}, ${args.userId}, ${scopes}::text[], ${args.resource}, ${accessEnd.toISOString()}, ${grant}),
      (${hashSecret(refresh)}, 'refresh', ${args.clientId}, ${args.userId}, ${scopes}::text[], ${args.resource}, ${refreshEnd.toISOString()}, ${grant})
  `);
  return { access, refresh, expiresIn: Math.max(1, Math.round((accessEnd.getTime() - Date.now()) / 1000)) };
}

/** A live (unrevoked, unexpired) token. */
export async function findToken(raw: string): Promise<TokenRow | null> {
  const r = await db.execute<{ kind: "access" | "refresh"; client_id: string; user_id: number; scopes: string[]; resource: string | null; expires_at: string; grant_expires_at: string | null; created_at: string }>(sql`
    SELECT kind, client_id, user_id, scopes, resource, expires_at, grant_expires_at, created_at FROM mcp_oauth_tokens
     WHERE token_hash = ${hashSecret(raw)} AND revoked_at IS NULL AND expires_at > now()
       AND (grant_expires_at IS NULL OR grant_expires_at > now())
  `);
  const row = r.rows[0];
  if (!row) return null;
  // A token from before the approval limit: 30 days from when it was issued.
  const grant = row.grant_expires_at ? new Date(row.grant_expires_at) : new Date(new Date(row.created_at).getTime() + 30 * 86_400_000);
  return { kind: row.kind, clientId: row.client_id, userId: Number(row.user_id), scopes: row.scopes ?? [], resource: row.resource, expiresAt: new Date(row.expires_at), grantExpiresAt: grant };
}

export async function revokeToken(raw: string): Promise<void> {
  await db.execute(sql`UPDATE mcp_oauth_tokens SET revoked_at = now() WHERE token_hash = ${hashSecret(raw)} AND revoked_at IS NULL`);
}

// ── Who ────────────────────────────────────────────────────────────────────

export async function userEmail(userId: number): Promise<{ email: string | null; active: boolean } | null> {
  const r = await db.execute<{ email: string | null; is_active: boolean }>(sql`SELECT email, is_active FROM app_users WHERE id = ${userId}`);
  const row = r.rows[0];
  return row ? { email: row.email, active: row.is_active !== false } : null;
}

// ── The tool-call log ──────────────────────────────────────────────────────

export async function logToolCall(e: { userId: number | null; clientId: string | null; tool: string; params: unknown; ok: boolean; error: string | null; ms: number }): Promise<void> {
  try {
    await db.execute(sql`
      INSERT INTO mcp_tool_calls (user_id, client_id, tool, params, ok, error, ms)
      VALUES (${e.userId}, ${e.clientId}, ${e.tool}, ${JSON.stringify(e.params ?? {})}::jsonb, ${e.ok}, ${e.error}, ${Math.round(e.ms)})
    `);
  } catch (err) {
    console.error("[mcp] tool-call log failed:", err instanceof Error ? err.message : err);
  }
}
