import { describe, expect, it } from "vitest";
import { bodyToHtml, fillGeneralTemplate, leftoverPlaceholders, reviewLine } from "./campaign-template-fill";

// The shapes the real "TPL - General" HTML uses (read from Klaviyo, 11 Dec 2026).
const TEMPLATE = [
  '<a href="https://thecalzonekitchen.co.uk"><img alt="Logo" src="https://cdn/logo.png"/></a>',
  '<a href="https://thecalzonekitchen.co.uk"><img alt="[Hero Image] replace if needed" src="https://cdn/old.jpeg" title="[Hero Image] replace if needed" width="600"/></a>',
  "<div><strong><em>[Image Caption]</em></strong></div>",
  "<span><strong>[Headline]</strong></span>",
  "<div>Hi {{ person.first_name|default:'there' }}</div><div><span>[Body]</span></div><div>Thanks, TCK</div>",
  "<div>★★★★★</div><strong>[5 star review]</strong>",
  '<a href="https://thecalzonekitchen.co.uk">ORDER NOW</a>',
  '<a href="https://thecalzonekitchen.co.uk/">Shop now</a>',
  '<a href="https://thecalzonekitchen.co.uk/policies/terms">Terms</a>',
  "please {% unsubscribe %}",
].join("\n");

const input = {
  headline: "FREE PACK ENDS TONIGHT", caption: "The Godfather", body: "It's back.\n\nAdd £39.95 & it's yours.",
  heroAlt: 'A "golden" calzone', heroImageUrl: "https://cdn.shopify.com/new.jpg", reviewQuote: "Best ever", reviewName: "Sam",
  linkUrl: "https://thecalzonekitchen.co.uk/discount/FREE?redirect=/collections/all", siteUrl: "https://thecalzonekitchen.co.uk/",
};

describe("fillGeneralTemplate", () => {
  const { html, missing } = fillGeneralTemplate(TEMPLATE, input);
  it("fills every placeholder and reports nothing missing", () => {
    expect(missing).toEqual([]);
    expect(leftoverPlaceholders(html)).toEqual([]);
    expect(html).toContain("<strong>FREE PACK ENDS TONIGHT</strong>");
    expect(html).toContain("<em>The Godfather</em>");
    expect(html).toContain("It's back.<br/><br/>Add £39.95 &amp; it's yours.");
    expect(html).toContain("“Best ever” - Sam");
  });
  it("puts the campaign photo and its description in the hero slot only", () => {
    expect(html).toContain('alt="A &quot;golden&quot; calzone" src="https://cdn.shopify.com/new.jpg" title="A &quot;golden&quot; calzone"');
    expect(html).toContain('src="https://cdn/logo.png"');
  });
  it("points front-page links at the campaign link and leaves other links and Klaviyo's tags alone", () => {
    expect(html.match(/href="https:\/\/thecalzonekitchen\.co\.uk\/discount\/FREE\?redirect=\/collections\/all"/g)).toHaveLength(4);
    expect(html).toContain('href="https://thecalzonekitchen.co.uk/policies/terms"');
    expect(html).toContain("{{ person.first_name|default:'there' }}");
    expect(html).toContain("{% unsubscribe %}");
  });
  it("says which placeholder the template has lost", () => {
    const r = fillGeneralTemplate(TEMPLATE.replace("[Headline]", "Hello"), input);
    expect(r.missing).toEqual(["headline"]);
  });
});

describe("helpers", () => {
  it("bodyToHtml keeps paragraphs and escapes HTML", () => {
    expect(bodyToHtml("One\nstill one\n\n<b>Two</b>")).toBe("One<br/>still one<br/><br/>&lt;b&gt;Two&lt;/b&gt;");
  });
  it("reviewLine is empty without a quote and never doubles the quote marks", () => {
    expect(reviewLine("", "Sam")).toBe("");
    expect(reviewLine('"Lovely"', "")).toBe("“Lovely”");
  });
});
