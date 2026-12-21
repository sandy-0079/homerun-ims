// Hyderabad PO CSV (spec §3.6). Mirrors buildPoTargetsCsv: every master SKU, master
// order, quoted text fields, bare numbers.
//
// ⚠⚠ THE HEADER IS A FROZEN CONTRACT from day one — the PO team's Hyderabad sheet keys
// on column POSITION. Columns are only ever APPENDED.
//
// 2026-12-21: `Purchase` was renamed IN PLACE to `HYD_Purchase` (no position moved) and
// `HYD_Move · BLR_Purchase · BLR_Move` appended — grouped by city (owner's call; the three
// were new that day, so no existing formula could key on them). All four are the plain Zoho flags,
// normalised Yes/No — the same meaning as in the Bangalore file, so one header never
// means two things. Before this, the column was IMS's computed decision; the Min/Max
// columns now carry the outcome, as they always have in Bangalore. HYD_Move is display
// only (Hyderabad has no DC→DS transfers).

import { q } from "../poTargetsCsv.js";
import { normaliseStatus } from "../skuStatus.js";
import { normalisePolicy } from "../skuPolicy.js";

const STORE = "HYDS01";

export const HYD_PO_CSV_HEADERS = [
  "Item Name", "Inventorised At", "SKU", "Category", "Brand", "Status",
  "HYDS01 Min", "HYDS01 Max", "HYD_Purchase",
  "HYD_Move", "BLR_Purchase", "BLR_Move",
];

const num = (v) => (Number.isFinite(v) ? v : 0);

/** @returns {string|null} CSV text, or null if the master is empty */
// `floors` / `hydParams` are still accepted (callers pass them) but no longer needed:
// the tag columns are the plain Zoho flags, not a computed decision.
export function buildHydPoCsv({ skuMaster, hydResults } = {}) {
  const skus = Object.values(skuMaster || {});
  if (!skus.length) return null;
  const res = hydResults || {};

  const lines = skus.map((s) => {
    const st = res[s.sku]?.stores?.[STORE];
    return [
      q(s.name || s.sku),
      q(s.inventorisedAt || "DC"),
      q(s.sku),
      q(s.category || ""),
      q(s.brand || ""),
      q(normaliseStatus(s.status)),
      num(st?.min),
      num(st?.max),
      q(normalisePolicy(s.hydPurchase)),
      q(normalisePolicy(s.hydMove)),
      q(normalisePolicy(s.purchase)),
      q(normalisePolicy(s.move)),
    ].join(",");
  });
  return [HYD_PO_CSV_HEADERS.map(q).join(","), ...lines].join("\n");
}

export function hydPoCsvFilename(dateIso) {
  const m = /^\d{4}-\d{2}-\d{2}/.exec(String(dateIso ?? ""));
  return `PO_Hyderabad_${m ? m[0] : "unknown"}.csv`;
}
