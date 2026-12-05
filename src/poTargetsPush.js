// Nightly push of the PO targets to HomeRun's checkout config API
// (`POST {base}/ims/po-targets`, spec: Claude Doc "IMS PO Targets API: integration guide").
//
// ROLLOUT (#46): preprod env vars → nights checked on both sides → GATE: Shopify
// variant-SKU match rate (their `sku` is the Shopify variant SKU, ours is Zoho's) →
// prod URL + a FRESH prod token. Rollback = unset PO_TARGETS_BASE_URL. Not built: a
// digest line. Handover page for the checkout team:
// https://claude.ai/artifact/Y9eGiYucjchJbNwKPDXA9n
//
// ⚠⚠ THIS FEEDS CHECKOUT, NOT A SHEET. Their side replaces its whole map atomically on
// every accepted push and uses it immediately for ETA and order-split routing. So:
//   - The payload is built from the SAME rows as the PO team CSV (`buildPoTargetsRows`),
//     never a second copy of "which number goes in which store".
//   - Everything their validator would reject is rejected HERE first, so a bad night
//     fails in our status row with a readable reason instead of a bare 400.
//   - A failed push NEVER fails the engine run. Their map keeps the previous night's
//     values, which is the correct degradation.
//
// ⚠ PARTNER_DS is deliberately a FIXED allowlist, not `DS_LIST`. Their map knows
// DS01–DS08 and they asked us not to send a ninth store until they confirm. When DS09
// goes live, the push FAILS VALIDATION, loudly, rather than silently dropping the
// store. Widening this list is the confirmation step.
//
// ⚠ Supplier-inventorised SKUs are LEFT OUT (decision 2026-12-05): their API accepts
// only DS|DC, and a guessed value would route a supplier-shipped line through a
// warehouse. They are counted in the status row so the omission stays visible.

import { buildPoTargetsRows } from "./poTargetsCsv.js";

export const PARTNER_DS = ["DS01", "DS02", "DS03", "DS04", "DS05", "DS06", "DS07", "DS08"];
export const PUSH_MAX_BYTES = 10 * 1024 * 1024;
export const PUSH_TIMEOUT_MS = 20_000;

const yesNo = (v) => (String(v).toLowerCase() === "no" ? "no" : "yes");
const isInt = (v) => Number.isInteger(v) && v >= 0;

/**
 * Build `{rows:[...]}` for their API from the shared PO rows.
 * @returns {{ payload: {rows: object[]}, excludedSupplier: string[] }}
 */
export function buildPoTargetsPayload({ skuMaster, results, coreOverrides, dsList }) {
  const rows = buildPoTargetsRows({ skuMaster, results, coreOverrides, dsList });
  const excludedSupplier = [];
  const out = [];
  for (const r of rows) {
    const inv = String(r.inventorisedAtRaw ?? "").trim().toUpperCase();
    if (inv === "SUPPLIER") {
      excludedSupplier.push(r.sku);
      continue;
    }
    const ds = {};
    for (const code of dsList) ds[code] = { min: r.ds[code].min, max: r.ds[code].max };
    out.push({
      sku: r.sku,
      item_name: r.itemName,
      // Raw value, uppercased. Blank or anything else is left as-is so the validator
      // below names it — for checkout a guessed DS/DC is a routing decision.
      inventorised_at: inv,
      category: r.category,
      brand: r.brand,
      status: r.status,
      dc_min: r.dcMin,
      dc_max: r.dcMax,
      ds,
      purchase: yesNo(r.purchase),
      move: yesNo(r.move),
    });
  }
  return { payload: { rows: out }, excludedSupplier };
}

/**
 * Mirror of their validation rules, plus our store allowlist and the size cap.
 * @returns {string[]} errors; empty means safe to send. Capped so a systemic fault
 *   does not produce a 3,000-line status row.
 */
export function validatePoTargetsPayload(payload, { maxErrors = 20 } = {}) {
  const errors = [];
  const add = (m) => errors.length < maxErrors && errors.push(m);
  const rows = payload?.rows;
  if (!Array.isArray(rows) || rows.length === 0) return ["no rows to send"];

  const seen = new Set();
  for (const r of rows) {
    const sku = String(r.sku ?? "").trim();
    if (!sku) { add("row with empty sku"); continue; }
    const key = sku.toLowerCase();
    if (seen.has(key)) add(`duplicate sku (case-insensitive): ${sku}`);
    seen.add(key);
    if (r.inventorised_at !== "DS" && r.inventorised_at !== "DC")
      add(`${sku}: inventorised_at must be DS or DC, got "${r.inventorised_at}"`);
    for (const f of ["purchase", "move"])
      if (r[f] !== "yes" && r[f] !== "no") add(`${sku}: ${f} must be yes or no, got "${r[f]}"`);
    for (const f of ["dc_min", "dc_max"])
      if (!isInt(r[f])) add(`${sku}: ${f} must be an integer ≥ 0, got ${r[f]}`);
    for (const [code, v] of Object.entries(r.ds || {})) {
      if (!PARTNER_DS.includes(code)) add(`${code} not yet confirmed by HomeRun's checkout team — widen PARTNER_DS only after they confirm`);
      if (!isInt(v?.min) || !isInt(v?.max)) add(`${sku}: ${code} min/max must be integers ≥ 0`);
    }
  }
  const bytes = Buffer.byteLength(JSON.stringify(payload));
  if (bytes > PUSH_MAX_BYTES) add(`payload ${bytes} bytes exceeds ${PUSH_MAX_BYTES}`);
  return [...new Set(errors)];
}

/**
 * Build, validate and send. Never throws.
 *
 * @param {object} args.env  { IMS_SYNC_TOKEN, PO_TARGETS_BASE_URL }; either missing →
 *   `skipped: "not configured"`, which is the state prod ships in.
 * @returns status object suitable for `params/poTargetsPushStatus`
 */
export async function pushPoTargets({ skuMaster, results, coreOverrides, dsList, env = {}, fetchImpl = fetch, timeoutMs = PUSH_TIMEOUT_MS }) {
  const base = String(env.PO_TARGETS_BASE_URL || "").replace(/\/+$/, "");
  const token = env.IMS_SYNC_TOKEN || "";
  const status = { ok: false, endpoint: base ? `${base}/ims/po-targets` : null };
  if (!base || !token) return { ...status, skipped: "not configured" };

  let built;
  try {
    built = buildPoTargetsPayload({ skuMaster, results, coreOverrides, dsList });
  } catch (e) {
    return { ...status, error: `build failed: ${e.message}` };
  }
  status.rows = built.payload.rows.length;
  status.excludedSupplier = built.excludedSupplier.length;
  status.excludedSupplierSkus = built.excludedSupplier.slice(0, 50);

  const errors = validatePoTargetsPayload(built.payload);
  if (errors.length) return { ...status, error: "validation failed — nothing sent", validationErrors: errors };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const t0 = Date.now();
  try {
    const res = await fetchImpl(status.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(built.payload),
      signal: ctrl.signal,
    });
    const text = await res.text().catch(() => "");
    status.httpStatus = res.status;
    status.ms = Date.now() - t0;
    if (!res.ok) return { ...status, error: `HTTP ${res.status}`, response: text.slice(0, 1000) };
    let body = null;
    try { body = JSON.parse(text); } catch { /* non-JSON 2xx is still a success */ }
    // They answer {"rows": N}. A mismatch means they stored something other than what
    // we sent — report it as a failure, not a footnote.
    if (body && Number.isFinite(body.rows) && body.rows !== status.rows)
      return { ...status, error: `accepted ${body.rows} rows, sent ${status.rows}`, response: text.slice(0, 1000) };
    return { ...status, ok: true, acceptedRows: body?.rows ?? null };
  } catch (e) {
    status.ms = Date.now() - t0;
    return { ...status, error: e.name === "AbortError" ? `timeout after ${timeoutMs}ms` : `network: ${e.message}` };
  } finally {
    clearTimeout(timer);
  }
}
