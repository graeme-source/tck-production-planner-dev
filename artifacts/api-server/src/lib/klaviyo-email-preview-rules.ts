/**
 * Getting a Klaviyo email's HTML ready to show inside the Planner (Graeme,
 * 11 Dec 2026: read and approve an email without opening Klaviyo).
 * Objective I. Pure; the fetch is in klaviyo-email-preview.ts.
 *
 * The HTML is shown in a sandboxed frame (no scripts), so this is about it
 * reading properly, not about safety alone:
 *   - scripts are dropped (they could never run in the frame anyway);
 *   - every link opens in a new tab, so a tap can't navigate the preview;
 *   - if Klaviyo could not fill in the personal bits ({{ first_name }},
 *     {% unsubscribe %}), the leftover tags are tidied so the email reads
 *     as a customer would see it, not as code.
 */

/** Drop <script> blocks and make links open in a new tab. */
export function framePreviewHtml(html: string): string {
  const noScripts = html.replace(/<script\b[\s\S]*?<\/script\s*>/gi, "");
  const base = '<base target="_blank">';
  if (/<base\b/i.test(noScripts)) return noScripts;
  if (/<head\b[^>]*>/i.test(noScripts)) return noScripts.replace(/<head\b[^>]*>/i, m => `${m}${base}`);
  return `${base}${noScripts}`;
}

/**
 * For HTML Klaviyo did NOT render: take out its template tags.
 * `{{ first_name|default:"there" }}` → `there` (the fallback the email
 * itself names); any other `{{ … }}` and every `{% … %}` → nothing.
 */
export function tidyUnrenderedTags(html: string): string {
  return html
    .replace(/\{\{[^{}]*?\|\s*default\s*:\s*(?:"([^"]*)"|'([^']*)')[^{}]*\}\}/g, (_m, a?: string, b?: string) => a ?? b ?? "")
    .replace(/\{\{[^{}]*\}\}/g, "")
    .replace(/\{%[^%]*%\}/g, "");
}

/** Does this HTML still carry Klaviyo template tags? */
export function hasTemplateTags(html: string): boolean {
  return /\{\{[^{}]*\}\}|\{%[^%]*%\}/.test(html);
}
