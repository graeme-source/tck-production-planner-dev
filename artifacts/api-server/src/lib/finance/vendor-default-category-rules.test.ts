import { describe, it, expect } from "vitest";
import { vendorDefaultFor, vendorForName } from "./vendor-default-category-rules";

const vendors = [
  { vendorId: 1, name: "No Fli", defaultCategoryId: 3 },
  { vendorId: 2, name: "Vonage", defaultCategoryId: 3 },
  { vendorId: 3, name: "Express Foodservice", defaultCategoryId: 1 },
];

describe("vendorDefaultFor", () => {
  it("finds the supplier by name, loosely", () => {
    expect(vendorDefaultFor("Vonage Ltd", vendors)?.vendorId).toBe(2);
    expect(vendorDefaultFor("NO FLI LIMITED", vendors)?.vendorId).toBe(1);
    expect(vendorDefaultFor("Vonage Business UK", vendors)?.vendorId).toBe(2);
  });
  it("never on a common word, and nothing for an unknown supplier", () => {
    expect(vendorDefaultFor("Ducting Express Services Ltd", vendors)).toBeNull();
    expect(vendorDefaultFor("Klaviyo Inc", vendors)).toBeNull();
    expect(vendorDefaultFor(null, vendors)).toBeNull();
  });
});

describe("vendorForName", () => {
  const all = [
    { id: 1, name: "No Fli" },
    { id: 2, name: "Vonage" },
    { id: 3, name: "Express Foodservice" },
    { id: 4, name: "One.com" },
  ];
  it("finds the supplier an invoice name belongs to, defaults or not", () => {
    expect(vendorForName("Vonage Ltd", all)?.id).toBe(2);
    expect(vendorForName("one.com", all)?.id).toBe(4);
  });
  it("nothing when no one fits, or more than one does", () => {
    expect(vendorForName("Klaviyo Inc", all)).toBeNull();
    expect(vendorForName("", all)).toBeNull();
    expect(vendorForName("Vonage", [...all, { id: 9, name: "VONAGE" }])).toBeNull();
  });
});
