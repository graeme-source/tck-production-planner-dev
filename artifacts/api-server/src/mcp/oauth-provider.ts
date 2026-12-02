/**
 * The Planner as its own OAuth 2.1 authorisation server for the MCP
 * connector (Graeme, 2 Dec 2026). The MCP SDK's mcpAuthRouter does the
 * protocol — discovery, dynamic client registration, PKCE (S256) checks,
 * the token and revoke endpoints; this supplies the storage and the rules:
 *
 *   - authorize: parks the request and sends the browser to the consent page
 *     (consent.ts), where the founder signs in and presses Allow;
 *   - only the founder's account ever gets a code, and every token use
 *     re-checks that the account is still the founder's and still active;
 *   - redirect URIs are Claude's own (oauth-rules.ts);
 *   - refresh tokens rotate: using one revokes it.
 */
import type { Response } from "express";
import type { OAuthServerProvider, AuthorizationParams } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { InvalidClientMetadataError, InvalidGrantError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { isFounderEmail } from "../lib/founder-email";
import { isAllowedRedirect, inSeconds, GRANT_DAYS, MCP_SCOPE } from "./oauth-rules";
import {
  createRequest, findCode, findToken, getClient, issueTokens, revokeToken, saveClient, useCode, userEmail,
} from "./oauth-store";

const production = () => process.env["NODE_ENV"] === "production";

/** Is this Planner user allowed to use the connector right now? */
export async function isConnectorUser(userId: number): Promise<boolean> {
  const u = await userEmail(userId);
  return !!u && u.active && isFounderEmail(u.email);
}

const clientsStore: OAuthRegisteredClientsStore = {
  getClient: (id) => getClient(id),
  async registerClient(client) {
    const uris = client.redirect_uris ?? [];
    if (uris.length === 0 || !uris.every(u => isAllowedRedirect(String(u), { production: production() }))) {
      throw new InvalidClientMetadataError("redirect_uris must be Claude's own callback addresses");
    }
    const full = client as OAuthClientInformationFull;
    await saveClient(full);
    return full;
  },
};

export class PlannerOAuthProvider implements OAuthServerProvider {
  get clientsStore(): OAuthRegisteredClientsStore { return clientsStore; }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    if (!isAllowedRedirect(params.redirectUri, { production: production() })) {
      res.status(400).send("That redirect address isn't allowed.");
      return;
    }
    const id = await createRequest(client.client_id, {
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      state: params.state,
      // One scope, whatever is asked for: everything is read-only.
      scopes: [MCP_SCOPE],
      resource: params.resource?.href,
    });
    res.redirect(302, `/mcp-auth/consent?r=${encodeURIComponent(id)}`);
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    const row = await findCode(client.client_id, code);
    if (!row) throw new InvalidGrantError("Invalid or expired authorisation code");
    return row.codeChallenge;
  }

  async exchangeAuthorizationCode(client: OAuthClientInformationFull, code: string, _verifier?: string, redirectUri?: string): Promise<OAuthTokens> {
    // PKCE is checked by the SDK before this runs (challengeForAuthorizationCode).
    const row = await findCode(client.client_id, code);
    if (!row) throw new InvalidGrantError("Invalid or expired authorisation code");
    if (redirectUri && redirectUri !== row.redirectUri) throw new InvalidGrantError("redirect_uri doesn't match");
    if (!(await useCode(code))) throw new InvalidGrantError("Authorisation code already used");
    if (!(await isConnectorUser(row.userId))) throw new InvalidGrantError("This account can't use the connector");
    // Pressing Allow starts a 30-day approval.
    const t = await issueTokens({ clientId: client.client_id, userId: row.userId, scopes: row.scopes, resource: row.resource, grantExpiresAt: inSeconds(GRANT_DAYS * 86_400) });
    return { access_token: t.access, token_type: "bearer", expires_in: t.expiresIn, refresh_token: t.refresh, scope: row.scopes.join(" ") };
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string): Promise<OAuthTokens> {
    const row = await findToken(refreshToken);
    if (!row || row.kind !== "refresh" || row.clientId !== client.client_id) throw new InvalidGrantError("Invalid refresh token");
    await revokeToken(refreshToken); // rotate
    if (!(await isConnectorUser(row.userId))) throw new InvalidGrantError("This account can't use the connector");
    // A refresh keeps the approval's end date — it never extends it.
    const t = await issueTokens({ clientId: client.client_id, userId: row.userId, scopes: row.scopes, resource: row.resource, grantExpiresAt: row.grantExpiresAt });
    return { access_token: t.access, token_type: "bearer", expires_in: t.expiresIn, refresh_token: t.refresh, scope: row.scopes.join(" ") };
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const row = await findToken(token);
    if (!row || row.kind !== "access") throw new InvalidTokenError("Invalid or expired token");
    if (!(await isConnectorUser(row.userId))) throw new InvalidTokenError("This account can't use the connector");
    return {
      token,
      clientId: row.clientId,
      scopes: row.scopes,
      expiresAt: Math.floor(row.expiresAt.getTime() / 1000),
      resource: row.resource ? new URL(row.resource) : undefined,
      extra: { userId: row.userId },
    };
  }

  async revokeToken(_client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    await revokeToken(request.token);
  }
}
