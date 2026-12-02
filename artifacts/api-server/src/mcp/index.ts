/**
 * Mounts the read-only MCP connector (Graeme, 2 Dec 2026) — for Claude's
 * "Add custom connector":
 *
 *   /.well-known/oauth-authorization-server, /.well-known/oauth-protected-resource/mcp,
 *   /register, /authorize, /token, /revoke   OAuth 2.1 (MCP SDK mcpAuthRouter)
 *   /mcp-auth/consent                       sign in + Allow (consent.ts)
 *   /mcp                                    Streamable HTTP, Bearer token only
 *
 * Mounted after the session middleware (the consent page needs the Planner
 * sign-in) and before /api and the SPA. Base URL: MCP_PUBLIC_URL, else
 * APP_URL (https on live), else this server on localhost.
 */
import type { Express, Request, Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { PlannerOAuthProvider } from "./oauth-provider";
import consentRouter from "./consent";
import { buildMcpServer } from "./server";
import { MCP_SCOPE } from "./oauth-rules";

export function mcpBaseUrl(): string {
  const raw = process.env["MCP_PUBLIC_URL"] || process.env["APP_URL"] || `http://localhost:${process.env["PORT"] ?? "3000"}`;
  return raw.replace(/\/+$/, "");
}

export function mountMcp(app: Express): void {
  const base = new URL(mcpBaseUrl());
  const mcpUrl = new URL("/mcp", base);
  const provider = new PlannerOAuthProvider();

  // OAuth: discovery, registration, authorise, token, revoke (with the SDK's
  // own per-endpoint rate limits).
  app.use(mcpAuthRouter({
    provider,
    issuerUrl: base,
    resourceServerUrl: mcpUrl,
    scopesSupported: [MCP_SCOPE],
    resourceName: "TCK Planner (read-only)",
  }));
  app.use("/mcp-auth", rateLimit({ windowMs: 15 * 60_000, max: 60, standardHeaders: true, legacyHeaders: false }), consentRouter);

  // /mcp: 120 a minute per address before auth, 60 a minute per token after.
  const byIp = rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => `mcp:ip:${ipKeyGenerator(req.ip ?? "")}` });
  const byToken = rateLimit({
    windowMs: 60_000, max: 60, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (req) => `mcp:tok:${(req as Request & { auth?: { clientId?: string } }).auth?.clientId ?? ipKeyGenerator(req.ip ?? "")}`,
  });
  const bearer = requireBearerAuth({
    verifier: provider,
    requiredScopes: [MCP_SCOPE],
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
  });

  app.all("/mcp", byIp, bearer, byToken, async (req: Request, res: Response) => {
    if (req.method !== "POST") {
      // Stateless server: no server-sent stream to open, no session to end.
      res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
      return;
    }
    const server = buildMcpServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { void transport.close(); void server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("[mcp] request failed:", err instanceof Error ? err.message : err);
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
    }
  });
}
