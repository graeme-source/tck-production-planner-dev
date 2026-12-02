/**
 * The investor report's AI help (Graeme, 2 Dec 2026: "suggest to me things
 * that we can include and exclude", "design the narrative in the report
 * based on the data"). Reads only totals — no customer is named — and
 * Graeme's own notes; drafts each page's words in his voice for him to
 * edit. Nothing it writes goes into the report until he chooses it.
 *
 * Quality rules it's held to: only the report's own figures, printed the
 * report's way (£119.5K); nothing that happened unless his notes say so —
 * where a detail only he knows is needed, it leaves [square brackets],
 * which stop the final PDF until they're filled. Objective I.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type Anthropic from "@anthropic-ai/sdk";
import {
  highlights, kMoney, monthName, pct1, periodLabel, pounds2, previousPeriod, lastYearPeriod, shortPeriodLabel,
  sectionText, sectionTitle, yearToDate,
  type Period, type ReportNumbers, type Section, type Totals,
} from "@workspace/investor-report";
import { CLAUDE_MODELS, getClaudeClient } from "./ai/claude";
import { aiMaxTokens, pickToolUse, toolChoiceFor, wasRefused, withToolInstruction } from "./ai/claude-calls";

const PAST = path.resolve(import.meta.dirname, "../../assets/investor-report/past-reports.md");

export const SuggestionsSchema = z.object({
  storyline: z.string(),
  include: z.array(z.object({ text: z.string(), why: z.string() })),
  leave_out: z.array(z.object({ text: z.string(), why: z.string() })),
  drafts: z.array(z.object({
    section_id: z.string(),
    panel: z.number().int().min(0).max(1).optional(),
    heading: z.string().optional(),
    body: z.string(),
  })),
});
export type Suggestions = z.infer<typeof SuggestionsSchema> & { madeAt: string };

const TOOL = "report_suggestions";

const tool: Anthropic.Tool = {
  name: TOOL,
  description: "Return the storyline, what to include and leave out, and a draft for each page that has words.",
  input_schema: {
    type: "object",
    properties: {
      storyline: { type: "string", description: "One or two sentences: the story of this period for investors." },
      include: { type: "array", items: { type: "object", properties: { text: { type: "string" }, why: { type: "string" } }, required: ["text", "why"] }, description: "Points worth putting in, most important first (3-7)." },
      leave_out: { type: "array", items: { type: "object", properties: { text: { type: "string" }, why: { type: "string" } }, required: ["text", "why"] }, description: "Things in the numbers or notes better left out, or not worth the space (0-4)." },
      drafts: {
        type: "array",
        description: "One draft per page that has words, by section_id. For a text page with two boxes, one draft per box (panel 0 or 1).",
        items: {
          type: "object",
          properties: {
            section_id: { type: "string" },
            panel: { type: "integer", description: "Text pages only: which box, 0 or 1." },
            heading: { type: "string", description: "Only if the heading should change (CAPITALS, like WHAT'S CHANGED?)." },
            body: { type: "string", description: "The words. Paragraphs separated by a blank line; '## HEADING' lines for subheadings." },
          },
          required: ["section_id", "body"],
        },
      },
    },
    required: ["storyline", "include", "leave_out", "drafts"],
  },
};

function totalsLine(label: string, t: Totals): string {
  if (!t.complete) return `${label}: incomplete (QuickBooks doesn't cover every month)`;
  return `${label}: revenue ${kMoney(t.revenue)}, gross profit ${kMoney(t.grossProfit)} (${pct1(t.grossMargin)}), operating profit ${kMoney(t.operatingProfit)} (${pct1(t.operatingMargin)}), net profit ${kMoney(t.netProfit)}, ad spend ${kMoney(t.adSpend)}, production labour ${kMoney(t.labour)}`
    + (t.aov != null ? `, AOV ${pounds2(t.aov)}` : "")
    + (t.paidOrders != null ? `, paid orders ${t.paidOrders.toLocaleString("en-GB")}` : "")
    + (t.newCustomers != null ? `, new customers ${t.newCustomers.toLocaleString("en-GB")}` : "")
    + (t.subscriptionOrders != null ? `, subscription orders ${t.subscriptionOrders.toLocaleString("en-GB")}` : "");
}

/** The numbers, as the AI sees them: totals and months, nothing personal. */
export function factsForPrompt(n: ReportNumbers, p: Period): string {
  const prev = previousPeriod(p);
  const ly = lastYearPeriod(p);
  const ytd = yearToDate(p);
  const months = n.ytdMonths.length >= n.periodMonths.length ? n.ytdMonths : n.periodMonths;
  const rows = [...new Map([...months, ...n.periodMonths].map(m => [m.month, m])).values()].sort((a, b) => a.month.localeCompare(b.month));
  return [
    `THIS REPORT: ${periodLabel(p.from, p.to)}`,
    totalsLine(`This period (${shortPeriodLabel(p.from, p.to)})`, n.period),
    totalsLine(`Period before (${shortPeriodLabel(prev.from, prev.to)})`, n.previous),
    totalsLine(`Same months last year (${shortPeriodLabel(ly.from, ly.to)})`, n.lastYear),
    totalsLine(`Year to date (${shortPeriodLabel(ytd.from, ytd.to)})`, n.ytd),
    "",
    "BY MONTH (revenue / gross margin / operating profit / AOV / paid orders):",
    ...rows.map(m => `${monthName(m.month)} ${m.month.slice(0, 4)}: ${kMoney(m.revenue)} / ${m.revenue ? pct1((m.grossProfit / m.revenue) * 100) : "—"} / ${kMoney(m.operatingProfit)}`
      + ` / ${m.salesRevenue != null && m.paidOrders ? pounds2(m.salesRevenue / m.paidOrders) : "—"} / ${m.paidOrders ?? "—"}`),
    "",
    "WHAT STANDS OUT (worked out from the numbers):",
    ...highlights(n, p).map(h => `- ${h.text}`),
  ].join("\n");
}

function sectionsForPrompt(sections: readonly Section[]): string {
  return sections.filter(s => s.include).map(s => {
    const base = `- section_id "${s.id}" — ${s.kind} page "${sectionTitle(s)}"`;
    if (s.kind === "text") return `${base}, ${s.panels.length} box(es): ${s.panels.map((p, i) => `[panel ${i}] heading "${p.heading}"${p.body.trim() ? `, current words:\n${indent(p.body)}` : ", no words yet"}`).join("; ")}`;
    if (s.kind === "stats") return `${base}: a box of words above the number tiles (${s.tiles.join(", ")})${s.body.trim() ? `, current words:\n${indent(s.body)}` : ", no words yet"}`;
    if (s.kind === "pnl") return `${base}: the bar chart; words beside it are optional${s.sideBody.trim() ? `, current words:\n${indent(s.sideBody)}` : " (none — only draft if it really helps)"}`;
    const t = sectionText(s);
    if (s.kind === "letter" || s.kind === "final_note") return `${base}${t.trim() ? `, current words:\n${indent(t)}` : ", no words yet"}`;
    return `${base} (no words to draft)`;
  }).join("\n");
}

const indent = (t: string) => t.split("\n").map(l => `    ${l}`).join("\n");

const SYSTEM = `You help Graeme Carter, founder of The Calzone Kitchen (a UK company making and delivering frozen calzones direct to consumers, plus some wholesale), write his quarterly report to the crowdfunding investors who own shares in the business.

How the report must read:
- Graeme's own voice: plain, honest, warm and direct, British English. Short paragraphs. No hype, no jargon, no exclamation marks, no emojis. Read his past reports below and match them.
- Honest with bad news: say what happened, why, and what is being done. Never spin a loss as a win.
- Figures: use ONLY the figures in THE NUMBERS, written the report's way — £119.5K, -£7.7K, 33.8%. Never invent, estimate or round to a different figure. Operating profit is before depreciation, interest and other costs, as on the P&L chart.
- Events: mention nothing that happened (launches, hires, partners, problems) unless Graeme's notes say it. Where a page needs a detail only he can know, write it in [square brackets], e.g. [name the new wholesale partner] — he'll fill it in.
- Reasons: say WHY a number moved only with a reason from Graeme's notes, in his notes' own terms. Don't add causes, intentions or judgements of your own ("that was planned", "helped by premium recipes", "the factory can handle anything"). If a big move has no reason in the notes, state the move and leave [why — add the reason] for him.
- Length: each page is one A4 landscape page. Letter: 4-6 short paragraphs (about 230-300 words). A box of words above number tiles: 2-3 short paragraphs (under 110 words). Other text boxes: under 260 words for a page with one box, under 120 words each with two. Final note: 3-5 short paragraphs including the sign-off ("Thanks again," / "All the best," / "Graeme" as in July).
- The letter opens after "Dear Investors," (already printed) and ends before "Kind regards," (already printed) — draft only the paragraphs in between.
- Subheadings in a box are lines starting "## " in CAPITALS (as SHORT TERM / LONG TERM).
- Text already on a page that was carried over from the last report: keep it if it still holds, refresh it if the numbers or notes change it.`;

export async function suggestForReport(input: {
  period: Period;
  numbers: ReportNumbers;
  sections: readonly Section[];
  notes: string;
  lastReportText: string | null;
}): Promise<Suggestions> {
  const past = readFileSync(PAST, "utf8");
  const user = [
    "THE NUMBERS",
    factsForPrompt(input.numbers, input.period),
    "",
    "GRAEME'S NOTES FOR THIS PERIOD (what happened — the only source for events):",
    input.notes.trim() || "(none given — keep to what the numbers show, and use [square brackets] where he should add what happened)",
    "",
    "THE PAGES IN THIS REPORT",
    sectionsForPrompt(input.sections),
    "",
    input.lastReportText ? `THE LAST REPORT MADE IN THE PLANNER (for continuity — what was promised last time):\n${input.lastReportText}\n` : "",
    "HIS PAST REPORTS (voice and tone only; their numbers are out of date)",
    past,
  ].join("\n");

  const model = CLAUDE_MODELS.opus;
  const msg = await getClaudeClient().messages.create({
    model,
    max_tokens: aiMaxTokens(7000, "medium"),
    system: withToolInstruction(SYSTEM, TOOL),
    tools: [tool],
    tool_choice: toolChoiceFor(model, TOOL),
    output_config: { effort: "medium" },
    messages: [{ role: "user", content: user }],
  } as Anthropic.MessageCreateParamsNonStreaming);
  if (wasRefused(msg)) throw new Error("The AI declined to draft this report.");
  const use = pickToolUse(msg, TOOL);
  if (!use) throw new Error("The AI didn't return suggestions. Try again.");
  const parsed = SuggestionsSchema.safeParse(use.input);
  if (!parsed.success) throw new Error("The AI's suggestions came back incomplete. Try again.");
  const ids = new Set(input.sections.map(s => s.id));
  return { ...parsed.data, drafts: parsed.data.drafts.filter(d => ids.has(d.section_id)), madeAt: new Date().toISOString() };
}
