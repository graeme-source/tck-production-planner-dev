import { beforeEach, describe, expect, it } from "vitest";
import { cachedRange, clearSettledCache, RECENT_TTL_MS, SETTLED_TTL_MS, settledBefore, ttlFor } from "./settled-cache";

describe("settledBefore", () => {
  it("is the start of the last finished pay period", () => {
    expect(settledBefore("2026-12-01")).toBe("2026-10-25");
    expect(settledBefore("2026-11-24")).toBe("2026-09-25");
    expect(settledBefore("2026-11-25")).toBe("2026-10-25");
  });
});

describe("ttlFor", () => {
  it("keeps settled ranges for 12 hours, the last and current pay periods for 3 minutes", () => {
    expect(ttlFor("2026-10-24", "2026-12-01")).toBe(SETTLED_TTL_MS);
    expect(ttlFor("2026-11-24", "2026-12-01")).toBe(RECENT_TTL_MS);
    expect(ttlFor("2026-12-24", "2026-12-01")).toBe(RECENT_TTL_MS);
  });
});

describe("cachedRange", () => {
  beforeEach(() => clearSettledCache());

  it("reads Planday once while fresh, shared by two loads at once", async () => {
    let calls = 0;
    const read = () => { calls++; return Promise.resolve([1, 2]); };
    const now = 1_000_000;
    await Promise.all([cachedRange("a", "2026-09-30", read, now, "2026-12-01"), cachedRange("a", "2026-09-30", read, now, "2026-12-01")]);
    await cachedRange("a", "2026-09-30", read, now + SETTLED_TTL_MS - 1, "2026-12-01");
    expect(calls).toBe(1);
    await cachedRange("a", "2026-09-30", read, now + SETTLED_TTL_MS, "2026-12-01");
    expect(calls).toBe(2);
  });

  it("a recent range expires after 3 minutes", async () => {
    let calls = 0;
    const read = () => { calls++; return Promise.resolve(calls); };
    await cachedRange("b", "2026-11-24", read, 0, "2026-12-01");
    await cachedRange("b", "2026-11-24", read, RECENT_TTL_MS, "2026-12-01");
    expect(calls).toBe(2);
  });

  it("never keeps a failed read", async () => {
    let calls = 0;
    const read = () => { calls++; return calls === 1 ? Promise.reject(new Error("Planday down")) : Promise.resolve("ok"); };
    await expect(cachedRange("c", "2026-09-30", read, 0, "2026-12-01")).rejects.toThrow("Planday down");
    await Promise.resolve();
    expect(await cachedRange("c", "2026-09-30", read, 1, "2026-12-01")).toBe("ok");
  });
});
