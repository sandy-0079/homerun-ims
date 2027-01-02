// Nightly facts for the digest (2027-01-02) — computed by api/run-engine.js, read by
// supabase/functions/nightly-digest. Pure: no I/O, no clock (`now` is injected).
//
// WHY HERE. The digest may only read small `params` rows (it must never load the
// ~18 MB invoice row or the ~8 MB team_data/global). The engine run already loads
// both, so it computes everything the digest needs from them and stores a SMALL
// summary (`params/nightlyFacts`) plus the baseline it diffs against
// (`team_data/nightly_snapshot`). Both rows have exactly one writer: the live run.
//
// ⚠ A DAY'S BASELINE, NOT THE LAST RUN'S. The engine fires twice (05:45 and 06:15).
// Diffing each run against the one before would make the 06:15 run — the one the
// digest reads — report "nothing changed" every morning. So the baseline only moves
// forward once per IST day: a second run on the same day keeps the first run's
// baseline, and "since yesterday" means since yesterday's engine run.

import { isPolicyNo } from "./skuPolicy.js";

const IST_MS = 5.5 * 3_600_000;
export const istDay = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 10);
const isActive = (m) => !!m && String(m.status ?? "Active").trim().toLowerCase() === "active";
const LIST_CAP = 2000; // rows per list kept in the facts row (the CSV shows them all up to this)

/** Purchase/Move ON among active SKUs, per city. Bangalore reads purchase/move,
 *  Hyderabad its own hydPurchase/hydMove (#51) — never the other city's flags. */
export function policyShares(skuMaster) {
  const out = { active: 0, blr: { purchaseOn: 0, moveOn: 0 }, hyd: { purchaseOn: 0, moveOn: 0 } };
  for (const m of Object.values(skuMaster || {})) {
    if (!m || typeof m !== "object" || !isActive(m)) continue;
    out.active++;
    if (!isPolicyNo(m.purchase)) out.blr.purchaseOn++;
    if (!isPolicyNo(m.move)) out.blr.moveOn++;
    if (!isPolicyNo(m.hydPurchase)) out.hyd.purchaseOn++;
    if (!isPolicyNo(m.hydMove)) out.hyd.moveOn++;
  }
  return out;
}

/** Active categories, and active SKUs with none. */
export function categoryFacts(skuMaster) {
  const cats = new Set();
  const noCategory = [];
  for (const [sku, m] of Object.entries(skuMaster || {})) {
    if (!m || typeof m !== "object" || !isActive(m)) continue;
    const c = String(m.category ?? "").trim();
    if (c) cats.add(c);
    else noCategory.push({ sku, name: String(m.name ?? "") });
  }
  noCategory.sort((a, b) => a.sku.localeCompare(b.sku));
  return { categories: [...cats].sort(), noCategory };
}

/** A per-SKU map ({sku: {ds: n | {min,max}}}) as one short string per SKU, so a
 *  baseline stays small and a CSV can show "before → after" readably. */
export function compactBySku(map) {
  const out = {};
  for (const [sku, v] of Object.entries(map || {})) {
    if (!v || typeof v !== "object") continue;
    out[sku] = Object.keys(v).sort().map((ds) => {
      const x = v[ds];
      return `${ds}:${x && typeof x === "object" ? `${x.min ?? 0}-${x.max ?? 0}` : x}`;
    }).join(" ");
  }
  return out;
}

/** Keyed diff of two compacted maps. Lists capped; counts are exact. */
export function diffCompact(before, after) {
  const b = before || {}, a = after || {};
  const added = [], removed = [], changed = [];
  for (const sku of Object.keys(a)) {
    if (!(sku in b)) added.push({ sku, after: a[sku] });
    else if (b[sku] !== a[sku]) changed.push({ sku, before: b[sku], after: a[sku] });
  }
  for (const sku of Object.keys(b)) if (!(sku in a)) removed.push({ sku, before: b[sku] });
  const by = (x, y) => x.sku.localeCompare(y.sku);
  return {
    counts: { added: added.length, removed: removed.length, changed: changed.length },
    added: added.sort(by).slice(0, LIST_CAP),
    removed: removed.sort(by).slice(0, LIST_CAP),
    changed: changed.sort(by).slice(0, LIST_CAP),
  };
}

// Stamps and bookkeeping, not settings: an Apply rewrites them every time.
const SETTINGS_IGNORE = new Set(["_backedUpAt", "refreshedAt", "copiedFromBangaloreAt", "updatedAt"]);

/** Leaf-level settings diff (objects recurse; arrays and scalars compare whole). */
export function diffSettings(before, after, path = "") {
  const out = [];
  const b = before && typeof before === "object" && !Array.isArray(before) ? before : null;
  const a = after && typeof after === "object" && !Array.isArray(after) ? after : null;
  if (b && a) {
    for (const k of [...new Set([...Object.keys(b), ...Object.keys(a)])].sort()) {
      if (!path && SETTINGS_IGNORE.has(k)) continue;
      out.push(...diffSettings(b[k], a[k], path ? `${path}.${k}` : k));
    }
    return out;
  }
  if (JSON.stringify(before) !== JSON.stringify(after)) out.push({ path, before: before ?? null, after: after ?? null });
  return out;
}

/** SKUs with a non-zero Max at `ds`. */
export function targetSkus(results, ds) {
  return Object.entries(results || {})
    .filter(([, r]) => (r?.stores?.[ds]?.max || 0) > 0)
    .map(([sku]) => sku)
    .sort();
}

const newer = (iso, sinceMs) => {
  const t = Date.parse(String(iso ?? ""));
  return Number.isFinite(t) && t > sinceMs ? iso : null;
};

/**
 * @param {object} i
 * @param {number} i.now
 * @param {object} i.skuMaster
 * @param {object} i.blrSettings       params/global as stored (NOT merged with defaults)
 * @param {object} i.skuCeiling
 * @param {object} i.newSKUQty
 * @param {object|null} i.hyd          { settings, floors, floorsUploadedAt, results, invValue, invoiceRows, demandThrough, floorsOnly } or null
 * @param {string|null} i.hydError
 * @param {object} i.provenance        params/uploadProvenance
 * @param {string|null} i.appliedAt    params/paramsBackup._backedUpAt
 * @param {object|null} i.prevSnapshot team_data/nightly_snapshot
 * @returns {{facts: object, snapshot: object}}
 */
export function buildNightlyFacts(i) {
  const today = istDay(i.now);
  const cat = categoryFacts(i.skuMaster);
  const hydTargets = i.hyd ? targetSkus(i.hyd.results, "HYDS01") : null;

  const current = {
    at: new Date(i.now).toISOString(),
    blrSettings: i.blrSettings ?? null,
    hydSettings: i.hyd?.settings ?? null,
    skuCeiling: compactBySku(i.skuCeiling),
    newSKUQty: compactBySku(i.newSKUQty),
    hydFloors: i.hyd ? compactBySku(i.hyd.floors) : null,
    categories: cat.categories,
    hydTargets,
  };

  const prev = i.prevSnapshot;
  // Same IST day → keep that day's baseline (see the header). Otherwise yesterday's
  // current becomes today's baseline. No snapshot at all → first reading: no diffs.
  const baseline = prev?.day === today ? prev.baseline ?? null : prev?.current ?? null;
  const sinceMs = baseline?.at ? Date.parse(baseline.at) : i.now - 86_400_000;

  const d = (k) => (baseline && baseline[k] && current[k] ? diffCompact(baseline[k], current[k]) : null);
  const settings = (b, a) => (b && a ? diffSettings(b, a) : []);

  const facts = {
    at: current.at,
    day: today,
    firstReading: !baseline,
    since: baseline?.at ?? null,
    policy: policyShares(i.skuMaster),
    categories: {
      count: cat.categories.length,
      new: baseline?.categories ? cat.categories.filter((c) => !baseline.categories.includes(c)) : [],
      noCategory: cat.noCategory.slice(0, LIST_CAP),
      noCategoryCount: cat.noCategory.length,
    },
    settings: {
      blr: settings(baseline?.blrSettings, current.blrSettings),
      hyd: settings(baseline?.hydSettings, current.hydSettings),
    },
    inputs: { skuCeiling: d("skuCeiling"), newSKUQty: d("newSKUQty"), hydFloors: d("hydFloors") },
    byHand: Object.fromEntries(Object.entries(i.provenance || {})
      .map(([k, v]) => [k, newer(v?.at, sinceMs)]).filter(([, at]) => at)),
    appliedAt: newer(i.appliedAt, sinceMs),
    hyd: i.hyd
      ? {
          ok: true,
          floorsOnly: !!i.hyd.floorsOnly,
          invValue: i.hyd.invValue ?? null,
          withTargets: hydTargets.length,
          added: baseline?.hydTargets ? hydTargets.filter((s) => !baseline.hydTargets.includes(s)).slice(0, LIST_CAP) : [],
          removed: baseline?.hydTargets ? baseline.hydTargets.filter((s) => !hydTargets.includes(s)).slice(0, LIST_CAP) : [],
          invoiceRows: i.hyd.invoiceRows ?? null,
          demandThrough: i.hyd.demandThrough ?? null,
          floors: Object.keys(i.hyd.floors || {}).length,
          floorsUploadedAt: i.hyd.floorsUploadedAt ?? null,
        }
      : { ok: false, error: i.hydError ?? "not computed" },
  };

  return { facts, snapshot: { day: today, current, baseline } };
}

/**
 * Days of holding per city (2027-01-02, owner-approved): stock on hand at cost ÷
 * average daily sales at cost over the last `days` invoice dates.
 *
 * ⚠ COST ON BOTH SIDES. Invoice rows carry quantity, not selling price, so sales are
 * valued at purchase price (cost of goods sold) — the same basis as the stock, which
 * makes the ratio like-for-like.
 * ⚠ 14 DAYS, NOT 15: two whole weeks, so every weekday counts once and the figure
 * does not wobble with an extra Sunday. Short also suits a growing store (Hyderabad).
 * Negative stock (the internal stock tool stores it as-is) counts as 0. A SKU with no
 * price is left out of BOTH sides and its units are reported.
 */
export function holdingFacts(stockData, priceData, invoiceData, days = 14) {
  const cityOf = (ds) => (ds === "HYDS01" ? "hyd" : "blr");
  const priceOf = (sku) => {
    const p = priceData?.[sku];
    const v = p && typeof p === "object" ? p.price ?? p.purchasePrice : p;
    return Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0;
  };
  const out = {
    windowDays: days, through: null,
    blr: { stockValue: 0, dailySales: 0, unpricedUnits: 0 },
    hyd: { stockValue: 0, dailySales: 0, unpricedUnits: 0 },
  };
  for (const [sku, byDs] of Object.entries(stockData || {})) {
    const p = priceOf(sku);
    for (const [ds, v] of Object.entries(byDs || {})) {
      const q = Math.max(0, Number(v?.stock_on_hand) || 0);
      if (!q) continue;
      if (p) out[cityOf(ds)].stockValue += q * p;
      else out[cityOf(ds)].unpricedUnits += q;
    }
  }
  const dates = [...new Set((invoiceData || []).map((r) => r.date))].sort();
  const win = new Set(dates.slice(-days));
  out.through = dates.at(-1) ?? null;
  const sales = { blr: 0, hyd: 0 };
  for (const r of invoiceData || []) {
    if (!win.has(r.date)) continue;
    const p = priceOf(r.sku);
    if (p) sales[cityOf(r.ds)] += (Number(r.qty) || 0) * p;
  }
  const n = Math.min(days, dates.length) || 1;
  for (const c of ["blr", "hyd"]) {
    out[c].stockValue = Math.round(out[c].stockValue);
    out[c].dailySales = Math.round(sales[c] / n);
    out[c].doh = out[c].dailySales > 0 ? +(out[c].stockValue / out[c].dailySales).toFixed(1) : null;
  }
  return out;
}
