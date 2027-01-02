import { describe, it, expect } from "vitest";
import { policyShares, categoryFacts, compactBySku, diffCompact, diffSettings, targetSkus, buildNightlyFacts, istDay } from "./nightlyFacts.js";

const master = {
  A: { status: "Active", category: "Tiling", purchase: "Yes", move: "Yes", hydPurchase: "No", hydMove: "No" },
  B: { status: "active", category: "Painting", purchase: "No", move: "Yes", hydPurchase: "Yes", hydMove: "No" },
  C: { status: "Active", category: "", name: "GEARBOX", purchase: "Yes", move: "No" },
  D: { status: "Inactive", category: "Tiling", purchase: "No", move: "No" },
};

describe("policyShares — per city, active SKUs only", () => {
  it("counts each city's own flags; a blank flag is ON (Yes default)", () => {
    expect(policyShares(master)).toEqual({ active: 3, blr: { purchaseOn: 2, moveOn: 2 }, hyd: { purchaseOn: 2, moveOn: 1 } });
  });
});

describe("categoryFacts", () => {
  it("lists active categories and active SKUs with none", () => {
    expect(categoryFacts(master)).toEqual({ categories: ["Painting", "Tiling"], noCategory: [{ sku: "C", name: "GEARBOX" }] });
  });
});

describe("compactBySku / diffCompact", () => {
  it("compacts floors and ceilings to one readable string per SKU", () => {
    expect(compactBySku({ X: { DS02: { min: 1, max: 2 }, DS01: { min: 3, max: 4 } } })).toEqual({ X: "DS01:3-4 DS02:1-2" });
    expect(compactBySku({ X: { DS01: 5 } })).toEqual({ X: "DS01:5" });
  });
  it("reports added, removed and changed with before → after", () => {
    const r = diffCompact({ A: "DS01:1", B: "DS01:2" }, { A: "DS01:3", C: "DS01:4" });
    expect(r.counts).toEqual({ added: 1, removed: 1, changed: 1 });
    expect(r.changed).toEqual([{ sku: "A", before: "DS01:1", after: "DS01:3" }]);
  });
});

describe("diffSettings", () => {
  it("names the leaf that changed, and ignores Apply stamps", () => {
    const b = { fixedUnitFloor: { orderQtyPercentile: 90, maxMultiplier: 1.5 }, _backedUpAt: "x" };
    const a = { fixedUnitFloor: { orderQtyPercentile: 85, maxMultiplier: 1.5 }, _backedUpAt: "y" };
    expect(diffSettings(b, a)).toEqual([{ path: "fixedUnitFloor.orderQtyPercentile", before: 90, after: 85 }]);
  });
  it("compares arrays whole", () => {
    expect(diffSettings({ newDSList: ["DS06"] }, { newDSList: ["DS06", "DS07"] })).toEqual([{ path: "newDSList", before: ["DS06"], after: ["DS06", "DS07"] }]);
  });
  it("identical settings → nothing", () => {
    expect(diffSettings({ a: { b: 1 } }, { a: { b: 1 } })).toEqual([]);
  });
});

describe("targetSkus", () => {
  it("lists SKUs with a Max above zero at the store", () => {
    expect(targetSkus({ A: { stores: { HYDS01: { max: 2 } } }, B: { stores: { HYDS01: { max: 0 } } } }, "HYDS01")).toEqual(["A"]);
  });
});

describe("buildNightlyFacts — the day's baseline", () => {
  const base = (now, extra = {}) => ({
    now, skuMaster: master, blrSettings: { overallPeriod: 45 }, skuCeiling: { A: { DS01: 2 } }, newSKUQty: {},
    hyd: { settings: { floorsOnly: { HYDS01: false } }, floors: { A: { HYDS01: { min: 1, max: 1 } } }, results: { A: { stores: { HYDS01: { min: 1, max: 2 } } } }, invValue: { min: 10, max: 20 }, invoiceRows: 5, demandThrough: "2027-01-01", floorsOnly: false },
    provenance: {}, appliedAt: null, prevSnapshot: null, ...extra,
  });
  const D1_0545 = Date.parse("2027-01-02T00:15:00Z"), D1_0615 = Date.parse("2027-01-02T00:45:00Z"), D2_0615 = Date.parse("2027-01-03T00:45:00Z");

  it("first ever run: a first reading with no diffs", () => {
    const { facts } = buildNightlyFacts(base(D1_0545));
    expect(facts.firstReading).toBe(true);
    expect(facts.inputs.skuCeiling).toBeNull();
    expect(facts.hyd.withTargets).toBe(1);
    expect(facts.day).toBe("2027-01-02");
  });

  // The engine runs at 05:45 and 06:15; the digest reads the 06:15 facts. Diffing
  // 06:15 against 05:45 would report "no change" every morning.
  it("the second run of a day diffs against the SAME baseline as the first", () => {
    const yesterday = buildNightlyFacts(base(D1_0615)).snapshot;
    const r1 = buildNightlyFacts(base(D2_0615 - 1800_000, { skuCeiling: { A: { DS01: 5 } }, prevSnapshot: yesterday }));
    const r2 = buildNightlyFacts(base(D2_0615, { skuCeiling: { A: { DS01: 5 } }, prevSnapshot: r1.snapshot }));
    expect(r2.facts.inputs.skuCeiling.changed).toEqual([{ sku: "A", before: "DS01:2", after: "DS01:5" }]);
    expect(r2.facts.since).toBe(yesterday.current.at);
  });

  it("reports settings changes, new categories, hand uploads and an Apply since yesterday", () => {
    const y = buildNightlyFacts(base(D1_0615)).snapshot;
    const m2 = { ...master, E: { status: "Active", category: "Cement" } };
    const { facts } = buildNightlyFacts(base(D2_0615, {
      skuMaster: m2, blrSettings: { overallPeriod: 30 }, prevSnapshot: y,
      provenance: { skuCeiling: { at: "2027-01-02T10:58:17Z" }, newSKUQty: { at: "2026-12-30T08:42:29Z" } },
      appliedAt: "2027-01-02T10:58:23Z",
    }));
    expect(facts.settings.blr).toEqual([{ path: "overallPeriod", before: 45, after: 30 }]);
    expect(facts.categories.new).toEqual(["Cement"]);
    expect(facts.byHand).toEqual({ skuCeiling: "2027-01-02T10:58:17Z" });
    expect(facts.appliedAt).toBe("2027-01-02T10:58:23Z");
  });

  it("Hyderabad SKUs added / removed vs yesterday", () => {
    const y = buildNightlyFacts(base(D1_0615)).snapshot;
    const { facts } = buildNightlyFacts(base(D2_0615, { prevSnapshot: y, hyd: { ...base(0).hyd, results: { B: { stores: { HYDS01: { max: 3 } } } } } }));
    expect(facts.hyd.added).toEqual(["B"]);
    expect(facts.hyd.removed).toEqual(["A"]);
  });

  it("a failed Hyderabad run is reported, never thrown", () => {
    const { facts } = buildNightlyFacts(base(D1_0545, { hyd: null, hydError: "hyd_inputs: HTTP 500" }));
    expect(facts.hyd).toEqual({ ok: false, error: "hyd_inputs: HTTP 500" });
  });

  it("istDay is the IST date", () => {
    expect(istDay(Date.parse("2027-01-01T19:00:00Z"))).toBe("2027-01-02");
  });
});

import { holdingFacts } from "./nightlyFacts.js";

describe("holdingFacts — days of holding at cost", () => {
  const price = { A: 100, B: 50 };
  const stock = { A: { DC: { stock_on_hand: 10 }, DS01: { stock_on_hand: -3 }, HYDS01: { stock_on_hand: 4 } }, B: { DS02: { stock_on_hand: 2 } }, X: { DS01: { stock_on_hand: 7 } } };
  const inv = [];
  for (let d = 1; d <= 20; d++) {
    const date = `2026-12-${String(d).padStart(2, "0")}`;
    inv.push({ date, sku: "A", ds: "DS01", qty: 1 }, { date, sku: "A", ds: "HYDS01", qty: d <= 6 ? 9 : 1 }, { date, sku: "X", ds: "DS01", qty: 5 });
  }
  const h = holdingFacts(stock, price, inv, 14);
  it("values stock at cost; negative stock counts as zero; unpriced units reported", () => {
    expect(h.blr.stockValue).toBe(10 * 100 + 2 * 50);
    expect(h.hyd.stockValue).toBe(400);
    expect(h.blr.unpricedUnits).toBe(7);
  });
  it("uses the last 14 dates only, at cost", () => {
    expect(h.blr.dailySales).toBe(100);  // 1 unit × ₹100 a day
    expect(h.hyd.dailySales).toBe(100);  // the 9-unit days are outside the window
    expect(h.blr.doh).toBe(11);          // 1,100 ÷ 100
    expect(h.hyd.doh).toBe(4);
    expect(h.through).toBe("2026-12-20");
  });
  it("no sales → no days figure, never a division by zero", () => {
    expect(holdingFacts(stock, price, [], 14).blr.doh).toBeNull();
  });
});
