import { describe, expect, it } from "vitest";
import { framePreviewHtml, hasTemplateTags, tidyUnrenderedTags } from "./klaviyo-email-preview-rules";

describe("framePreviewHtml", () => {
  it("drops scripts and makes links open in a new tab", () => {
    const out = framePreviewHtml('<html><head><title>x</title></head><body><script>alert(1)</script><a href="https://a.b">Go</a></body></html>');
    expect(out).not.toContain("<script");
    expect(out).toContain('<head><base target="_blank">');
    expect(out).toContain('<a href="https://a.b">Go</a>');
  });
  it("copes with HTML that has no head, and leaves an existing base alone", () => {
    expect(framePreviewHtml("<p>Hi</p>")).toBe('<base target="_blank"><p>Hi</p>');
    expect(framePreviewHtml('<head><base href="https://x.y/"></head>')).toBe('<head><base href="https://x.y/"></head>');
  });
});

describe("tidyUnrenderedTags", () => {
  it("uses the email's own fallback for a name, and removes other tags", () => {
    const html = `<p>Hi {{ first_name|default:"there" }},</p>{% if x %}<b>{{ event.Total }}</b>{% endif %}<a href="{% unsubscribe_link %}">Unsubscribe</a>`;
    expect(tidyUnrenderedTags(html)).toBe('<p>Hi there,</p><b></b><a href="">Unsubscribe</a>');
  });
  it("hasTemplateTags spots them", () => {
    expect(hasTemplateTags("<p>{{ first_name }}</p>")).toBe(true);
    expect(hasTemplateTags("<p>{% unsubscribe %}</p>")).toBe(true);
    expect(hasTemplateTags("<p>Plain</p>")).toBe(false);
  });
});
