/**
 * The full HTML of a Klaviyo email, for the calendar's in-app preview
 * (Graeme, 11 Dec 2026). Objective I. READ-ONLY towards Klaviyo, like the
 * rest of the calendar: two GETs (the campaign's messages, each message's
 * template) and one render request, which only asks Klaviyo to fill the
 * template in and return it — it saves and sends nothing.
 *
 * If the render is refused (the API key lacks the permission, or Klaviyo is
 * busy) the saved HTML is shown with its template tags tidied instead, and
 * `personalised` says which one the viewer is looking at.
 *
 * Cached 3 minutes per campaign, like the campaign lists.
 */
import { getKlaviyoKey, kFetch } from "./klaviyo-campaign-calendar";
import { framePreviewHtml, hasTemplateTags, tidyUnrenderedTags } from "./klaviyo-email-preview-rules";

export interface EmailPreviewVersion {
  /** "Version A" … only when there is more than one (an A/B test). */
  label: string | null;
  html: string;
  /** true = Klaviyo rendered it; false = saved HTML with tags tidied. */
  rendered: boolean;
}

export type EmailPreview =
  | { state: "ok"; versions: EmailPreviewVersion[] }
  | { state: "not_connected" | "deleted" | "no_content" };

type Template = { id: string; attributes: { html?: string | null } };

const cache = new Map<string, { at: number; value: EmailPreview }>();
const CACHE_MS = 180_000;

async function renderedHtml(apiKey: string, template: Template): Promise<{ html: string; rendered: boolean } | null> {
  const saved = template.attributes.html ?? "";
  if (!saved.trim()) return null;
  if (!hasTemplateTags(saved)) return { html: saved, rendered: true };
  try {
    const r = await kFetch<{ data: { attributes: { html?: string | null } } }>(apiKey, "/api/template-render", {
      body: { data: { type: "template", id: template.id, attributes: { context: {} } } },
    });
    const html = r.data.attributes.html ?? "";
    if (html.trim()) return { html, rendered: true };
  } catch (err) {
    console.warn("[klaviyo-email-preview] render refused, showing saved HTML:", err instanceof Error ? err.message : String(err));
  }
  return { html: tidyUnrenderedTags(saved), rendered: false };
}

export async function klaviyoEmailPreview(campaignId: string): Promise<EmailPreview> {
  const hit = cache.get(campaignId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const apiKey = await getKlaviyoKey();
  if (!apiKey) return { state: "not_connected" };

  let messageIds: string[];
  try {
    const r = await kFetch<{ data: Array<{ id: string }> }>(
      apiKey, `/api/campaigns/${encodeURIComponent(campaignId)}/campaign-messages`,
    );
    messageIds = r.data.map(m => m.id);
  } catch (err) {
    if ((err as { status?: number }).status === 404) return { state: "deleted" };
    throw err;
  }

  const versions: EmailPreviewVersion[] = [];
  for (const [i, messageId] of messageIds.entries()) {
    let template: Template;
    try {
      template = (await kFetch<{ data: Template }>(
        apiKey, `/api/campaign-messages/${encodeURIComponent(messageId)}/template?fields[template]=html`,
      )).data;
    } catch (err) {
      // No template yet (a draft with nothing designed) — skip this version.
      if ((err as { status?: number }).status === 404) continue;
      throw err;
    }
    if (!template) continue;
    const out = await renderedHtml(apiKey, template);
    if (!out) continue;
    versions.push({
      label: messageIds.length > 1 ? `Version ${String.fromCharCode(65 + i)}` : null,
      html: framePreviewHtml(out.html),
      rendered: out.rendered,
    });
  }

  const value: EmailPreview = versions.length > 0 ? { state: "ok", versions } : { state: "no_content" };
  cache.set(campaignId, { at: Date.now(), value });
  // Keep the cache small: drop anything stale.
  for (const [k, v] of cache) if (Date.now() - v.at >= CACHE_MS) cache.delete(k);
  return value;
}
