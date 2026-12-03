/**
 * One-off deliveries (Graeme, 3 Dec 2026) — the database and Claude half of
 * lib/one-off-delivery.ts. Objectives D and F.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { asc, eq } from "drizzle-orm";
import { db, suppliersTable } from "@workspace/db";
import { getClaudeClient, CLAUDE_MODELS } from "./ai/claude";
import { aiMaxTokens, callToolInstruction, pickToolUse, strictTool, toolChoiceFor } from "./ai/claude-calls";
import { ONE_OFF_DELIVERY_TOOL, normaliseOneOffReading, oneOffDeliveryPrompt, type OneOffReading } from "./one-off-delivery";

/** What the stand-in record is called in supplier lists. A label only —
 *  it is found by its is_one_off mark, never by this name. */
const STAND_IN_LABEL = "One-off supplier (name typed on each delivery)";

/**
 * The stand-in supplier every one-off delivery hangs off, made the first
 * time it's needed. Goods-in skips nothing for it: an invoice is expected
 * like any other delivery.
 */
export async function oneOffSupplierId(): Promise<number> {
  const find = () => db.select({ id: suppliersTable.id }).from(suppliersTable)
    .where(eq(suppliersTable.isOneOff, true)).orderBy(asc(suppliersTable.id)).limit(1);
  const [existing] = await find();
  if (existing) return existing.id;
  const [made] = await db.insert(suppliersTable).values({
    name: STAND_IN_LABEL,
    isOneOff: true,
    notes: "Used by Add delivery for one-off suppliers that aren't worth setting up. The real name is typed on each delivery.",
  }).returning({ id: suppliersTable.id });
  return made.id;
}

/** Read who it's from and what's on it off a photo of the paperwork. */
export async function readOneOffDelivery(file: { bytes: Buffer; mime: string }): Promise<OneOffReading> {
  const b64 = file.bytes.toString("base64");
  const block: Anthropic.ContentBlockParam = file.mime === "application/pdf"
    ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64 } }
    : { type: "image", source: { type: "base64", media_type: file.mime as "image/jpeg" | "image/png" | "image/webp", data: b64 } };
  const response = await getClaudeClient().messages.create({
    model: CLAUDE_MODELS.sonnet,
    max_tokens: aiMaxTokens(3000, "low"),
    output_config: { effort: "low" },
    system: callToolInstruction(ONE_OFF_DELIVERY_TOOL.name),
    tool_choice: toolChoiceFor(CLAUDE_MODELS.sonnet, ONE_OFF_DELIVERY_TOOL.name),
    tools: [strictTool(ONE_OFF_DELIVERY_TOOL as unknown as Anthropic.Tool)],
    messages: [{ role: "user", content: [block, { type: "text", text: oneOffDeliveryPrompt() }] }],
  });
  const toolUse = pickToolUse(response, ONE_OFF_DELIVERY_TOOL.name);
  if (!toolUse) throw new Error("nothing read");
  return normaliseOneOffReading(toolUse.input);
}
