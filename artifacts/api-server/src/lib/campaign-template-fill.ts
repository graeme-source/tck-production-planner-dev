/**
 * Filling TCK's Klaviyo email template with one email's words (campaign
 * builder, 11 Dec 2026). Objective I. Pure.
 *
 * "TPL - General" is fetched from Klaviyo as HTML with square-bracket
 * placeholders — [Hero Image] (the photo's description), [Image Caption],
 * [Headline], [Body], [5 star review] — and every link pointing at the
 * website's front page. This swaps each placeholder for the email's own
 * text, points every one of those links at the campaign's link, and puts
 * the campaign's photo in the hero slot. Klaviyo's own tags (the greeting's
 * first name, the unsubscribe link) are left exactly as they are.
 *
 * If the template no longer has a placeholder the email needs, the fill
 * says so (`missing`) instead of quietly sending an email without it.
 */

export interface FillInput {
  headline: string;
  caption: string;
  /** Paragraphs separated by blank lines. */
  body: string;
  heroAlt: string;
  heroImageUrl: string;
  reviewQuote: string;
  reviewName: string;
  linkUrl: string;
  /** The website address the template's own links point at. */
  siteUrl: string;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (s: string) => esc(s).replace(/"/g, "&quot;");

export function bodyToHtml(body: string): string {
  return body.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean)
    .map(p => esc(p).replace(/\n/g, "<br/>")).join("<br/><br/>");
}

export function reviewLine(quote: string, name: string): string {
  const q = quote.trim().replace(/^["“”']+|["“”']+$/g, "");
  if (!q) return "";
  return name.trim() ? `“${q}” - ${name.trim()}` : `“${q}”`;
}

export function fillGeneralTemplate(html: string, input: FillInput): { html: string; missing: string[] } {
  const missing: string[] = [];
  let out = html;
  const swap = (placeholder: string, value: string, label: string) => {
    if (!out.includes(placeholder)) { missing.push(label); return; }
    out = out.split(placeholder).join(value);
  };

  // The hero photo: the <img> whose description carries the placeholder.
  const heroTag = /<img\b[^>]*\[Hero Image\][^>]*>/i;
  const hero = out.match(heroTag)?.[0];
  if (!hero) {
    missing.push("hero image");
  } else {
    let tag = hero.replace(/\[Hero Image\](?: replace if needed)?/g, escAttr(input.heroAlt));
    if (input.heroImageUrl.trim()) tag = tag.replace(/\bsrc="[^"]*"/i, `src="${escAttr(input.heroImageUrl.trim())}"`);
    out = out.replace(hero, () => tag);
  }

  swap("[Image Caption]", esc(input.caption), "caption");
  swap("[Headline]", esc(input.headline), "headline");
  swap("[Body]", bodyToHtml(input.body), "body");
  swap("[5 star review]", esc(reviewLine(input.reviewQuote, input.reviewName)), "review");

  // Every link to the website's front page becomes the campaign's link.
  const site = input.siteUrl.replace(/\/+$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  out = out.replace(new RegExp(`href="${site}/?"`, "g"), `href="${escAttr(input.linkUrl)}"`);
  return { html: out, missing };
}

/** Square-bracket placeholders still in the customer-visible HTML. */
export function leftoverPlaceholders(html: string): string[] {
  const found = html.match(/\[(?:Hero Image|Image Caption|Headline|Body|5 star review)\]/g) ?? [];
  return [...new Set(found)];
}
