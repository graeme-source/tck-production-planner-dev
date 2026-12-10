import { describe, it, expect } from "vitest";
import { apcAddressText, apcText, apcTextChange } from "./apc-text";

// 10 Dec 2026: #142224 refused for an apostrophe in the delivery city,
// #140918 for an emoji at the end of the order note ("WRONG XML STRING").
describe("apcText — what APC will accept", () => {
  it("drops the emoji that failed #140918", () => {
    expect(apcText("X227 - PERISHABLE In recycling box by front door 😀")).toBe("X227 - PERISHABLE In recycling box by front door");
  });

  it("drops half an emoji left behind by a cut at 50 characters", () => {
    const cut = "X227 - PERISHABLE In recycling box by front door 😀".slice(0, 50);
    expect(cut.length).toBe(50);
    expect(apcText(cut)).toBe("X227 - PERISHABLE In recycling box by front door");
  });

  it("removes apostrophes from address fields, straight or curly", () => {
    expect(apcAddressText("King's Lynn")).toBe("Kings Lynn");
    expect(apcAddressText("King’s Lynn")).toBe("Kings Lynn");
    expect(apcAddressText("51 St Mary`s Road")).toBe("51 St Marys Road");
    expect(apcAddressText("Bishop´s Stortford")).toBe("Bishops Stortford");
  });

  it("keeps a plain apostrophe in a name, and straightens a curly one", () => {
    expect(apcText("Sinead O'Brien")).toBe("Sinead O'Brien");
    expect(apcText("Sinead O’Brien")).toBe("Sinead O'Brien");
  });

  it("takes accents off the letter rather than losing the letter", () => {
    expect(apcText("Zoë Müller-Café")).toBe("Zoe Muller-Cafe");
    expect(apcAddressText("Llanfairpwll, Ynys Môn")).toBe("Llanfairpwll, Ynys Mon");
  });

  it("turns long dashes and curly double quotes into what APC allows", () => {
    expect(apcText("Flat 2 – “The Old Mill”")).toBe("Flat 2 - The Old Mill");
    expect(apcText("Leave in porch… thanks")).toBe("Leave in porch... thanks");
  });

  it("keeps everything on APC's allowed list except < and >", () => {
    expect(apcText("A&B: #1 £5 (rear) *x+y, a-b. c/d; e=f @ [g] _h {i}")).toBe("A&B: #1 £5 (rear) *x+y, a-b. c/d; e=f @ [g] _h {i}");
    expect(apcText("<gate> code 12")).toBe("gate code 12");
  });

  it("drops other symbols and alphabets, and never leaves double spaces", () => {
    expect(apcText("Leave with neighbour ❤️ at no. 4 ✅")).toBe("Leave with neighbour at no. 4");
    expect(apcText("  Unit\t7\n The   Yard ")).toBe("Unit 7 The Yard");
    expect(apcText("東京 Tokyo")).toBe("Tokyo");
  });

  it("copes with nothing", () => {
    expect(apcText(null)).toBe("");
    expect(apcText(undefined)).toBe("");
    expect(apcAddressText("😀")).toBe("");
  });

  it("leaves an ordinary address exactly as typed", () => {
    expect(apcAddressText("20 Polwheal Road")).toBe("20 Polwheal Road");
    expect(apcAddressText("Camborne")).toBe("Camborne");
  });
});

describe("apcTextChange — what the server log names", () => {
  it("says nothing when nothing changed", () => {
    expect(apcTextChange("Town", " Camborne ", apcAddressText(" Camborne "))).toBeNull();
  });
  it("names the field, never the text", () => {
    expect(apcTextChange("Town", "King’s Lynn", apcAddressText("King’s Lynn"))).toEqual({ field: "Town" });
  });
});
