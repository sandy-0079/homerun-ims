// Dry run of the nightly PO-targets push (src/poTargetsPush.js) against LIVE data.
//
// READ-ONLY on Supabase. Runs the engine exactly as api/run-engine.js does, builds
// and validates the payload, and writes it to a file you can hand to the checkout
// team. It sends NOTHING unless you pass --send, and --send refuses any URL that is
// not preprod, so this script can never replace the prod checkout map.
//
//   set -a; . ./.env; set +a
//   npx vite-node scripts/dryrun-po-targets-push.mjs [out.json]
//
//   # optional, preprod only — token from the env, never on the command line:
//   IMS_SYNC_TOKEN=… PO_TARGETS_BASE_URL=http://api-preprod.home-run.co/hr-config/api/config/v3 \
//     npx vite-node scripts/dryrun-po-targets-push.mjs out.json --send
//
// ⚠ Payload numbers are whatever the data says at run time — never compare them
// against a hardcoded expectation (root CLAUDE.md, "derive the expected value").

import { writeFileSync } from "node:fs";
import { runEngine } from "../src/engine/index.js";
import { DEFAULT_PARAMS, DS_LIST, liveDsList } from "../src/engine/constants.js";
import { loadParamConfigRows } from "../src/paramConfigRows.js";
import { buildPoTargetsPayload, validatePoTargetsPayload, pushPoTargets } from "../src/poTargetsPush.js";

const args = process.argv.slice(2);
const send = args.includes("--send");
const out = args.find((a) => !a.startsWith("--")) || "po-targets-payload.json";

const B = `${process.env.VITE_SUPABASE_URL}/rest/v1`;
const K = process.env.VITE_SUPABASE_ANON_KEY;
if (!process.env.VITE_SUPABASE_URL || !K) throw new Error("load .env first: set -a; . ./.env; set +a");
const H = { apikey: K, Authorization: `Bearer ${K}` };
const load = async (t, id) =>
  (await (await fetch(`${B}/${t}?select=payload&id=eq.${id}`, { headers: H })).json())[0]?.payload ?? null;

const [p, team, inv, ov] = await Promise.all([
  load("params", "global"), load("team_data", "global"),
  load("team_data", "invoice_data"), load("overrides", "global"),
]);
const params = p ? { ...DEFAULT_PARAMS, ...p } : { ...DEFAULT_PARAMS };
Object.assign(params, (await loadParamConfigRows((id) => load("params", id), DS_LIST)).extra);

const skuMaster = team?.skuMaster ?? {};
const results = runEngine(
  inv?.invoiceData ?? [], skuMaster, team?.minReqQty ?? {}, team?.priceData ?? {},
  new Set(team?.deadStock ?? []), team?.newSKUQty ?? {}, params, team?.skuCeiling ?? {},
);
const dsList = liveDsList(params);
const input = { skuMaster, results, coreOverrides: ov ?? {}, dsList };

const { payload, excludedSupplier } = buildPoTargetsPayload(input);
const errors = validatePoTargetsPayload(payload);
const json = JSON.stringify(payload);
writeFileSync(out, json);

const zeros = payload.rows.filter((r) => !r.dc_max && Object.values(r.ds).every((v) => !v.max)).length;
console.log(`wrote ${out}`);
console.log(`  stores      ${dsList.join(",")}`);
console.log(`  rows        ${payload.rows.length}  (master ${Object.keys(skuMaster).length}, Supplier left out ${excludedSupplier.length}: ${excludedSupplier.join(", ")})`);
console.log(`  all-zero    ${zeros} rows (checkout routes these to DC01, agreed 2026-12-05)`);
console.log(`  size        ${(json.length / 1024).toFixed(0)} KB of 10,240 KB`);
console.log(`  validation  ${errors.length ? "FAILED\n    " + errors.join("\n    ") : "ok"}`);

if (send) {
  const base = process.env.PO_TARGETS_BASE_URL || "";
  if (!/preprod/i.test(base)) throw new Error(`--send is preprod-only; refusing ${base || "(unset)"}`);
  if (errors.length) throw new Error("not sending a payload that fails validation");
  const r = await pushPoTargets({ ...input, env: { IMS_SYNC_TOKEN: process.env.IMS_SYNC_TOKEN, PO_TARGETS_BASE_URL: base } });
  console.log("  push        ", JSON.stringify(r));
}
