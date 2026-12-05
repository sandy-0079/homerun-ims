import { describe, it, expect, vi } from "vitest";
import { buildPoTargetsPayload, validatePoTargetsPayload, pushPoTargets, PARTNER_DS } from "./poTargetsPush.js";
import { buildPoTargetsCsv } from "./poTargetsCsv.js";

const DS = ["DS01", "DS02"];
const master = {
  A1: { sku: "A1", name: "Cement", category: "Civil", brand: "UltraTech", status: "active", inventorisedAt: "DC", purchase: "Yes", move: "No" },
  B2: { sku: "B2", name: "Tap", category: "Plumbing", brand: "", status: "", inventorisedAt: "DS", purchase: "", move: "" },
  S3: { sku: "S3", name: "Paint", category: "Painting", brand: "AP", status: "active", inventorisedAt: "Supplier", purchase: "No", move: "Yes" },
};
const results = {
  A1: { dc: { min: 10, max: 20 }, stores: { DS01: { min: 2, max: 4 }, DS02: { min: 1, max: 3 } } },
  B2: { dc: { min: 0, max: 0 }, stores: { DS01: { min: 5, max: 9 } } },
};
const overrides = { A1: { DS02: { min: 6, max: 2 } } };
const args = { skuMaster: master, results, coreOverrides: overrides, dsList: DS };

describe("buildPoTargetsPayload", () => {
  it("maps rows to the API field names, lowercases yes/no, excludes Supplier", () => {
    const { payload, excludedSupplier } = buildPoTargetsPayload(args);
    expect(excludedSupplier).toEqual(["S3"]);
    expect(payload.rows).toEqual([
      { sku: "A1", item_name: "Cement", inventorised_at: "DC", category: "Civil", brand: "UltraTech", status: "Active",
        dc_min: 10, dc_max: 20, ds: { DS01: { min: 2, max: 4 }, DS02: { min: 6, max: 3 } }, purchase: "yes", move: "no" },
      { sku: "B2", item_name: "Tap", inventorised_at: "DS", category: "Plumbing", brand: "", status: "Active",
        dc_min: 0, dc_max: 0, ds: { DS01: { min: 5, max: 9 }, DS02: { min: 0, max: 0 } }, purchase: "yes", move: "yes" },
    ]);
  });

  it("carries exactly the numbers the PO CSV carries (one builder, two formats)", () => {
    const csv = buildPoTargetsCsv(args).split("\n").slice(1);
    const { payload } = buildPoTargetsPayload(args);
    for (const r of payload.rows) {
      const line = csv.find((l) => l.includes(`"${r.sku}"`)).split(",");
      const nums = line.slice(6, 6 + 2 + DS.length * 2).map(Number);
      expect(nums).toEqual([r.dc_min, r.dc_max, ...DS.flatMap((d) => [r.ds[d].min, r.ds[d].max])]);
    }
  });

  it("does NOT default a blank inventorisedAt to DC — the validator must name it", () => {
    const m = { X: { ...master.A1, sku: "X", inventorisedAt: "" } };
    const { payload } = buildPoTargetsPayload({ ...args, skuMaster: m });
    expect(validatePoTargetsPayload(payload)[0]).toMatch(/X: inventorised_at must be DS or DC/);
  });
});

describe("validatePoTargetsPayload", () => {
  const ok = () => buildPoTargetsPayload(args).payload;
  it("passes a clean payload", () => expect(validatePoTargetsPayload(ok())).toEqual([]));
  it("rejects an empty payload", () => expect(validatePoTargetsPayload({ rows: [] })).toEqual(["no rows to send"]));
  it("rejects case-insensitive duplicate SKUs", () => {
    const p = ok(); p.rows.push({ ...p.rows[0], sku: "a1" });
    expect(validatePoTargetsPayload(p).join()).toMatch(/duplicate sku/);
  });
  it("rejects a store outside the partner allowlist", () => {
    const p = ok(); p.rows[0].ds.DS09 = { min: 1, max: 2 };
    expect(validatePoTargetsPayload(p).join()).toMatch(/DS09 not yet confirmed/);
  });
  it("rejects negative or fractional quantities", () => {
    const p = ok(); p.rows[0].dc_min = -1; p.rows[1].ds.DS01.max = 1.5;
    expect(validatePoTargetsPayload(p)).toHaveLength(2);
  });
  it("partner allowlist is DS01–DS08", () => expect(PARTNER_DS).toHaveLength(8));
});

describe("pushPoTargets", () => {
  const env = { IMS_SYNC_TOKEN: "t", PO_TARGETS_BASE_URL: "https://x.test/api/config/v3/" };
  const reply = (status, body) => vi.fn().mockResolvedValue({ ok: status < 300, status, text: async () => body });

  it("skips without calling out when not configured", async () => {
    const f = vi.fn();
    const r = await pushPoTargets({ ...args, env: {}, fetchImpl: f });
    expect(r).toMatchObject({ ok: false, skipped: "not configured" });
    expect(f).not.toHaveBeenCalled();
  });

  it("POSTs JSON with the bearer token and reports success", async () => {
    const f = reply(200, '{"rows":2}');
    const r = await pushPoTargets({ ...args, env, fetchImpl: f });
    expect(r).toMatchObject({ ok: true, rows: 2, acceptedRows: 2, excludedSupplier: 1, httpStatus: 200 });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://x.test/api/config/v3/ims/po-targets");
    expect(init.headers.Authorization).toBe("Bearer t");
    expect(JSON.parse(init.body).rows).toHaveLength(2);
  });

  it("never sends when validation fails", async () => {
    const f = vi.fn();
    const m = { X: { ...master.A1, sku: "X", inventorisedAt: "" } };
    const r = await pushPoTargets({ ...args, skuMaster: m, env, fetchImpl: f });
    expect(r.ok).toBe(false);
    expect(r.validationErrors.length).toBeGreaterThan(0);
    expect(f).not.toHaveBeenCalled();
  });

  it("reports an HTTP error without throwing", async () => {
    const r = await pushPoTargets({ ...args, env, fetchImpl: reply(400, '{"error":"bad"}') });
    expect(r).toMatchObject({ ok: false, httpStatus: 400, error: "HTTP 400" });
  });

  it("treats a row-count mismatch in the reply as failure", async () => {
    const r = await pushPoTargets({ ...args, env, fetchImpl: reply(200, '{"rows":1}') });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/accepted 1 rows, sent 2/);
  });

  it("reports a network failure / timeout without throwing", async () => {
    const r1 = await pushPoTargets({ ...args, env, fetchImpl: vi.fn().mockRejectedValue(new Error("ECONNRESET")) });
    expect(r1.error).toMatch(/network: ECONNRESET/);
    const hang = (_u, { signal }) => new Promise((_, rej) => signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    const r2 = await pushPoTargets({ ...args, env, fetchImpl: hang, timeoutMs: 10 });
    expect(r2.error).toMatch(/timeout after 10ms/);
  });
});
