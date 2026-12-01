import { describe, expect, it } from "vitest";
import { cardholderOptions, latestNameByCard, matchesPeople, personOf } from "./finance-people-filter";

const lines = [
  { cardholder: "Graeme", cardLast4: "3465", lineDate: "2026-10-28" },
  { cardholder: "Graeme Carter", cardLast4: "3465", lineDate: "2026-11-29" },
  { cardholder: "Graeme", cardLast4: "9275", lineDate: "2026-10-01" },
  { cardholder: "Graeme Carter", cardLast4: "9275", lineDate: "2026-11-28" },
  { cardholder: "Lorna Brown", cardLast4: "2786", lineDate: "2026-11-27" },
  { cardholder: "Capital", cardLast4: null, lineDate: "2026-11-13" },
  { cardholder: null, cardLast4: null, lineDate: "2026-11-01" },
];

describe("people filter", () => {
  it("lists a person once under their card's latest name (old exports said 'Graeme')", () => {
    expect(cardholderOptions(lines)).toEqual([
      { name: "Capital", count: 1 },
      { name: "Graeme Carter", count: 4 },
      { name: "Lorna Brown", count: 1 },
    ]);
  });
  it("an old 'Graeme' transaction counts as Graeme Carter", () => {
    expect(personOf(lines[0], latestNameByCard(lines))).toBe("Graeme Carter");
  });
  it("nobody ticked shows everyone; otherwise only the ticked people", () => {
    expect(matchesPeople(null, [])).toBe(true);
    expect(matchesPeople("Lorna Brown", ["Graeme Carter", "Lorna Brown"])).toBe(true);
    expect(matchesPeople(null, ["Graeme Carter"])).toBe(false);
  });
});

import { defaultPeopleFor } from "./finance-people-filter";

describe("defaultPeopleFor", () => {
  const options = [{ name: "Capital" }, { name: "Graeme Carter" }, { name: "Jane" }, { name: "Lauren" }, { name: "Lorna Brown" }];
  it("starts on the signed-in person's own card", () => {
    expect(defaultPeopleFor("Graeme Carter", options)).toEqual(["Graeme Carter"]);
    expect(defaultPeopleFor("lorna  brown", options)).toEqual(["Lorna Brown"]);
    expect(defaultPeopleFor("Lauren Carter", options)).toEqual(["Lauren"]);
    expect(defaultPeopleFor("Jane Miles", options)).toEqual(["Jane"]);
  });
  it("everyone when there's no card of theirs", () => {
    expect(defaultPeopleFor("Graeme Accounts", options)).toEqual([]);
    expect(defaultPeopleFor("Claude Test", options)).toEqual([]);
    expect(defaultPeopleFor(null, options)).toEqual([]);
  });
});
