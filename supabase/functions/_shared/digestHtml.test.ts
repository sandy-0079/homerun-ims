import { describe, it, expect } from "vitest";
import { assessNight, renderDigest } from "./nightlyDigest.ts";
import { renderDigestHtml, worthALook, toCsv } from "./digestHtml.ts";

const NOW = Date.parse("2027-01-02T01:00:00Z"); // 06:30 IST, 2 Jan
const input = () => ({
  now: NOW,
  invoices: { ok: true, publishedAt: "2027-01-01T21:15:17Z", publishedPlan: ["2027-01-01", "2026-12-29"], coverage: { unknownPct: 0 }, merge: { rowsAfter: 169214, datesAfter: 90 } },
  catalogue: { ok: true, at: "2027-01-01T16:25:21Z", lastOkNight: "2027-01-01" },
  floors: { ok: true, at: "2027-01-01T23:05:06Z", lastOkNight: "2027-01-02", skuCount: 2709 },
  engine: { ok: true, targets: 3174, change: { counts: { added: 0, removed: 0 } } },
  targets: { refreshedAt: "2027-01-02T00:45:18Z", invValue: { min: 93334790, max: 117952375 }, inputs: { invoiceDataThrough: "2027-01-01", invoiceRows: 169214 } },
  history: [{ date: "2027-01-01", min: 93000000, max: 117662000, hydMin: 6000000, hydMax: 7900000 }],
});
const facts = (over: any = {}) => ({
  day: "2027-01-02", firstReading: false,
  policy: { active: 3201, blr: { purchaseOn: 2182, moveOn: 2802 }, hyd: { purchaseOn: 912, moveOn: 785 } },
  categories: { count: 21, new: [], noCategory: [{ sku: "GEARBOX", name: "Motor, with \"gearbox\"" }], noCategoryCount: 1 },
  settings: { blr: [], hyd: [] },
  inputs: { skuCeiling: null, newSKUQty: null, hydFloors: null },
  byHand: {}, appliedAt: null,
  hyd: { ok: true, floorsOnly: false, invValue: { min: 6076024, max: 7942714 }, withTargets: 892, added: [], removed: [], invoiceRows: 2845, demandThrough: "2027-01-01", floors: 1243, floorsUploadedAt: "2027-01-01T18:09:14Z" },
  stock: { blr: "2027-01-02T00:35:00Z", hyd: "2027-01-02T00:47:00Z" },
  ...over,
});
const render = (i: any, f: any) => {
  const v = assessNight(i);
  const hydPrev = i.history.at(-1);
  return { v, ...renderDigestHtml(v, { now: NOW, facts: f, invoices: i.invoices, catalogue: i.catalogue, floors: i.floors, targets: i.targets, engine: i.engine, push: { ok: false }, hydPrev }, renderDigest(v).subject) };
};

describe("renderDigestHtml — green morning", () => {
  const { html, attachments } = render(input(), facts());
  it("leads with the outcome", () => {
    expect(html).toContain("All good last night");
    expect(html).toContain("demand through 1 Jan");
  });
  it("compares both cities in one table", () => {
    expect(html).toContain("BANGALORE");
    expect(html).toContain("HYDERABAD");
    expect(html).toContain("₹11.80 Cr");
    expect(html).toContain("₹79.4 L");        // Hyderabad Max
    expect(html).toContain("▲ ₹0.4 L"); // 7,942,714 − 7,900,000
    expect(html).toContain("892");
    expect(html).toContain("Purchase ON");
    expect(html).toContain("Move ON");
    expect(html).toContain("68%");  // 2182/3201
    expect(html).toContain("28%");  // 912/3201
  });
  it("gives a list line its CSV, and escapes every value", () => {
    expect(html).toContain("See no-category.csv");
    expect(attachments.map((a) => a.name)).toEqual(["no-category.csv"]);
    expect(attachments[0].csv).toBe('sku,name\r\nGEARBOX,"Motor, with ""gearbox"""\r\n');
  });
  it("uses tables, never flex or grid (Outlook)", () => {
    expect(html).not.toMatch(/display:\s*(flex|grid)/);
  });
  // The Gmail iPhone app shrinks a fixed-width table to fit: that is what squeezed
  // the first preview. The container must be fluid with a max width.
  it("has no fixed-width container", () => {
    expect(html).not.toMatch(/<table[^>]*\swidth="(600|760)"/);
    expect(html).toContain("max-width:960px");
  });
});

describe("renderDigestHtml — red morning", () => {
  const i = input();
  i.invoices = { ...i.invoices, ok: false, reason: "exception", publishedPlan: ["2026-12-29", "2026-12-26"] };
  i.targets.inputs.invoiceDataThrough = "2026-12-29";
  const { html } = render(i, facts());
  it("names the failed step and says what to do", () => {
    expect(html).toContain("Invoices didn&#39;t land");
    expect(html).toContain("Impact");
    expect(html).toContain("older demand");
    expect(html).toContain("4 days old");
  });
});

describe("renderDigestHtml — facts missing or from another day", () => {
  const { html, attachments } = render(input(), null);
  it("still renders, with dashes and one honest line", () => {
    expect(html).toContain("All good last night");
    expect(html).toContain("weren't computed by last night's Min/Max run");
    expect(attachments).toEqual([]);
  });
});

describe("worthALook", () => {
  it("settings change: names the first, counts the rest, attaches all", () => {
    const i = input(); const v = assessNight(i);
    const f = facts({ settings: { blr: [{ path: "fixedUnitFloor.orderQtyPercentile", before: 90, after: 85 }], hyd: [{ path: "overallPeriod", before: 45, after: 30 }] }, categories: { count: 21, new: [], noCategory: [], noCategoryCount: 0 } });
    const items = worthALook(v, { now: NOW, facts: f, invoices: i.invoices, catalogue: i.catalogue, floors: i.floors, targets: i.targets, engine: i.engine, push: null, hydPrev: null });
    expect(items[0].html).toContain("fixedUnitFloor.orderQtyPercentile 90 → 85 and 1 more");
    expect(items[0].file!.csv).toContain("Hyderabad,overallPeriod,45,30");
  });
  it("an Apply with no change gets a line but no attachment", () => {
    const i = input(); const v = assessNight(i);
    const f = facts({ appliedAt: "2027-01-01T18:06:59Z", categories: { count: 21, new: [], noCategory: [], noCategoryCount: 0 } });
    const items = worthALook(v, { now: NOW, facts: f, invoices: i.invoices, catalogue: i.catalogue, floors: i.floors, targets: i.targets, engine: i.engine, push: null, hydPrev: null });
    expect(items).toHaveLength(1);
    expect(items[0].html).toContain("Apply clicked 1 Jan 23:36 (Bangalore). No setting changed.");
    expect(items[0].file).toBeUndefined();
  });
  it("input changes list before → after, with the hand upload time", () => {
    const i = input(); const v = assessNight(i);
    const f = facts({ byHand: { skuCeiling: "2027-01-01T18:05:06Z" }, categories: { count: 21, new: [], noCategory: [], noCategoryCount: 0 },
      inputs: { skuCeiling: { counts: { added: 1, removed: 0, changed: 1 }, added: [{ sku: "N", after: "DS01:6" }], removed: [], changed: [{ sku: "A", before: "DS03:12", after: "DS03:8" }] }, newSKUQty: null, hydFloors: null } });
    const [it0] = worthALook(v, { now: NOW, facts: f, invoices: i.invoices, catalogue: i.catalogue, floors: i.floors, targets: i.targets, engine: i.engine, push: null, hydPrev: null });
    expect(it0.html).toBe("SKU Ceiling: 1 changed, 1 new since yesterday (file uploaded by hand 23:35).");
    expect(it0.file!.csv).toBe("change,sku,before,after\r\nchanged,A,DS03:12,DS03:8\r\nnew,N,,DS01:6\r\n");
  });
});

describe("toCsv", () => {
  it("quotes commas, quotes and newlines", () => {
    expect(toCsv(["a"], [["x,y"], ['he said "hi"'], ["l1\nl2"]])).toBe('a\r\n"x,y"\r\n"he said ""hi"""\r\n"l1\nl2"\r\n');
  });
});

describe("renderDigestHtml — days of holding + memory chip", () => {
  const holding = { windowDays: 14, through: "2027-01-01",
    blr: { stockValue: 157924671, dailySales: 4985149, unpricedUnits: 613, doh: 31.7 },
    hyd: { stockValue: 12893379, dailySales: 246929, unpricedUnits: 0, doh: 52.2 } };
  it("shows stock at cost and days of holding, with the days the Max plans", () => {
    const { html } = render(input(), facts({ holding }));
    expect(html).toContain("Stock on hand (at cost)");
    expect(html).toContain("₹15.79 Cr");
    expect(html).toContain("32 days");
    expect(html).toContain("Max plans 24"); // 117,952,375 ÷ 4,985,149
    expect(html).toContain("52 days");
    expect(html).toContain("Max plans 32"); // 7,942,714 ÷ 246,929
  });
  it("a failed holding computation shows dashes, never breaks the email", () => {
    const { html } = render(input(), facts({ holding: { error: "boom" } }));
    expect(html).toContain("Days of holding");
    expect(html).toContain("All good last night");
  });
  it("memory chip: green text normally, amber label from 60%", () => {
    const i: any = input();
    i.memory = { totalMb: 1835, availableMb: 400, swapTotalMb: 1024, swapUsedPct: 65 };
    const { html } = render(i, facts());
    expect(html).toContain("DB memory 65% · rising");
    const { html: h2 } = render(input(), facts());
    expect(h2).toContain("DB memory unreadable");
  });
  it("calls the pills Nightly crons", () => {
    expect(render(input(), facts()).html).toContain("Nightly crons");
  });
});
