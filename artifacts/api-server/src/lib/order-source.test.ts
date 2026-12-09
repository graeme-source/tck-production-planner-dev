import { describe, expect, it } from "vitest";
import { needsRefetch, orderSource, visitSource, type JourneyVisit } from "./order-source";

// Visits shaped as Shopify's customerJourneySummary returned them for real
// orders on 8–9 Dec 2026.
const metaAd: JourneyVisit = {
  source: "Instagram", landingPage: "https://thecalzonekitchen.co.uk/products/carnizone", referrerUrl: "https://instagram.com/",
  utmParameters: { source: "facebook", medium: "paid", campaign: "52529934105333" },
};
const googleSearch: JourneyVisit = { source: "Google", sourceType: "SEO", landingPage: "https://thecalzonekitchen.co.uk/", referrerUrl: "https://www.google.com/", utmParameters: null };
const klaviyo: JourneyVisit = {
  source: "email", landingPage: "https://thecalzonekitchen.co.uk/", referrerUrl: null,
  utmParameters: { source: "[GM] Engaged 90", medium: "email", campaign: "Xmas Delivery" },
};
const direct: JourneyVisit = { source: "direct", landingPage: "https://thecalzonekitchen.co.uk/pages/menu", referrerUrl: null, utmParameters: null };

describe("visitSource", () => {
  it("the ChatGPT ad, tagged as Graeme set it up", () => {
    expect(visitSource({ source: "chatgpt", landingPage: "https://thecalzonekitchen.co.uk/?utm_source=chatgpt&utm_medium=paid&utm_campaign=123&utm_content=9", referrerUrl: null, utmParameters: { source: "chatgpt", medium: "paid", campaign: "123" } }))
      .toMatchObject({ channel: "chatgpt", paid: true });
  });

  it("the ChatGPT ad from the landing page alone, when Shopify gave no UTM block", () => {
    expect(visitSource({ landingPage: "https://thecalzonekitchen.co.uk/?utm_source=chatgpt&utm_medium=paid", utmParameters: null }))
      .toMatchObject({ channel: "chatgpt", paid: true });
  });

  it("a link ChatGPT gave in an answer is ChatGPT but not an ad", () => {
    expect(visitSource({ landingPage: "https://thecalzonekitchen.co.uk/?utm_source=chatgpt.com", referrerUrl: "https://chatgpt.com/", utmParameters: { source: "chatgpt.com" } }))
      .toMatchObject({ channel: "chatgpt", paid: false });
    expect(visitSource({ referrerUrl: "https://chatgpt.com/", utmParameters: null })).toMatchObject({ channel: "chatgpt", paid: false });
  });

  it("a Meta ad, whether they came in from Instagram or Facebook", () => {
    expect(visitSource(metaAd)).toMatchObject({ channel: "meta", paid: true });
    expect(visitSource({ ...metaAd, source: "https://facebook.com/", referrerUrl: "https://l.facebook.com/" })).toMatchObject({ channel: "meta", paid: true });
  });

  it("an untagged Facebook visit is Meta, not an ad", () => {
    expect(visitSource({ source: "Facebook", referrerUrl: "http://m.facebook.com/", utmParameters: null })).toMatchObject({ channel: "meta", paid: false });
  });

  it("Google search is Google, not an ad; a Google click id is an ad", () => {
    expect(visitSource(googleSearch)).toMatchObject({ channel: "google", paid: false });
    expect(visitSource({ landingPage: "https://thecalzonekitchen.co.uk/?gclid=abc", referrerUrl: "https://www.google.com/" })).toMatchObject({ channel: "google", paid: true });
  });

  it("a Klaviyo email or text, and a link tapped in the Gmail app", () => {
    expect(visitSource(klaviyo)).toMatchObject({ channel: "email" });
    expect(visitSource({ ...klaviyo, utmParameters: { source: "Abandoned Checkout", medium: "sms" } })).toMatchObject({ channel: "email" });
    expect(visitSource({ source: "android-app://com.google.android.gm/", referrerUrl: "android-app://com.google.android.gm/", utmParameters: null })).toMatchObject({ channel: "email" });
  });

  it("the email tag wins over a Google referrer in the same session", () => {
    // #142443: referrer google.com, but the session still carried the email's tags.
    expect(visitSource({ ...googleSearch, sourceType: null, utmParameters: klaviyo.utmParameters })).toMatchObject({ channel: "email" });
  });

  it("typed in, and some other website", () => {
    expect(visitSource(direct)).toMatchObject({ channel: "direct" });
    expect(visitSource({ source: "Bing", referrerUrl: "https://www.bing.com/" })).toMatchObject({ channel: "other", words: "Bing" });
  });

  it("our own site as referrer is not another website", () => {
    expect(visitSource({ source: "direct", referrerUrl: "https://thecalzonekitchen.co.uk/" })).toMatchObject({ channel: "direct" });
  });
});

describe("orderSource", () => {
  it("the last visit decides", () => {
    expect(orderSource({ ready: true, firstVisit: metaAd, lastVisit: googleSearch }, "web"))
      .toMatchObject({ channel: "google", paid: false, title: "Google search; first visit: Meta ad · 52529934105333" });
  });

  it("a direct last visit falls back to how they first found us", () => {
    expect(orderSource({ ready: true, firstVisit: metaAd, lastVisit: direct }, "web")).toMatchObject({ channel: "meta", paid: true });
  });

  it("direct both times is direct", () => {
    expect(orderSource({ ready: true, firstVisit: direct, lastVisit: direct }, "web")).toMatchObject({ channel: "direct" });
  });

  it("no visit: a subscription renewal, a draft order, not worked out yet, or nothing recorded", () => {
    expect(orderSource({ ready: true, firstVisit: null, lastVisit: null }, "subscription_contract_checkout_one").channel).toBe("subscription");
    expect(orderSource({ ready: true, firstVisit: null, lastVisit: null }, "shopify_draft_order").channel).toBe("manual");
    expect(orderSource({ ready: false }, "web").channel).toBe("unknown");
    expect(orderSource(null, "web").channel).toBe("unknown");
  });

  it("a draft order with a visit goes by the visit", () => {
    expect(orderSource({ ready: true, firstVisit: klaviyo, lastVisit: klaviyo }, "shopify_draft_order").channel).toBe("email");
  });
});

describe("needsRefetch", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  it("asks for an order never read, never again for a finished journey", () => {
    expect(needsRefetch(undefined, null, now)).toBe(true);
    expect(needsRefetch({ ready: true, fetched_at: "2026-12-01T00:00:00Z" }, null, now)).toBe(false);
  });
  it("an unfinished journey: again after ten minutes, not after three days", () => {
    expect(needsRefetch({ ready: false, fetched_at: "2026-12-09T11:55:00Z" }, "2026-12-09T11:50:00Z", now)).toBe(false);
    expect(needsRefetch({ ready: false, fetched_at: "2026-12-09T11:45:00Z" }, "2026-12-09T11:40:00Z", now)).toBe(true);
    expect(needsRefetch({ ready: false, fetched_at: "2026-12-01T00:00:00Z" }, "2026-12-01T00:00:00Z", now)).toBe(false);
  });
});
