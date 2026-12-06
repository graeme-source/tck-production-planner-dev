/**
 * The MCP server behind /mcp (Graeme, 2 Dec 2026). Stateless: a fresh server
 * per request. Every tool is read-only (annotated readOnlyHint), runs under a
 * 25-second limit, is logged (who, which tool, the parameters, how it went),
 * and its output is checked for secrets before it leaves. Errors go back as
 * plain words — never a stack or an internal message.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { TOOLS, ToolInputError, type ToolDef } from "./tools";
import { assertNoSecrets, secretValues } from "./tool-shapes";
import { logToolCall } from "./oauth-store";

export const TOOL_TIMEOUT_MS = 25_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}

/** What the caller is told when a tool fails — never the internal error. */
export function publicError(err: unknown): string {
  if (err instanceof ToolInputError) return err.message;
  const msg = err instanceof Error ? err.message : "";
  if (msg === "timeout") return "That took too long — try a shorter date range.";
  if (/QuickBooks|qbo/i.test(msg)) return "QuickBooks couldn't be read just now.";
  if (/Refused: the output/.test(msg)) return "That result was withheld for safety.";
  return "That couldn't be read just now — try again shortly.";
}

/** Run one tool the safe way; exported for tests. */
export async function runTool(tool: ToolDef, args: Record<string, unknown>, who: { userId: number | null; clientId: string | null }) {
  const started = Date.now();
  try {
    const out = await withTimeout(tool.run(args), TOOL_TIMEOUT_MS);
    const json = JSON.stringify(out);
    assertNoSecrets(json, secretValues(process.env));
    await logToolCall({ ...who, tool: tool.name, params: args, ok: true, error: null, ms: Date.now() - started });
    return { content: [{ type: "text" as const, text: json }] };
  } catch (err) {
    const internal = err instanceof Error ? err.message : String(err);
    console.warn(`[mcp] ${tool.name} failed:`, internal);
    await logToolCall({ ...who, tool: tool.name, params: args, ok: false, error: internal.slice(0, 500), ms: Date.now() - started });
    return { isError: true, content: [{ type: "text" as const, text: publicError(err) }] };
  }
}

export function buildMcpServer(): McpServer {
  const server = new McpServer({ name: "tck-planner", version: "1.0.0" }, {
    instructions: "Read-only access to The Calzone Kitchen's Planner. Ready-made figures: P&L, balance sheet, cash, sales, cohorts, production, ads, email and packaging stock. For anything else the Planner records, use describe_data to find the table and run_query to read it (one SELECT, read only). No customer contact details, passwords or keys are ever returned. Each result starts with a one-line summary. Call list_available_data if unsure what's covered.",
  });
  for (const tool of TOOLS) {
    server.registerTool(tool.name, {
      title: tool.title,
      description: tool.description,
      inputSchema: tool.input,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (args: Record<string, unknown>, extra) => {
      const auth = extra.authInfo;
      const userId = typeof auth?.extra?.["userId"] === "number" ? (auth.extra["userId"] as number) : null;
      return runTool(tool, args ?? {}, { userId, clientId: auth?.clientId ?? null });
    });
  }
  return server;
}
