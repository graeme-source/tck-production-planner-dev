/**
 * Creating a campaign's emails in Klaviyo as DRAFTS (campaign builder,
 * 11 Dec 2026). Objectives I and F.
 *
 * The safety rules, all enforced here:
 *   - Nothing in this file schedules or sends. A campaign is created with
 *     its send time filled in, which in Klaviyo is still a draft until a
 *     person presses Schedule there. The send-job call is never made.
 *   - A Klaviyo campaign is only ever changed or deleted if (a) the
 *     Planner created it (its id is stored on the Planner's email) and
 *     (b) Klaviyo says it is still a Draft at that moment. Anything
 *     scheduled, sending or sent is left exactly as it is.
 *   - It uses the Planner's write key ("TCK Planner 2"); the read-only key
 *     can't do any of this.
 *
 * The email's design is TCK's own template (settings.generalTemplateId),
 * read from Klaviyo each time and filled with the email's words
 * (campaign-template-fill.ts).
 */
import { createHash } from "node:crypto";
import type { CampaignSettings } from "@workspace/marketing-calendar";
import type { MarketingCampaignEmail } from "@workspace/db";
import { assignTemplateToMessage, createEmailTemplate, getSurveysKlaviyoKey, klaviyoFetch } from "./klaviyo";
import { getKlaviyoKey } from "./klaviyo-campaign-calendar";
import { fillGeneralTemplate } from "./campaign-template-fill";

type Email = Pick<MarketingCampaignEmail,
  "name" | "subject" | "previewText" | "headline" | "caption" | "body" | "heroAlt" | "heroImageUrl"
  | "reviewQuote" | "reviewName" | "linkUrl" | "included" | "excluded" | "sendAt" | "klaviyoCampaignId" | "klaviyoMessageId">;

/** Fingerprint of everything that goes to Klaviyo: differs from the stored
 *  one = the Planner has changes Klaviyo doesn't have yet. */
export function pushFingerprint(e: Email, settings: Pick<CampaignSettings, "senderName" | "senderEmail" | "generalTemplateId" | "siteUrl">): string {
  return createHash("sha256").update(JSON.stringify([
    e.name, e.subject, e.previewText, e.headline, e.caption, e.body, e.heroAlt, e.heroImageUrl, e.reviewQuote, e.reviewName,
    e.linkUrl, e.included, e.excluded, e.sendAt.toISOString(), settings.senderName, settings.senderEmail, settings.generalTemplateId, settings.siteUrl,
  ])).digest("hex").slice(0, 32);
}

const isMissing = (err: unknown) => err instanceof Error && /^Klaviyo 404:/.test(err.message);

// ── The template ───────────────────────────────────────────────────────────
let templateCache: { id: string; html: string; at: number } | null = null;

/** TCK's template as Klaviyo has it now (kept 5 minutes). Either key can read it. */
export async function loadGeneralTemplate(templateId: string): Promise<string> {
  if (templateCache && templateCache.id === templateId && Date.now() - templateCache.at < 5 * 60_000) return templateCache.html;
  const key = (await getSurveysKlaviyoKey()) ?? (await getKlaviyoKey());
  if (!key) throw new Error("Klaviyo isn't connected.");
  const r = await klaviyoFetch<{ data?: { attributes?: { html?: string | null } } }>(
    key, `/api/templates/${encodeURIComponent(templateId)}?fields[template]=html`);
  const html = r.data?.attributes?.html;
  if (!html) throw new Error("The email template in Klaviyo came back empty.");
  templateCache = { id: templateId, html, at: Date.now() };
  return html;
}

export function emailHtml(templateHtml: string, e: Email, settings: Pick<CampaignSettings, "siteUrl">): { html: string; missing: string[] } {
  return fillGeneralTemplate(templateHtml, {
    headline: e.headline, caption: e.caption, body: e.body, heroAlt: e.heroAlt, heroImageUrl: e.heroImageUrl,
    reviewQuote: e.reviewQuote, reviewName: e.reviewName, linkUrl: e.linkUrl, siteUrl: settings.siteUrl,
  });
}

// ── Klaviyo's side ─────────────────────────────────────────────────────────
/** "Draft" | "Scheduled" | … as Klaviyo has it now; "gone" when deleted there. */
export async function campaignStatus(apiKey: string, campaignId: string): Promise<string> {
  try {
    const r = await klaviyoFetch<{ data?: { attributes?: { status?: string } } }>(
      apiKey, `/api/campaigns/${encodeURIComponent(campaignId)}?fields[campaign]=status`);
    return r.data?.attributes?.status ?? "unknown";
  } catch (err) {
    if (isMissing(err)) return "gone";
    throw err;
  }
}

export type PushOutcome =
  | { result: "created" | "updated"; campaignId: string; messageId: string }
  | { result: "left_alone"; reason: string };

/**
 * Make (or bring up to date) ONE draft. An email whose Klaviyo campaign is
 * no longer a Draft is left alone and says why.
 */
export async function pushDraft(apiKey: string, e: Email, settings: CampaignSettings): Promise<PushOutcome> {
  const template = await loadGeneralTemplate(settings.generalTemplateId);
  const { html, missing } = emailHtml(template, e, settings);
  if (missing.length) {
    return { result: "left_alone", reason: `The Klaviyo template no longer has a place for: ${missing.join(", ")}. Nothing was created.` };
  }
  const content = {
    subject: e.subject, preview_text: e.previewText, from_label: settings.senderName,
    ...(settings.senderEmail.trim() ? { from_email: settings.senderEmail.trim() } : {}),
  };
  const attributes = {
    name: e.name,
    audiences: { included: e.included, excluded: e.excluded },
    // A send TIME on a draft. Only a person pressing Schedule in Klaviyo sends it.
    send_strategy: { method: "static", options_static: { datetime: e.sendAt.toISOString() } },
  };

  let existing = e.klaviyoCampaignId && e.klaviyoMessageId ? { campaignId: e.klaviyoCampaignId, messageId: e.klaviyoMessageId } : null;
  if (existing) {
    const status = await campaignStatus(apiKey, existing.campaignId);
    if (status === "gone") existing = null;
    else if (status !== "Draft") return { result: "left_alone", reason: `It is ${status.toLowerCase()} in Klaviyo, so the Planner won't touch it.` };
  }

  let ids: { campaignId: string; messageId: string };
  if (existing) {
    await klaviyoFetch(apiKey, `/api/campaigns/${encodeURIComponent(existing.campaignId)}`, {
      method: "PATCH", body: { data: { type: "campaign", id: existing.campaignId, attributes } },
    });
    await klaviyoFetch(apiKey, `/api/campaign-messages/${encodeURIComponent(existing.messageId)}`, {
      method: "PATCH", body: { data: { type: "campaign-message", id: existing.messageId, attributes: { content } } },
    });
    ids = existing;
  } else {
    const created = await klaviyoFetch<{ data: { id: string; relationships?: { "campaign-messages"?: { data?: Array<{ id: string }> } } } }>(apiKey, "/api/campaigns", {
      method: "POST",
      body: {
        data: {
          type: "campaign",
          attributes: {
            ...attributes,
            send_options: { use_smart_sending: true },
            "campaign-messages": { data: [{ type: "campaign-message", attributes: { channel: "email", label: e.name, content } }] },
          },
        },
      },
    });
    const messageId = created.data.relationships?.["campaign-messages"]?.data?.[0]?.id;
    if (!messageId) throw new Error("Klaviyo made the campaign but didn't say which message it holds.");
    ids = { campaignId: created.data.id, messageId };
  }
  // Klaviyo copies the template into the message, so the copy in the
  // template library ("Planner: …") is only a leftover of this step.
  const templateId = await createEmailTemplate(apiKey, `Planner: ${e.name}`.slice(0, 250), html);
  await assignTemplateToMessage(apiKey, ids.messageId, templateId);
  return { result: existing ? "updated" : "created", ...ids };
}

export type RemoveOutcome = { result: "removed" | "already_gone" } | { result: "left_alone"; reason: string };

/** Delete ONE Planner-made draft from Klaviyo — only while it is a Draft. */
export async function removeDraft(apiKey: string, campaignId: string): Promise<RemoveOutcome> {
  const status = await campaignStatus(apiKey, campaignId);
  if (status === "gone") return { result: "already_gone" };
  if (status !== "Draft") return { result: "left_alone", reason: `It is ${status.toLowerCase()} in Klaviyo, so the Planner won't delete it. Cancel it in Klaviyo first if it shouldn't go.` };
  await klaviyoFetch(apiKey, `/api/campaigns/${encodeURIComponent(campaignId)}`, { method: "DELETE" });
  return { result: "removed" };
}
