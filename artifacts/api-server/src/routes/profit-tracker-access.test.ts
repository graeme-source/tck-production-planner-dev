// Regression (Graeme, 27 Nov 2026): Tommy holds the Numbers grant but
// couldn't see "Every order" on Numbers — its data (GET /predict) was
// founder only. /predict must take the Numbers grant.
//
// Since 7 Dec 2026 the P&L is a Finance tab too, so the accountants can
// READ every profit tracker route; changing anything (PUT) stays founder
// only.
//
// 9 Dec 2026: GET /sources (the Source pill on Every order) is a Numbers
// read like /predict.
import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ db: {} }));
vi.mock("../lib/finance/profit-tracker-load", () => ({ TRACKER_SETTINGS: {} }));
vi.mock("../lib/order-source-load", () => ({ loadOrderSources: async () => ({}) }));
vi.mock("../middleware/founder-access", () => ({ requireFounder: function founderOnly() {} }));
vi.mock("../middleware/founder-area-access", () => ({
  requireFounderArea: (key: string) => Object.defineProperty(function area() {}, "name", { value: `area:${key}` }),
}));
vi.mock("../middleware/finance-access", () => ({
  requireFinanceAccess: function financeOnly() {},
  financeAccessOr: (otherwise: { name: string }) => Object.defineProperty(function either() {}, "name", { value: `financeOr:${otherwise.name}` }),
}));

type Layer = { name: string; route?: { path: string; methods: Record<string, boolean>; stack: Array<{ name: string }> } };

describe("profit tracker access", () => {
  it("GET /predict, /settings and /sources open to the Numbers grant or Finance; other reads to Finance; every change is founder only", async () => {
    const router = (await import("./profit-tracker")).default as unknown as { stack: Layer[] };
    const stack = router.stack;
    const open = (l: Layer) => !!l.route && l.route.methods["get"] === true && ["/predict", "/settings", "/sources"].includes(l.route.path);
    const financeGate = stack.findIndex(l => !l.route && l.name === "financeOnly");
    expect(financeGate).toBeGreaterThan(-1);
    // No blanket founder gate any more — it would shut the accountants out.
    expect(stack.some(l => !l.route && l.name === "founderOnly")).toBe(false);
    const opened = stack.map((l, i) => ({ l, i })).filter(x => open(x.l));
    expect(opened.map(x => x.l.route!.path).sort()).toEqual(["/predict", "/settings", "/sources"]);
    for (const o of opened) {
      expect(o.l.route!.stack.map(h => h.name)).toContain("financeOr:area:founder.numbers");
      expect(o.i).toBeLessThan(financeGate);
    }
    // Everything else sits behind the Finance gate…
    const others = stack.map((l, i) => ({ l, i })).filter(x => x.l.route && !open(x.l));
    expect(others.length).toBeGreaterThan(0);
    for (const o of others) expect(o.i).toBeGreaterThan(financeGate);
    // …and anything that isn't a read carries the founder gate itself.
    const writes = others.filter(o => !o.l.route!.methods["get"]);
    expect(writes.map(o => o.l.route!.path).sort()).toEqual(["/groups", "/settings"]);
    for (const w of writes) expect(w.l.route!.stack.map(h => h.name)).toContain("founderOnly");
  });
});
