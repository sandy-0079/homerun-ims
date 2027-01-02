// Nightly digest — the one-glance HTML email + its CSV attachments (2027-01-02).
//
// PURE. Takes the verdict assessNight() already computed plus the small rows the
// digest reads (`params/nightlyFacts` among them, written by api/run-engine.js) and
// returns { html, attachments }. It decides NOTHING about the alert level: the
// banner colour is `verdict.level`, exactly as the text email's subject. So the
// HTML can never be greener or redder than the text it replaces.
//
// ⚠ EMAIL HTML, NOT WEB HTML: tables and inline styles only. Gmail drops <style>
// in some views and Outlook ignores flex/grid, so a layout built on them falls
// apart in exactly the inbox where it matters. Every value is escaped.
//
// ⚠ FACTS ARE OPTIONAL. If `nightlyFacts` is missing, unreadable or from another
// day, the city cards show "—" for what only it knows and one line says so. It is a
// reporting nicety riding in a watchdog: it must never stop the email.
//
// Design: https://claude.ai/artifact/FjHn6dNGFoSgjyDZH98ede (owner-approved 2027-01-02).

import type { Verdict } from "./nightlyDigest.ts";

export type Attachment = { name: string; csv: string };
export type Ctx = {
  now: number;
  facts: any | null;        // params/nightlyFacts — only if facts.day === today
  invoices: any;
  catalogue: any;
  floors: any;
  targets: any;             // params/toTargets (refreshedAt, inputs, invValue)
  engine: any;              // params/engineRunStatus
  push: any;                // params/poTargetsPushStatus
  hydPrev: { date: string; hydMin: number; hydMax: number } | null;
};

const IST = 5.5 * 3_600_000;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const fmt = (v: unknown) => (n(v) === null ? "—" : (v as number).toLocaleString("en-IN"));
const hm = (iso: unknown) => {
  const t = Date.parse(String(iso ?? ""));
  return Number.isFinite(t) ? new Date(t + IST).toISOString().slice(11, 16) : null;
};
const dayLabel = (ymd: string | null) => {
  if (!ymd) return "—";
  const d = new Date(ymd + "T00:00:00Z");
  return `${d.getUTCDate()} ${d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" })}`;
};
const cr = (v: number) => (v >= 1e7 ? `₹${(v / 1e7).toFixed(2)} Cr` : `₹${(v / 1e5).toFixed(1)} L`);
const lakhMove = (d: number) => `${d > 0 ? "▲" : d < 0 ? "▼" : "="} ₹${Math.abs(d / 1e5).toFixed(1)} L`;
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);

export function toCsv(header: string[], rows: unknown[][]): string {
  const cell = (v: unknown) => {
    const s = Array.isArray(v) || (v && typeof v === "object") ? JSON.stringify(v) : String(v ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

// ── palette ──────────────────────────────────────────────────────────────────
const C = {
  ink: "#1f2937", mute: "#5b6573", line: "#e5e7eb", card: "#f7f9fb", hydCard: "#f5f7ff",
  green: "#16a34a", greenDark: "#166534", amber: "#b45309", red: "#b91c1c", redDark: "#991b1b", redBg: "#fef2f2", grey: "#9ca3af",
};
const BANNER = { green: C.greenDark, amber: C.amber, red: C.redDark } as const;

type Item = { dot: string; html: string; file?: Attachment };

/** The Worth-a-look lines, each with its CSV when there is a list behind it. */
export function worthALook(v: Verdict, ctx: Ctx): Item[] {
  const f = ctx.facts;
  const items: Item[] = [];
  const add = (dot: string, html: string, file?: Attachment) => items.push({ dot, html, file });

  // Existing flags the guards let through (unchanged meaning; Purchase/Move lines
  // moved to the city cards, so `policy` and `policyMoveNoEffect` are not repeated).
  const toSupplier: string[] = Array.isArray(ctx.catalogue?.invAtChanged?.toSupplier) ? ctx.catalogue.invAtChanged.toSupplier : [];
  if (toSupplier.length) add(C.amber, `${toSupplier.length} SKU${toSupplier.length === 1 ? "" : "s"} moved to Supplier in Zoho: Min/Max now 0 everywhere.`,
    { name: "moved-to-supplier.csv", csv: toCsv(["sku"], toSupplier.map((s) => [s])) });
  for (const fl of v.flags) {
    if (fl.key === "unknownSku" || fl.key === "targetsBehind" || fl.key === "policyUnrecognised") add(fl.level === "green" ? C.grey : C.amber, esc(fl.detail));
  }
  if (v.facts.floorDuplicateRows && v.facts.floorDuplicateRows > 0) {
    add(C.grey, `Floor sheet: ${v.facts.floorDuplicateRows} duplicate row${v.facts.floorDuplicateRows === 1 ? "" : "s"} (the later row wins).`,
      { name: "floor-sheet-duplicates.csv", csv: toCsv(["sku"], (v.facts.floorDuplicateSkus as string[]).map((s) => [s])) });
  }
  if (v.facts.toSkipped) {
    const t = v.facts.toSkipped;
    add(C.grey, `${t.total} TO line${t.total === 1 ? "" : "s"} skipped: item inactive in Zoho${t.tos.length ? ` (${t.tos.length} TO${t.tos.length === 1 ? "" : "s"})` : ""}.`,
      { name: "to-lines-skipped.csv", csv: toCsv(["sku", "name"], t.skus.map((s: string, i: number) => [s, t.names[i]])) });
  }
  if (v.facts.deactivated && v.facts.deactivated > 0) add(C.grey, `${fmt(v.facts.deactivated)} SKUs deactivated in Zoho overnight.`);
  if (!f) return items;

  // From nightlyFacts.
  const settings = [...(f.settings?.blr ?? []).map((s: any) => ["Bangalore", s.path, s.before, s.after]),
                    ...(f.settings?.hyd ?? []).map((s: any) => ["Hyderabad", s.path, s.before, s.after])];
  if (settings.length) {
    const first = settings[0];
    add(C.amber, `Settings changed: ${esc(first[0])} ${esc(first[1])} ${esc(JSON.stringify(first[2]))} → ${esc(JSON.stringify(first[3]))}${settings.length > 1 ? ` and ${settings.length - 1} more` : ""}.`,
      { name: "settings-changes.csv", csv: toCsv(["city", "setting", "before", "after"], settings) });
  } else if (f.appliedAt) {
    add(C.grey, `Apply clicked ${esc(dayLabel(new Date(Date.parse(f.appliedAt) + IST).toISOString().slice(0, 10)))} ${esc(hm(f.appliedAt))} (Bangalore). No setting changed.`);
  }
  const inputLine = (key: string, label: string, file: string) => {
    const d = f.inputs?.[key];
    if (!d) return;
    const c = d.counts ?? {};
    const total = (c.added || 0) + (c.removed || 0) + (c.changed || 0);
    if (!total) return;
    const hand = f.byHand?.[key === "hydFloors" ? "__none" : key];
    const parts = [c.changed && `${fmt(c.changed)} changed`, c.added && `${fmt(c.added)} new`, c.removed && `${fmt(c.removed)} removed`].filter(Boolean).join(", ");
    add(C.amber, `${label}: ${parts} since yesterday${hand ? ` (file uploaded by hand ${esc(hm(hand))})` : ""}.`,
      { name: file, csv: toCsv(["change", "sku", "before", "after"], [
        ...d.changed.map((x: any) => ["changed", x.sku, x.before, x.after]),
        ...d.added.map((x: any) => ["new", x.sku, "", x.after]),
        ...d.removed.map((x: any) => ["removed", x.sku, x.before, ""]),
      ]) });
  };
  inputLine("skuCeiling", "SKU Ceiling", "sku-ceiling-changes.csv");
  inputLine("newSKUQty", "Bangalore floors", "floors-changes.csv");
  inputLine("hydFloors", "Hyderabad floors", "hyderabad-floors-changes.csv");
  if (f.categories?.new?.length) add(C.amber, `New categor${f.categories.new.length === 1 ? "y" : "ies"} since yesterday: ${esc(f.categories.new.join(", "))}. On the default strategy until one is set.`);
  if (f.categories?.noCategoryCount) add(C.amber, `${fmt(f.categories.noCategoryCount)} active SKUs have no category in Zoho.`,
    { name: "no-category.csv", csv: toCsv(["sku", "name"], f.categories.noCategory.map((x: any) => [x.sku, x.name])) });
  if (f.hyd?.ok && (f.hyd.added.length || f.hyd.removed.length)) add(C.grey, `Hyderabad Min/Max: ${f.hyd.added.length} SKUs gained targets, ${f.hyd.removed.length} lost them.`,
    { name: "hyderabad-min-max-changes.csv", csv: toCsv(["change", "sku"], [...f.hyd.added.map((s: string) => ["gained", s]), ...f.hyd.removed.map((s: string) => ["lost", s])]) });
  if (f.hyd && !f.hyd.ok) add(C.amber, `Hyderabad numbers not computed last night: ${esc(f.hyd.error)}.`);
  return items;
}

// ── Layout C (owner's pick, 2027-01-02): one city COMPARISON TABLE ────────────
// Why a table: the first layout (2×2 cards in a fixed 600px card) was squeezed by
// the Gmail iPhone app (wrapped values, overlapping bars, a crushed memory card)
// and left wide empty margins on a Mac. A plain table renders the same everywhere.
// ⚠ No `width="…"` attribute on the container: Gmail's app shrinks a fixed-width
// table to fit, which is exactly what broke. `width:100%; max-width:760px` instead.
const label = (t: string) => `<div style="font-size:11px;font-weight:600;letter-spacing:0.08em;color:${C.mute};text-transform:uppercase;margin:0 0 10px">${esc(t)}</div>`;

function pill(state: "ok" | "bad" | "warn" | "idle", name: string, sub: string) {
  const bg = { ok: "#dcfce7", bad: "#fee2e2", warn: "#fef3c7", idle: "#f3f4f6" }[state];
  const fg = { ok: C.greenDark, bad: C.redDark, warn: C.amber, idle: "#4b5563" }[state];
  const mark = { ok: "✓", bad: "✕", warn: "!", idle: "→" }[state];
  return `<span style="display:inline-block;background:${bg};color:${fg};border-radius:999px;padding:6px 12px;font-size:13px;font-weight:600;margin:0 6px 8px 0;white-space:nowrap">${mark} ${esc(name)} <span style="font-weight:400;color:${state === "ok" || state === "idle" ? C.mute : fg}">${esc(sub)}</span></span>`;
}

const IMPACT: Record<string, string> = {
  invoices: "Both cities' Min/Max use older demand. Stock, POs and TOs are unaffected.",
  catalogue: "New SKUs and Zoho changes since then are not in Min/Max yet.",
  floors: "Floor changes on the ops sheet since then are not live.",
  engine: "The TO tool is using older targets. IMS itself recomputes on load.",
};
const TITLE: Record<string, string> = {
  invoices: "Invoices didn't land", catalogue: "Catalogue didn't sync", floors: "Floors didn't sync", engine: "Min/Max run didn't land",
};
const small = (t: string, color: string = C.mute, bold = false) => `<br><span style="font-size:12px;color:${color};font-weight:${bold ? 600 : 400}">${t}</span>`;
const delta = (d: number | null) => d === null ? "" : small(lakhMove(d), d >= 0 ? C.greenDark : C.redDark, true);
const signed = (a: number, r: number) => (a || r ? `+${a} / −${r}` : "±0");

export function renderDigestHtml(v: Verdict, ctx: Ctx, subject: string): { html: string; attachments: Attachment[] } {
  const f = ctx.facts;
  const bad = v.checks.filter((c) => c.level !== "green");
  const chk = (k: string) => v.checks.find((c) => c.key === k)!;
  const st = (k: string): "ok" | "bad" | "warn" => (chk(k).level === "green" ? "ok" : chk(k).level === "red" ? "bad" : "warn");

  // Banner
  const title = v.level === "green" ? "All good last night"
    : bad.length === 1 ? TITLE[bad[0].key] ?? `${bad[0].label} needs attention`
    : bad.length > 1 ? `${bad.length} steps need attention` : "Ran fine, but worth a look";
  const lagDays = v.facts.demandThrough ? Math.round((Date.parse(v.today) - Date.parse(v.facts.demandThrough)) / 86_400_000) : null;
  const sub = `Min/Max on demand through ${esc(dayLabel(v.facts.demandThrough))}${lagDays && lagDays > 1 ? ` (${lagDays} days old)` : ""} · ${esc(dayLabel(istDate(ctx.now)))}, 06:30`;
  const banner = `<tr><td style="background:${BANNER[v.level]};color:#ffffff;padding:20px 24px"><div style="font-size:22px;font-weight:700;color:#ffffff">${esc(title)}</div><div style="font-size:14px;color:#ffffff;opacity:0.92;margin-top:2px">${sub}</div></td></tr>`;

  // The night, as wrapping pills
  const inv = st("invoices");
  const eng = st("engine");
  const night = [
    pill(st("catalogue"), "Catalogue", st("catalogue") === "ok" ? hm(ctx.catalogue?.at) ?? "ok" : "missed"),
    pill(inv, "Invoices", inv === "ok" ? hm(ctx.invoices?.publishedAt) ?? "ok" : ctx.invoices?.reason ? String(ctx.invoices.reason).replace(/_/g, " ") : "not published"),
    pill(st("floors"), "Floors", st("floors") === "ok" ? hm(ctx.floors?.at) ?? "ok" : "missed"),
    pill(eng === "ok" && inv !== "ok" ? "warn" : eng, "Min/Max", eng !== "ok" ? "missed" : inv !== "ok" ? "on old data" : hm(ctx.targets?.refreshedAt) ?? "ok"),
    pill(ctx.push?.ok ? "ok" : "idle", "Checkout", ctx.push?.ok ? hm(ctx.push?.at) ?? "ok" : "not live"),
  ].join("");

  // What / Impact / Do — only when a stage failed
  const wid = bad.length ? `<tr><td style="padding:0 24px 18px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${C.redBg};border-radius:10px"><tr><td style="padding:14px 16px;font-size:14px;line-height:1.45;color:${C.ink}">${
    bad.map((c) => `<div style="margin:4px 0"><b style="color:${C.redDark}">What</b>&nbsp; ${esc(c.label)}: ${esc(c.detail)}</div><div style="margin:4px 0"><b style="color:${C.redDark}">Impact</b>&nbsp; ${esc(IMPACT[c.key] ?? "")}</div><div style="margin:4px 0"><b style="color:${C.redDark}">Do</b>&nbsp; ${esc(c.remedy)}</div>`).join(`<div style="height:8px"></div>`)
  }</td></tr></table></td></tr>` : "";

  // City comparison table
  const stale = inv !== "ok";
  const iv = v.facts.invValue, d = v.facts.invValueDelta;
  const h = f?.hyd?.ok ? f.hyd : null;
  const hydRows = h ? n(h.invoiceRows) : null;
  const blrRows = n(v.facts.invoiceRows) !== null && hydRows !== null ? (v.facts.invoiceRows as number) - hydRows : v.facts.invoiceRows;
  const hd = h?.invValue && ctx.hydPrev ? h.invValue.max - ctx.hydPrev.hydMax : null;
  const p = f?.policy;
  const share = (city: "blr" | "hyd", k: "purchaseOn" | "moveOn") => p ? `${pct(p[city][k], p.active)}%${small(fmt(p[city][k]))}` : "—";
  const demand = (rows: number | null) => stale
    ? `<span style="color:${C.redDark}">to ${esc(dayLabel(v.facts.demandThrough))}</span>${small(`${lagDays ?? "?"} days old`, C.redDark, true)}`
    : `to ${esc(dayLabel(v.facts.demandThrough))}${small(`${fmt(rows)} lines`)}`;
  const rows: [string, string, string][] = [
    [`Inventory value (Max)${small("▲▼ vs yesterday")}`, iv ? `${cr(iv.max)}${delta(d ? d.absMax : null)}` : "—", h?.invValue ? `${cr(h.invValue.max)}${delta(hd)}` : "—"],
    ["Inventory value (Min)", iv ? cr(iv.min) : "—", h?.invValue ? cr(h.invValue.min) : "—"],
    ["SKUs with Min/Max",
      `${fmt(v.facts.targets)}${v.facts.targetsAdded === null ? "" : small(signed(v.facts.targetsAdded, v.facts.targetsRemoved ?? 0))}`,
      h ? `${fmt(h.withTargets)}${small(f.firstReading ? "first reading" : signed(h.added.length, h.removed.length))}` : "—"],
    ["Demand data", demand(blrRows), h ? demand(hydRows) : "—"],
    ["Purchase ON", share("blr", "purchaseOn"), share("hyd", "purchaseOn")],
    ["Move ON", share("blr", "moveOn"), share("hyd", "moveOn")],
    ["Floors", fmt(v.facts.floors), h ? `${fmt(h.floors)}${h.floorsOnly ? small("floors only") : ""}` : "—"],
    ["Stock synced", f?.stock?.blr ? esc(hm(f.stock.blr)) : "—", f?.stock?.hyd ? esc(hm(f.stock.hyd)) : "—"],
  ];
  const cell = (x: string, first = false) => `<td valign="top" style="padding:10px 0 10px ${first ? 0 : 12}px;border-top:1px solid ${C.line};text-align:${first ? "left" : "right"};font-size:${first ? 13 : 15}px;color:${first ? C.mute : C.ink};font-weight:${first ? 400 : 600}">${x}</td>`;
  const th = (t: string) => `<th style="text-align:right;font-size:11px;letter-spacing:0.08em;color:${C.mute};font-weight:600;padding:0 0 8px 12px">${t}</th>`;
  const table = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse"><tr><th style="padding:0 0 8px"></th>${th("BANGALORE")}${th("HYDERABAD")}</tr>${
    rows.map(([a, b, c]) => `<tr>${cell(a, true)}${cell(b)}${cell(c)}</tr>`).join("")
  }</table>${f ? "" : `<div style="font-size:12px;color:${C.mute};margin-top:8px">Hyderabad and Purchase/Move weren't computed by last night's Min/Max run.</div>`}`;

  // System (stacked, so a phone cannot crush it)
  const m = v.facts.dbMemory;
  const mp = m ? Math.round(m.swapUsedPct) : null;
  const mColor = mp === null ? C.grey : mp >= 90 ? C.red : mp >= 60 ? C.amber : C.green;
  const system = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${C.card};border-radius:10px"><tr><td style="padding:14px 16px"><div style="font-size:12px;color:${C.mute}">Database memory</div><div style="font-size:22px;font-weight:700;color:${mp !== null && mp >= 90 ? C.redDark : C.ink};margin:2px 0 8px">${mp === null ? "—" : `${mp}%`} <span style="font-size:13px;font-weight:400;color:${C.mute}">overflow used${m ? ` · ${fmt(Math.round(m.availableMb))} MB free` : ""}</span></div><div style="height:8px;border-radius:4px;background:${C.line}"><div style="height:8px;border-radius:4px;background:${mColor};width:${mp ?? 0}%"></div></div><div style="font-size:12px;color:${C.mute};margin-top:6px">${m ? "amber at 60% · red at 90%" : "unreadable this morning"}</div></td></tr></table>`;

  // Worth a look
  const items = worthALook(v, ctx);
  const attachments = items.map((i) => i.file).filter((x): x is Attachment => !!x);
  const worth = items.length
    ? label("Worth a look") + items.map((i) => `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:6px 0"><tr><td valign="top" style="padding:7px 10px 0 0"><div style="width:8px;height:8px;border-radius:4px;background:${i.dot}"></div></td><td style="font-size:14px;line-height:1.45;color:${C.ink}">${i.html}${i.file ? ` <span style="color:#1d4ed8;font-weight:600;white-space:nowrap">See ${esc(i.file.name)}</span>` : ""}</td></tr></table>`).join("")
    : "";

  const sec = (inner: string, pad = "0 24px 22px") => `<tr><td style="padding:${pad}">${inner}</td></tr>`;
  // ⚠ TWO COLUMNS THAT WRAP, NO MEDIA QUERY (2027-01-02, owner: use the width on web).
  // Two inline-blocks, each width:100% capped by max-width: side by side when the
  // reading pane is wide enough (~1200px), stacked on a phone in the same order as
  // before (table, then system + worth a look). font-size:0 on the parent removes the
  // gap inline-blocks leave between them. Clients that ignore max-width (desktop
  // Outlook) simply stack, which is the phone layout.
  const col = (inner: string, max: number) => `<div style="display:inline-block;vertical-align:top;width:100%;max-width:${max}px;font-size:14px;text-align:left"><div style="padding:0 12px 22px">${inner}</div></div>`;
  const right = label("System") + system + (worth ? `<div style="height:22px"></div>${worth}` : "");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#ffffff;font-family:Inter,Segoe UI,Helvetica,Arial,sans-serif;color:${C.ink}">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#ffffff"><tr><td align="center" style="padding:0">
<table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;max-width:1240px;background:#ffffff">
${banner}
${sec(label("The night") + `<div>${night}</div>`, "18px 24px 14px")}
${wid}
<tr><td style="padding:0 12px;font-size:0;text-align:left">${col(table, 680)}${col(right, 520)}</td></tr>
<tr><td style="border-top:1px solid ${C.line};padding:14px 24px;font-size:12px;color:${C.mute}">No email by 06:40 = the watchdog itself is down. Lists are attached as CSV.</td></tr>
</table></td></tr></table></body></html>`;
  return { html, attachments };
}

function istDate(ms: number) { return new Date(ms + IST).toISOString().slice(0, 10); }
