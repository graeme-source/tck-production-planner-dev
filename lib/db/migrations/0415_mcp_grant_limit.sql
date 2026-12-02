-- The MCP connector's approval lasts 30 days, however often it's used
-- (Graeme, 2 Dec 2026). Every token carries the end of the approval it came
-- from; refreshes keep it, and after it Claude must ask again (press Connect,
-- Allow). Safe to run twice.
ALTER TABLE mcp_oauth_tokens ADD COLUMN IF NOT EXISTS grant_expires_at TIMESTAMPTZ;
-- Tokens issued before this: their approval runs 30 days from when they were issued.
UPDATE mcp_oauth_tokens SET grant_expires_at = created_at + interval '30 days' WHERE grant_expires_at IS NULL;
