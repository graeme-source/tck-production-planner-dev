-- The Planner's read-only MCP connector for Claude (Graeme, 2 Dec 2026).
-- Objective I. Safe to run twice.
--
-- OAuth 2.1 (PKCE, dynamic client registration) with the Planner as its own
-- authorisation server — only the founder's account can authorise. Codes
-- and tokens are stored only as SHA-256 hashes; the raw values exist only in
-- the response that hands them to Claude.

-- Clients registered by Claude (dynamic client registration). client_info is
-- the registration as the MCP SDK stores and reads it back.
CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
  client_id   TEXT PRIMARY KEY,
  client_info JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- An authorisation waiting for the founder to sign in and press Allow.
CREATE TABLE IF NOT EXISTS mcp_oauth_requests (
  id          TEXT PRIMARY KEY,               -- random, in the consent page URL
  client_id   TEXT NOT NULL,
  params      JSONB NOT NULL,                 -- redirectUri, codeChallenge, state, scopes, resource
  expires_at  TIMESTAMPTZ NOT NULL,
  decided_at  TIMESTAMPTZ
);

-- Authorisation codes: one use, ten minutes.
CREATE TABLE IF NOT EXISTS mcp_oauth_codes (
  code_hash      TEXT PRIMARY KEY,
  client_id      TEXT NOT NULL,
  user_id        INTEGER NOT NULL,
  code_challenge TEXT NOT NULL,
  redirect_uri   TEXT NOT NULL,
  scopes         TEXT[] NOT NULL DEFAULT '{}',
  resource       TEXT,
  expires_at     TIMESTAMPTZ NOT NULL,
  used_at        TIMESTAMPTZ
);

-- Access tokens (1 hour) and refresh tokens (30 days, rotated on use).
CREATE TABLE IF NOT EXISTS mcp_oauth_tokens (
  token_hash  TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  client_id   TEXT NOT NULL,
  user_id     INTEGER NOT NULL,
  scopes      TEXT[] NOT NULL DEFAULT '{}',
  resource    TEXT,
  expires_at  TIMESTAMPTZ NOT NULL,
  revoked_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_oauth_tokens_user_idx ON mcp_oauth_tokens (user_id, kind);

-- Every tool call: who, which tool, the parameters, how it went.
CREATE TABLE IF NOT EXISTS mcp_tool_calls (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER,
  client_id   TEXT,
  tool        TEXT NOT NULL,
  params      JSONB NOT NULL DEFAULT '{}'::jsonb,
  ok          BOOLEAN NOT NULL,
  error       TEXT,
  ms          INTEGER NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_tool_calls_created_idx ON mcp_tool_calls (created_at);
