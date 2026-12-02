/**
 * The MCP connector's OAuth rules (Graeme, 2 Dec 2026) — pure, tested.
 * Objective I.
 *
 *   - Only the founder's account can authorise (exact email match, the same
 *     isFounderEmail rule as the rest of the Planner).
 *   - Claude may only be sent back to Claude: https on claude.ai / claude.com.
 *     A local test server also allows http://localhost / 127.0.0.1 (the MCP
 *     Inspector); live never does.
 *   - Codes and tokens are random 256-bit values, stored only as SHA-256
 *     hashes, with short lives: code 10 min, access 1 hour, refresh 30 days
 *     (rotated on every use).
 */
import { createHash, randomBytes } from "crypto";

export const CODE_TTL_S = 10 * 60;
export const REQUEST_TTL_S = 15 * 60;
export const ACCESS_TTL_S = 60 * 60;
export const REFRESH_TTL_S = 30 * 24 * 60 * 60;
export const MCP_SCOPE = "planner:read";

export function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSecret(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

const CLAUDE_HOSTS = new Set(["claude.ai", "claude.com", "www.claude.ai", "www.claude.com"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** May Claude (or, on a test server, the Inspector) be sent back here? */
export function isAllowedRedirect(uri: string, opts: { production: boolean }): boolean {
  let u: URL;
  try { u = new URL(uri); } catch { return false; }
  if (u.username || u.password || u.hash) return false;
  if (u.protocol === "https:" && CLAUDE_HOSTS.has(u.hostname)) return true;
  if (!opts.production && (u.protocol === "http:" || u.protocol === "https:") && LOCAL_HOSTS.has(u.hostname)) return true;
  return false;
}

/** Where to send the browser back to with a code or an error. */
export function redirectWith(redirectUri: string, params: Record<string, string | undefined>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  return u.toString();
}

/** Seconds from now → a Date; and whether a stored expiry has passed. */
export const inSeconds = (s: number, now = Date.now()) => new Date(now + s * 1000);
export const expired = (at: Date | string, now = Date.now()) => new Date(at).getTime() <= now;
