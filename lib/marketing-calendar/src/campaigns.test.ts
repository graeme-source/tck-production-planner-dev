import { describe, expect, it } from "vitest";
import {
  campaignLink, checkCampaignEmail, checksPass, defaultCampaignSettings, emptyBrief, londonDayOf, londonToIso,
  mergeCampaignSettings, planCampaignEmails, type CampaignFacts, type CheckableEmail,
} from "./campaigns";

const settings = defaultCampaignSettings("rules");
const brief = (over: Partial<ReturnType<typeof emptyBrief>> = {}) => ({ ...emptyBrief("2026-12-14", "2026-12-20", "Free Pack", "Free pack over £39.95"), ...over });

describe("campaignLink", () => {
  it("is the page itself when there is no code", () => {
    expect(campaignLink("https://x.co.uk/", "", "")).toBe("https://x.co.uk");
    expect(campaignLink("https://x.co.uk", "collections/all", "")).toBe("https://x.co.uk/collections/all");
  });
  it("applies the code and then lands on the chosen page", () => {
    expect(campaignLink("https://x.co.uk", "/", "FREEPACK")).toBe("https://x.co.uk/discount/FREEPACK");
    expect(campaignLink("https://x.co.uk", "/collections/test-box", " VIP10 ")).toBe("https://x.co.uk/discount/VIP10?redirect=/collections/test-box");
  });
});

describe("UK times", () => {
  it("handles winter (GMT) and summer (BST)", () => {
    expect(londonToIso("2026-12-14", "10:30")).toBe("2026-12-14T10:30:00.000Z");
    expect(londonToIso("2026-07-01", "10:30")).toBe("2026-07-01T09:30:00.000Z");
    expect(londonDayOf("2026-07-01T23:30:00.000Z")).toBe("2026-07-02");
  });
});

describe("planCampaignEmails", () => {
  it("plans an offer as launch, reminder, day before and last day", () => {
    const plan = planCampaignEmails(settings, brief({ discountCode: "FREE" }));
    expect(plan.map(p => [p.stepKey, londonDayOf(p.sendAt)])).toEqual([
      ["launch", "2026-12-14"], ["mid", "2026-12-17"], ["day_before", "2026-12-19"], ["last_day", "2026-12-20"],
    ]);
    expect(plan[0].name).toBe("[TRIAL] Free Pack Launch");
    expect(plan[0].linkUrl).toBe("https://thecalzonekitchen.co.uk/discount/FREE");
  });
  it("leaves out switched-off steps, and on a one-day phase keeps only the last email of the day", () => {
    expect(planCampaignEmails(settings, brief({ skippedSteps: ["mid"] })).map(p => p.stepKey)).toEqual(["launch", "day_before", "last_day"]);
    expect(planCampaignEmails(settings, brief({ endDate: "2026-12-14" })).map(p => p.stepKey)).toEqual(["last_day"]);
  });
  it("drops a step that would land outside the phase, and plans nothing for bad dates", () => {
    expect(planCampaignEmails(settings, brief({ type: "product_launch", endDate: "2026-12-15" })).map(p => p.stepKey)).toEqual(["vip"]);
    expect(planCampaignEmails(settings, brief({ endDate: "2026-12-01" }))).toEqual([]);
  });
  it("uses the type's tag, or the campaign's own when the type has none", () => {
    expect(planCampaignEmails(settings, brief({ tag: "Free Pack" }))[0].tag).toBe("Free Pack");
    expect(planCampaignEmails(settings, brief({ type: "restock", tag: "x" }))[0].tag).toBe("restock");
  });
});

describe("mergeCampaignSettings", () => {
  it("keeps stored values and fills in anything stored settings lack", () => {
    const merged = mergeCampaignSettings(settings, { namePrefix: "", types: { ...settings.types, restock: { ...settings.types.restock, tag: "back" } } });
    expect(merged.namePrefix).toBe("");
    expect(merged.types.restock.tag).toBe("back");
    expect(merged.senderName).toBe("The Calzone Kitchen");
  });
});

describe("checkCampaignEmail", () => {
  const b = brief({ discountCode: "FREE", productIds: [1] });
  const facts: CampaignFacts = {
    products: [{ id: 1, title: "The Godfather", live: true, available: 40, imageUrl: "https://i/1.jpg", handle: "godfather" }],
    discount: { code: "FREE", exists: true, active: true, startsAt: "2026-12-01T00:00:00Z", endsAt: null },
    link: { ok: true, status: 200, finalUrl: "https://thecalzonekitchen.co.uk/" },
    vipAudienceIds: ["SFjB2c", "TuT5Rx"],
  };
  const email = (over: Partial<CheckableEmail> = {}): CheckableEmail => ({
    subject: "🍕 Free pack is on", previewText: "Add £39.95 and it's yours", headline: "FREE PACK THIS WEEK", caption: "The Godfather",
    body: "It's on.", heroAlt: "A calzone", sendAt: "2026-12-14T10:30:00.000Z", linkUrl: "https://thecalzonekitchen.co.uk/discount/FREE",
    heroImageUrl: "https://i/1.jpg", included: ["Ta2xKe"], excluded: ["R8LVQP"], tag: "Free Pack", ...over,
  });
  const run = (e: CheckableEmail, f = facts, series = [e]) => checkCampaignEmail({ email: e, brief: b, facts: f, series, now: "2026-12-11T09:00:00.000Z" });
  const failed = (list: ReturnType<typeof run>) => list.filter(c => c.state === "fail").map(c => c.key);

  it("passes a sound email, leaving spelling for a person", () => {
    const list = run(email());
    expect(failed(list)).toEqual([]);
    expect(checksPass(list)).toBe(true);
    expect(list.find(c => c.key === "spelling")?.state).toBe("manual");
  });
  it("fails a code that is missing, switched off or ends early", () => {
    expect(failed(run(email(), { ...facts, discount: { code: "FREE", exists: false, active: false, startsAt: null, endsAt: null } }))).toContain("offer");
    expect(failed(run(email(), { ...facts, discount: { ...facts.discount!, endsAt: "2026-12-18T23:59:00Z" } }))).toContain("offer");
    expect(failed(run(email(), { ...facts, discount: null }))).toContain("offer");
  });
  it("fails a link that doesn't apply the code or doesn't open", () => {
    expect(failed(run(email({ linkUrl: "https://thecalzonekitchen.co.uk" })))).toContain("links");
    expect(failed(run(email(), { ...facts, link: { ok: false, status: 404, finalUrl: null } }))).toContain("links");
  });
  it("fails last-day wording on any other day, and a product that is off sale or out of stock", () => {
    expect(failed(run(email({ body: "Last chance to grab it." })))).toContain("honest");
    expect(failed(run(email({ body: "Ends today.", sendAt: "2026-12-20T10:30:00.000Z" })))).not.toContain("honest");
    expect(failed(run(email(), { ...facts, products: [{ ...facts.products[0], available: 0 }] }))).toContain("honest");
    expect(failed(run(email(), { ...facts, products: [{ ...facts.products[0], live: false }] }))).toContain("honest");
  });
  it("fails a send time in the past or outside the phase", () => {
    expect(failed(run(email({ sendAt: "2026-12-10T10:30:00.000Z" })))).toContain("timing");
    expect(failed(run(email({ sendAt: "2026-12-22T10:30:00.000Z" })))).toContain("timing");
  });
  it("fails VIP wording to a non-VIP audience, nobody included, or the same audience in and out", () => {
    expect(failed(run(email({ body: "You're hearing about it first." })))).toContain("segments");
    expect(failed(run(email({ body: "You're hearing about it first.", included: ["SFjB2c"] })))).not.toContain("segments");
    expect(failed(run(email({ included: [] })))).toContain("segments");
    expect(failed(run(email({ excluded: ["Ta2xKe"] })))).toContain("segments");
  });
  it("fails a subject without an emoji or too long, a headline not in capitals, a reused preview and a missing image", () => {
    expect(failed(run(email({ subject: "Free pack is on" })))).toContain("subject");
    expect(failed(run(email({ subject: "🍕 " + "x".repeat(50) })))).toContain("subject");
    expect(failed(run(email({ headline: "Free pack this week" })))).toContain("headline");
    const a = email(); const twin = email({ sendAt: "2026-12-17T10:30:00.000Z" });
    expect(failed(run(a, facts, [a, twin]))).toContain("preview");
    expect(failed(run(email({ heroImageUrl: "" })))).toContain("image");
  });
});
