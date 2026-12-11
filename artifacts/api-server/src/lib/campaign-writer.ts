/**
 * Writing a campaign's emails (campaign builder, 11 Dec 2026). Objective I.
 *
 * ONE call writes the whole series, so the emails tell one story from the
 * first to the last instead of repeating each other. The writer is given
 * the rulebook from the settings (Tommy's, editable), the brief, the facts
 * read from Shopify, and what customers were sent in the last 30 days and
 * are due to get in the next 30 — and is told to use only those facts.
 * It writes words only; it sends nothing.
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { CampaignBrief, CampaignEmailText, CampaignSettings, PlannedEmail, ProductFact } from "@workspace/marketing-calendar";
import { londonDayOf } from "@workspace/marketing-calendar";
import { getClaudeClient, CLAUDE_MODELS } from "./ai/claude";
import { aiMaxTokens, pickToolUse, strictTool, toolChoiceFor, withToolInstruction } from "./ai/claude-calls";
import type { RecentSend } from "./campaign-facts";

const TEXT = { type: "string" } as const;
const WRITE_TOOL: Anthropic.Tool = {
  name: "write_campaign_emails",
  description: "Hand back the finished emails for this campaign, one per step, in sending order.",
  input_schema: {
    type: "object" as const,
    properties: {
      narrative: { type: "string", description: "One or two plain sentences: the story the series tells from first email to last, and how it follows on from what was sent recently." },
      emails: {
        type: "array",
        items: {
          type: "object",
          properties: {
            stepKey: { type: "string", description: "The step's key, exactly as given." },
            subject: { ...TEXT, description: "Subject line: one emoji, 45 characters or fewer." },
            previewText: { ...TEXT, description: "Preview text: a NEW hook, not a repeat of the subject, different in every email of the series." },
            headline: { ...TEXT, description: "Two to six words, IN CAPITALS: the strongest true selling point." },
            caption: { ...TEXT, description: "Short caption under the hero photo (a product name or a few words)." },
            body: { ...TEXT, description: "The body, short paragraphs separated by a blank line. NO greeting and NO sign-off: the template already has 'Hi <first name>' above and 'Thanks, TCK' below." },
            heroAlt: { ...TEXT, description: "A plain description of the hero photo for people who can't see it." },
          },
          required: ["stepKey", "subject", "previewText", "headline", "caption", "body", "heroAlt"],
        },
      },
    },
    required: ["narrative", "emails"],
  },
};

const weekday = (day: string) => new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

export function writerPrompt(input: {
  settings: CampaignSettings; brief: CampaignBrief; planned: PlannedEmail[]; products: ProductFact[];
  phaseName: string; phaseOffers: string[]; recent: RecentSend[] | null; today: string;
}): { system: string; user: string } {
  const { settings, brief, planned, products, phaseName, phaseOffers, recent, today } = input;
  const audienceName = (id: string) => settings.audiences.find(a => a.id === id)?.name ?? id;
  const system = [
    "You write marketing emails for The Calzone Kitchen (TCK), a UK business that delivers frozen artisan calzones nationwide.",
    "Follow the TCK email rulebook below exactly. Where the rulebook talks about building, tagging or checking campaigns in Klaviyo, ignore that part: your job is only the words.",
    "HARD RULES:",
    "- Use ONLY the facts given in the brief and the Shopify facts. Never invent a number, a sell-out, a review, a price, a deadline or a customer reaction. If a fact you'd like isn't given, write without it.",
    "- Write the whole series as ONE story: each email moves it on with something new (a new angle, a new piece of information, more urgency as the end nears). No two emails share a subject, a preview text or an opening line.",
    "- Fit with what customers were recently sent and what is lined up: don't contradict it, don't repeat its subject lines, and where it helps, follow on from it naturally.",
    "- Use the SAME emoji in every subject line of the series.",
    "- 'Last chance', 'ends today', 'final day', 'closing today' wording ONLY in an email that sends on the last day. 'Ends tomorrow' only the day before.",
    "- VIP, first-access or Calzone Club wording ONLY in emails whose audience is a members/subscribers audience.",
    "- British English. 'We', never 'I'. Short paragraphs. Lead with the news.",
    "- The body has no greeting and no sign-off, and no links or buttons: the template adds them. Mention the discount code by name only if the brief gives one; say it's applied automatically from the button.",
    "- Product names exactly as Shopify spells them.",
    "",
    "THE TCK EMAIL RULEBOOK",
    settings.rulebook,
  ].join("\n");

  const user = [
    `Today is ${weekday(today)} (${today}).`,
    "",
    "THE CAMPAIGN",
    `Type: ${settings.types[brief.type].label}`,
    `Calendar phase: ${phaseName}${phaseOffers.length ? ` (offers on the phase: ${phaseOffers.join("; ")})` : ""}`,
    `Campaign name: ${brief.campaignName}`,
    `Runs: ${weekday(brief.startDate)} to ${weekday(brief.endDate)}`,
    `Selling point, in the team's words: ${brief.sellingPoint || "(none given)"}`,
    `Offer as customers get it: ${brief.offerText || "(no offer)"}`,
    `Discount code: ${brief.discountCode.trim() || "(none)"}`,
    `Facts you may use: ${brief.facts || "(none given)"}`,
    `Customer review to be shown under the stars (already in the template, do not repeat it in the body): ${brief.reviewQuote ? `"${brief.reviewQuote}" - ${brief.reviewName || "a customer"}` : "(none)"}`,
    "",
    "PRODUCTS (from Shopify, right now)",
    products.length ? products.map(p => `- ${p.title}: ${!p.live ? "NOT live on the website yet" : p.available === 0 ? "live but sold out" : p.available == null ? "live and on sale" : `live, ${p.available} in stock`}`).join("\n") : "(none chosen)",
    "",
    "RECENTLY SENT AND LINED UP (Klaviyo, last 30 days and next 30)",
    recent == null ? "(couldn't be read)" : recent.length ? recent.map(r => `- ${r.date} [${r.status}] ${r.name} | subject: ${r.subject ?? "-"} | preview: ${r.previewText ?? "-"}`).join("\n") : "(nothing)",
    "",
    "THE EMAILS TO WRITE (one each, in this order)",
    ...planned.map((p, i) => `${i + 1}. stepKey "${p.stepKey}" — "${p.stepLabel}", sends ${weekday(londonDayOf(p.sendAt))}${londonDayOf(p.sendAt) === brief.endDate ? " (THE LAST DAY)" : ""}. Goes to: ${p.included.map(audienceName).join(", ") || "nobody yet"}. Purpose: ${p.purpose}`),
  ].join("\n");
  return { system, user };
}

export async function writeCampaignEmails(input: Parameters<typeof writerPrompt>[0]): Promise<{ narrative: string; emails: Map<string, CampaignEmailText> }> {
  const { system, user } = writerPrompt(input);
  const client = getClaudeClient();
  // Medium effort: a series that reads as one story, inside a long rulebook.
  const response = await client.messages.create({
    model: CLAUDE_MODELS.sonnet,
    max_tokens: aiMaxTokens(6000, "medium"),
    output_config: { effort: "medium" },
    system: withToolInstruction(system, WRITE_TOOL.name),
    messages: [{ role: "user", content: user }],
    tools: [strictTool(WRITE_TOOL)],
    tool_choice: toolChoiceFor(CLAUDE_MODELS.sonnet, WRITE_TOOL.name),
  });
  const call = pickToolUse(response, WRITE_TOOL.name);
  if (!call) throw new Error("The writer didn't hand back any emails. Nothing was changed; try again.");
  const out = call.input as { narrative?: string; emails?: Array<CampaignEmailText & { stepKey: string }> };
  const emails = new Map<string, CampaignEmailText>();
  for (const e of out.emails ?? []) {
    emails.set(e.stepKey, {
      subject: String(e.subject ?? "").trim(), previewText: String(e.previewText ?? "").trim(),
      headline: String(e.headline ?? "").trim().toUpperCase(), caption: String(e.caption ?? "").trim(),
      body: String(e.body ?? "").trim(), heroAlt: String(e.heroAlt ?? "").trim(),
    });
  }
  const missing = input.planned.filter(p => !emails.has(p.stepKey)).map(p => p.stepLabel);
  if (missing.length) throw new Error(`The writer missed ${missing.join(", ")}. Nothing was changed; try again.`);
  return { narrative: String(out.narrative ?? "").trim(), emails };
}
