// sync-invoices — nightly invoice pull from Zoho Inventory.
//
// ⚠ TARGET IS THE LIVE ROW — Stage 5 went live 2026-08-03. `TARGET_ROW` below is
// `invoice_data`, which IMS reads on every page load to recompute Min/Max client-side,
// and which feeds Stock Health and (via params/toTargets) the TO tool. What this
// function writes IS the demand the business stocks to. The ALL-OR-NOTHING property
// below is what makes that safe: a failed night leaves the previous complete pull in
// place rather than a partial day.
//
// Cutover evidence (2026-08-03): the shadow row was reconciled against a manual Zoho
// export covering 07-27..08-02 — 8,028 of 8,028 sellable CSV rows present, 0 rows
// missing on all 7 dates, identical qty and SKU×DS aggregates on 6 of 7. The single
// difference (07-31, +2 rows) was one invoice voided after the pull: the documented
// ~0.9% over-count residual of the {void,draft} blocklist, self-corrected by the D-3
// re-fetch. Rollback is this constant back to "invoice_data_shadow" + redeploy, or
// `select cron.unschedule('invoices-sync-window');`.
//
// SCHEDULE — 19:05-22:25 UTC = 00:35-03:55 IST, TWELVE slots (`5,15,25 19-22 * * *`).
//   Widened 2026-08-04 from eight (`5,20 19-22`) by migration 20260804000002, which
//   used cron.alter_job so the POST command could not be disturbed. One firing = one
//   invocation = ONE chunk, so slots needed is ceil(N/250)+1 and eight capped N at
//   1,750 invoices/night = ~875 orders/day. Night 1 measured 1,169 invoices over two
//   NORMAL trading days using 6 of 8; at the ~1,000 orders/day this is heading for,
//   nine slots would be needed and the night would not finish.
//   ⚠ This did not change Zoho load — total calls are set by invoice count, not slot
//   count, and a slot with nothing to do returns `already_published` in ~0.7s with
//   zero Zoho calls. It makes the night FINISH EARLIER (~01:55 rather than ~02:50 at
//   today's volume), which also moves activity away from the ~02:00 IST window when
//   the DC team occasionally still raises TOs.
//
//   Moved 2026-07-29 from a single 21:30 IST run. Two reasons:
//
//   1. 21:30 IST was chosen on a false premise. The old note here said invoices are
//      "complete by ~20:30" — they are RAISED by then, but not settled. Measured
//      2026-07-29 at ~12:00 IST over 224 in-flight invoices: 50% paid,
//      38% partially_paid, 12% sent. Pulling mid-settlement is pulling a partial day.
//   2. TOs can be raised as late as ~02:00 IST on occasion. A partial invoice row
//      would have IMS recompute Min/Max from half a day (IMS runs the engine
//      client-side on every page load), so the write must be all-or-nothing.
//
//   The window is idle: trading ends 20:00 IST and ops POs start ~07:30 IST. Slots at
//   :05, :15 and :25 sit inside the free band :00-:34, clear of stock-sync-1..4
//   (:35-:44) and orders-sync-hourly (:50).
//
// PACING, NOT BACKOFF. The old design fetched a whole day in one invocation at
// CONCURRENCY 8 to beat the 150s wall clock, and paid for it: on 2026-07-28, 44 calls
// got 429 / 26 again / 15 exhausted and were dropped, and the ~960 worker-seconds of
// backoff sleeping pushed the run to 172s where the gateway killed it with a 504. The
// isolate kept running and still wrote, so the status row said ok:true over a day that
// was 27.7% short. With twelve slots and no deadline we go slow instead: up to 250
// invoices per invocation at CONCURRENCY 4 — ~18s at ~14 calls/sec, measured — with
// 10-40 minute gaps, so Zoho's per-minute budget (which resets every 60s) is fully
// clear between chunks and 429s stop being generated rather than retried. The knob
// that caused the cascade was CONCURRENCY, not the gap: 8 workers sustained ~28
// calls/sec. Do not raise it back.
//
// ALL-OR-NOTHING. Chunks accumulate in `team_data/invoice_sync_buffer` (small — only
// the 1-2 in-flight dates). The target row is written exactly ONCE, when every planned
// date is fully pulled and both guards pass. Any failure leaves the target untouched
// holding the previous complete pull. A date with outstanding fetch failures is never
// counted as complete.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { zohoFetchWithRetry } from "../_shared/zohoClient.ts";
import { mapInvoiceToRows, assessCoverage, type InvoiceRow } from "../_shared/invoiceMap.ts";
import { mergeInvoiceRows } from "../_shared/invoiceMerge.ts";
import { planNightDates, sliceToFetch, advance, pendingAction, slotsLeftAfter, pickCatchUpDate, isStaleCatchUp, type DateProgress } from "../_shared/invoiceCursor.ts";
import { writeTargetVerified } from "../_shared/invoicePublish.ts";
import { shouldRun } from "../_shared/syncCooldown.ts";

const BASE = "https://www.zohoapis.in/inventory/v1";
const ORG = () => Deno.env.get("ZOHO_ORG_ID")!;

const TARGET_ROW = "invoice_data";         // LIVE since Stage 5, 2026-08-03
const BUFFER_ROW = "invoice_sync_buffer";  // in-flight rows; not read by anything else

const VOID_RECHECK_DAYS_BACK = 3;  // re-fetch D-3 so a late void gets corrected
const CHUNK_INVOICES = 250;        // detail calls per invocation
const CONCURRENCY = 4;             // was 8 — see PACING above
const MAX_RETRY_ROUNDS = 3;        // bounded so a dead id can't eat all twelve slots
const MAX_LOST_PCT = 0.5;          // % of a date's invoices we tolerate losing
const RETENTION_DAYS = 90;
const UNKNOWN_SKU_LIMIT = 1;       // % — healthy runs measure 0.02-0.1%
const ORG_FIRST_DATE = "2026-07-01";
const COOLDOWN_MS = 15 * 60_000;
const REPUBLISH_GUARD_MS = 12 * 3600_000;
// Publish retry (2026-12-30) — see invoicePublish.ts.
const PENDING_MAX_AGE_MS = 20 * 3600_000; // a pull unpublished this long is discarded, not published
// Catch-up (2027-01-02) — see invoiceCursor.ts "Catch-up is a SEPARATE, second publish".
// Missing days are NOT part of the night's plan any more. After yesterday + D-3 have
// published, a spare slot starts ONE missing day as its own pull and publish, and only
// if the slots left can finish it.
const GAP_LOOKBACK_DAYS = 7;              // any of the last 7 days the stored row lacks
const SLOT_HOURS_UTC = [19, 20, 21, 22];  // ⚠ mirrors cron `5,15,25 19-22 * * *` —
const SLOT_MINUTES = [5, 15, 25];         //   change both together
const CATCHUP_MARGIN_SLOTS = 1;           // one spare slot for a retry round
const CATCHUP_DEFAULT_INVOICES = 1200;    // estimate when tonight's count is unknown
const CATCHUP_MAX_AGE_MS = 6 * 3600_000;  // the window is 3h20m; older = last night's

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Content-Type": "application/json",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b, null, 2), { status: s, headers: CORS });

type Cursor = {
  pending: string[];
  current: DateProgress | null;
  done: string[];
  plan: string[];
  degradedDates: string[];  // dates published with a tolerated (reported) row loss
  // Set when the pull finished but the publish write failed: the next slot only
  // retries the write (rows are still in the buffer). See pendingAction.
  publishPending?: boolean;
  pendingSince?: string | null;
  publishAttempts?: number;
  gapDates?: string[];      // the catch-up date(s) of a kind:"gap" pull, for the report
  basePlan?: string[];      // the night's yesterday + D-3 — what "already published" compares
  kind?: "base" | "gap";    // base = yesterday + D-3; gap = one catch-up day (separate publish)
  startedAt?: string | null;
  dateTotals?: Record<string, number>; // invoices listed per date — sizes the next catch-up
};

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const started = Date.now();
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let body: any = {};
  try { body = await req.json(); } catch { /* cron sends {} */ }
  const dryRun = !!body.dryRun;
  const retention = Number(body.retentionDays) || RETENTION_DAYS;

  const get = async (url: string) => {
    const res = await zohoFetchWithRetry(supabase, (t) =>
      fetch(url, { headers: { Authorization: `Zoho-oauthtoken ${t}` } }));
    if (!res.ok) throw new Error(`Zoho ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return await res.json();
  };

  const readRow = async (table: string, id: string) =>
    (await supabase.from(table).select("payload").eq("id", id).maybeSingle()).data?.payload ?? null;
  // ⚠ supabase-js does NOT throw on a failed write — it returns { error }. Until
  // 2026-12-30 this helper discarded it, so a cancelled publish was reported as
  // "PUBLISHED" (2026-12-27, 2026-12-29; Open Work #44). Every write now THROWS on
  // error, which lands in the outer catch (status ok:false) and leaves the cursor
  // where it was, so the next slot redoes the step. Buffer keys are idempotent, so a
  // redone chunk can never double-count.
  const writeRow = async (table: string, id: string, payload: unknown) => {
    if (dryRun) return;
    const { error } = await supabase.from(table).upsert({ id, payload });
    if (error) throw new Error(`write ${table}/${id} failed: ${error.message || JSON.stringify(error)}`);
  };
  // The status row is a report, not data: a failure to write it is logged, never
  // allowed to turn a good publish into an error (or mask the real error).
  //
  // ⚠ It CARRIES the last publish forward (2027-01-02). The row used to be replaced
  // wholesale on every slot, so a chunk status dropped `publishedAt`/`publishedPlan`
  // until the next publish. Harmless while nothing ran after a publish; with catch-up
  // chunks running AFTER tonight's publish it would have shown IMS and the digest a
  // healthy night as unpublished. The carried fields always describe what the stored
  // row really holds, because only a verified publish sets them.
  const CARRY = ["publishedAt", "publishedPlan", "publishedBasePlan", "storedDates", "dateTotals", "merge", "coverage"];
  const setStatus = async (extra: Record<string, unknown>) => {
    try {
      let carried: Record<string, unknown> = {};
      try {
        const prev = await readRow("params", "invoiceSyncStatus");
        for (const k of CARRY) if (prev?.[k] !== undefined) carried[k] = prev[k];
      } catch { carried = {}; }
      await writeRow("params", "invoiceSyncStatus", { ...carried, ...extra, at: new Date().toISOString(), dryRun });
    } catch (e) {
      console.error("sync-invoices: status write failed:", String(e));
    }
  };

  const expand = (from: string, to: string) => {
    const out: string[] = [];
    for (let d = new Date(from + "T00:00:00Z"); d <= new Date(to + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + 1)) {
      out.push(d.toISOString().slice(0, 10));
    }
    return out;
  };

  const EMPTY_CURSOR: Cursor = { pending: [], current: null, done: [], plan: [], degradedDates: [] };

  // Guard, then publish in ONE verified write. Shared by the slot that finishes the
  // pull and by a later slot retrying a failed publish (cursor.publishPending).
  // deno-lint-ignore no-explicit-any
  const publishPull = async (cursor: Cursor, buf: any) => {
    const rowsFor = (d: string): InvoiceRow[] =>
      Object.entries(buf?.chunks ?? {}).filter(([k]) => k.startsWith(`${d}|`)).flatMap(([, v]) => v as InvoiceRow[]);
    const allRows: InvoiceRow[] = cursor.done.flatMap(rowsFor);

    const global = await readRow("team_data", "global");
    const known = new Set(Object.keys(global?.skuMaster || {}));
    const coverage = assessCoverage(allRows, known, UNKNOWN_SKU_LIMIT);

    const target = await readRow("team_data", TARGET_ROW);
    const existing: InvoiceRow[] = target?.invoiceData || [];
    const { rows: merged, report } = mergeInvoiceRows(existing, allRows, cursor.done, retention);

    const pinPct = allRows.length ? Math.round(allRows.filter((r) => r.pin).length / allRows.length * 100) : 0;
    // Dates the stored row will hold after this publish (~90 strings). Recorded in the
    // status row so the catch-up check never has to re-read the ~18 MB row (#52).
    const storedDates = [...new Set(merged.map((r) => r.date))].sort();
    const stats = {
      kind: cursor.kind ?? "base", dateTotals: cursor.dateTotals ?? {},
      plan: cursor.plan, dates: cursor.done, degradedDates: cursor.degradedDates, gapDates: cursor.gapDates ?? [],
      rowsFetched: allRows.length,
      pinPct, coverage, merge: report, statusSeen: buf?.statusSeen ?? {},
      elapsedSec: Math.round((Date.now() - started) / 1000),
    };

    if (!coverage.ok || !report.safe) {
      const reason = !coverage.ok ? "coverage_check_failed" : "merge_unsafe";
      await writeRow("params", "invoiceSyncCursor", EMPTY_CURSOR);
      await setStatus({ ok: false, reason, ...stats });
      console.error(`sync-invoices: ${reason} — target untouched`, JSON.stringify({ coverage, report }));
      return json({ ok: false, reason, ...stats }, 500);
    }

    // The single, atomic publish. Before it the target holds the previous complete
    // pull; after it, the new one — no in-between state for a reader. It counts ONLY
    // if the write returns no error AND a read-back returns this exact syncedAt.
    const syncedAt = new Date().toISOString();
    const payload = { invoiceData: merged, syncedAt, dates: cursor.done };
    const pub = dryRun ? { ok: true, attempts: 0, errors: [] as string[] } : await writeTargetVerified(syncedAt, started, {
      writeTarget: async () => {
        const { error } = await supabase.from("team_data").upsert({ id: TARGET_ROW, payload });
        return { error: error ? (error.message || JSON.stringify(error)) : null };
      },
      readBackSyncedAt: async () => {
        const { data, error } = await supabase.from("team_data")
          .select("syncedAt:payload->>syncedAt").eq("id", TARGET_ROW).maybeSingle();
        return { value: (data as { syncedAt?: string } | null)?.syncedAt ?? null, error: error ? (error.message || JSON.stringify(error)) : null };
      },
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: () => Date.now(),
    });
    const publishAttempts = (cursor.publishAttempts ?? 0) + pub.attempts;

    if (!pub.ok) {
      // Keep the pull: the next slot retries just the write. If even this cursor write
      // fails, the stored cursor still points at the last chunk, so the next slot
      // refetches that one chunk (idempotent) and publishes — self-healing either way.
      try {
        await writeRow("params", "invoiceSyncCursor", {
          ...cursor, pending: [], current: null, publishPending: true,
          pendingSince: cursor.pendingSince ?? new Date().toISOString(), publishAttempts,
        });
      } catch (e) { console.error("sync-invoices: could not mark publish pending:", String(e)); }
      await setStatus({ ok: false, reason: "publish_failed", publishPending: true, publishAttempts, publishErrors: pub.errors.slice(-3), ...stats });
      console.error(`sync-invoices: PUBLISH FAILED for ${cursor.done.join(", ")} after ${pub.attempts} attempt(s) — target untouched, next slot retries: ${pub.errors.join(" | ")}`);
      return json({ ok: false, reason: "publish_failed", publishAttempts, errors: pub.errors, ...stats }, 500);
    }

    // Landed and verified. Clear the CURSOR FIRST, and the buffer ONLY if that worked.
    // If the cursor clear fails, the next slot resumes from the stale cursor; with the
    // buffer intact it rebuilds the identical pull and republishes it (harmless). With
    // the buffer cleared it would publish a partial last date — the 2026-11-08 shape
    // (Open Work #44). Neither failure may turn a verified publish into an error.
    let cursorCleared = false;
    try { await writeRow("params", "invoiceSyncCursor", EMPTY_CURSOR); cursorCleared = true; }
    catch (e) { console.error("sync-invoices: post-publish cursor clear failed — buffer kept; next slot republishes the same pull:", String(e)); }
    if (cursorCleared) {
      try { await writeRow("team_data", BUFFER_ROW, { chunks: {}, statusSeen: {} }); }
      catch (e) { console.error("sync-invoices: post-publish buffer clear failed (harmless; next night resets it):", String(e)); }
    }
    await setStatus({
      ok: true, phase: "published", ...stats, publishAttempts, storedDates,
      // ⚠ A catch-up publishes ONE older day, but `publishedPlan` must still name
      // tonight's dates: the digest reads "published through" as its LATEST date, so
      // [catch-up day] alone would make a healthy night look two days late. Same value
      // the old combined publish recorded ([yesterday, D-3, gap]).
      publishedPlan: cursor.kind === "gap" ? [...(cursor.basePlan ?? []), ...cursor.plan] : cursor.plan,
      publishedBasePlan: cursor.basePlan ?? cursor.plan,
      publishedAt: new Date().toISOString(),
    });

    console.log(`sync-invoices: PUBLISHED ${cursor.done.join(", ")} to ${TARGET_ROW} — ${merged.length} rows, ${coverage.unknownPct}% unknown, verified after ${pub.attempts} attempt(s), ${stats.elapsedSec}s`);
    return json({ ok: true, done: true, published: true, target: TARGET_ROW, publishAttempts, ...stats });
  };

  try {
    const raw = await readRow("params", "invoiceSyncCursor");
    // Tolerate the pre-2026-07-29 cursor shape, which was just { pending: [...] }.
    let cursor: Cursor = {
      pending: raw?.pending ?? [],
      current: raw?.current ?? null,
      done: raw?.done ?? [],
      plan: raw?.plan ?? [],
      degradedDates: raw?.degradedDates ?? [],
      publishPending: !!raw?.publishPending,
      pendingSince: raw?.pendingSince ?? null,
      publishAttempts: raw?.publishAttempts ?? 0,
      gapDates: raw?.gapDates ?? [],
      basePlan: raw?.basePlan ?? raw?.plan ?? [],
      kind: raw?.kind === "gap" ? "gap" : "base",
      startedAt: raw?.startedAt ?? null,
      dateTotals: raw?.dateTotals ?? {},
    };

    // ── A catch-up left over from a previous night never runs ahead of tonight's
    //    yesterday: drop it (its day is simply tried again once tonight has published).
    if (isStaleCatchUp(cursor, Date.now(), CATCHUP_MAX_AGE_MS)) {
      console.log(`sync-invoices: dropping unfinished catch-up of ${cursor.plan.join(", ")} (started ${cursor.startedAt}) — tonight's plan goes first`);
      await writeRow("team_data", BUFFER_ROW, { chunks: {}, statusSeen: {} });
      cursor = { pending: [], current: null, done: [], plan: [], degradedDates: [] };
      await writeRow("params", "invoiceSyncCursor", cursor);
    }

    // ── A finished pull whose publish failed: retry ONLY the write (no Zoho, no
    //    cooldown). Too old → discard; the catch-up refetches its dates.
    const pa = pendingAction(cursor, Date.now(), PENDING_MAX_AGE_MS);
    if (pa === "publish") {
      const buf = (await readRow("team_data", BUFFER_ROW)) ?? { chunks: {}, statusSeen: {} };
      console.log(`sync-invoices: retrying pending publish of ${cursor.done.join(", ")} (${cursor.publishAttempts} attempt(s) so far)`);
      return await publishPull(cursor, buf);
    }
    if (pa === "discard") {
      console.error(`sync-invoices: discarding unpublished pull of ${cursor.done.join(", ")} (pending since ${cursor.pendingSince}) — the catch-up refetches it`);
      await writeRow("team_data", BUFFER_ROW, { chunks: {}, statusSeen: {} });
      cursor = { pending: [], current: null, done: [], plan: [], degradedDates: [] };
      await writeRow("params", "invoiceSyncCursor", cursor);
    }

    const draining = !!cursor.current || cursor.pending.length > 0;

    // ── Fresh night: decide the plan.
    if (!draining) {
      let plan: string[] = body.from && body.to
        ? expand(body.from, body.to)
        : planNightDates(Date.now(), VOID_RECHECK_DAYS_BACK);

      // Nothing before the org migration exists in this Zoho; asking yields an empty
      // pull, which assessCoverage correctly calls a failure.
      const skipped = plan.filter((d) => d < ORG_FIRST_DATE);
      plan = plan.filter((d) => d >= ORG_FIRST_DATE);
      if (skipped.length) console.log(`sync-invoices: skipping ${skipped.length} pre-migration date(s)`);
      if (!plan.length) return json({ ok: true, done: true, note: "nothing to do", skipped });

      const status = await readRow("params", "invoiceSyncStatus");

      // Twelve slots fire per night; without this the ones after a successful publish
      // would re-pull the same dates from scratch. Compared on the BASE plan, which a
      // catch-up publish also records, so a night that published yesterday + D-3 and
      // then a catch-up day still reads as done.
      const publishedBase: string[] | undefined = status?.publishedBasePlan ?? status?.publishedPlan;
      const sameAsPublished = publishedBase?.length === plan.length &&
        publishedBase.every((d: string, i: number) => d === plan[i]);
      const publishedRecently = status?.publishedAt &&
        Date.now() - Date.parse(status.publishedAt) < REPUBLISH_GUARD_MS;
      if (sameAsPublished && publishedRecently && !body.force && !body.from) {
        // Tonight's yesterday + D-3 are in. Use a spare slot for ONE missing day — as its
        // own pull and publish — only if the slots left can finish it.
        const totals = Object.values((status?.dateTotals ?? {}) as Record<string, number>).filter((n) => Number.isFinite(n));
        const pick = pickCatchUpDate({
          storedDates: Array.isArray(status?.storedDates) ? status.storedDates : null,
          yesterday: plan[0],
          exclude: plan,
          lookbackDays: GAP_LOOKBACK_DAYS,
          notBefore: ORG_FIRST_DATE,
          slotsLeft: slotsLeftAfter(Date.now(), SLOT_HOURS_UTC, SLOT_MINUTES),
          estInvoices: totals.length ? Math.max(...totals) : CATCHUP_DEFAULT_INVOICES,
          chunkSize: CHUNK_INVOICES,
          marginSlots: CATCHUP_MARGIN_SLOTS,
        });
        if (!pick.date) {
          console.log(`sync-invoices: plan already published tonight, nothing to do (catch-up: ${pick.reason})`);
          return json({ ok: true, skipped: true, reason: "already_published", plan, catchUp: pick });
        }
        cursor = {
          pending: [pick.date], current: null, done: [], plan: [pick.date], basePlan: plan,
          gapDates: [pick.date], degradedDates: [], kind: "gap", startedAt: new Date().toISOString(), dateTotals: {},
        };
        await writeRow("team_data", BUFFER_ROW, { chunks: {}, statusSeen: {}, startedAt: cursor.startedAt });
        console.log(`sync-invoices: tonight's plan is published — catching up missing ${pick.date} (${pick.slotsNeeded} slot(s) needed)`);
      } else {
        // Guards the org against repeated manual invocations, never against a drain.
        // 2026-07-27: hand-testing pushed ~1,900 calls in 15 min and starved a stock cron.
        const gate = shouldRun({
          lastRunAt: status?.at ?? null,
          now: Date.now(),
          cooldownMs: COOLDOWN_MS,
          hasPending: false,
          force: !!body.force,
        });
        if (!gate.run) {
          console.log(`sync-invoices: skipped (${gate.reason}), ${gate.waitSec}s left`);
          return json({ ok: true, skipped: true, reason: gate.reason, waitSec: gate.waitSec });
        }

        // ⚠ The plan is yesterday + D-3 ONLY. Missing days used to be folded in here and
        // on 2026-12-31 that made the plan too big to finish, so nothing published. They
        // are now caught up afterwards, above, as a separate publish.
        const startedAt = new Date().toISOString();
        cursor = { pending: plan, current: null, done: [], plan, basePlan: plan, gapDates: [], degradedDates: [], kind: "base", startedAt, dateTotals: {} };
        await writeRow("team_data", BUFFER_ROW, { chunks: {}, statusSeen: {}, startedAt });
        console.log(`sync-invoices: starting night, plan ${plan.join(", ")}`);
      }
    }

    // ── Pick up (or begin) a date.
    if (!cursor.current) {
      const date = cursor.pending[0];
      cursor.pending = cursor.pending.slice(1);
      const ids: string[] = [];
      for (let page = 1; page <= 25; page++) {
        const d = await get(`${BASE}/invoices?organization_id=${ORG()}&date_start=${date}&date_end=${date}&per_page=200&page=${page}`);
        for (const inv of d.invoices || []) ids.push(inv.invoice_id);
        if (!d.page_context?.has_more_page) break;
      }
      cursor.current = { date, ids, total: ids.length, offset: 0, retryIds: [], round: 0 };
      cursor.dateTotals = { ...(cursor.dateTotals ?? {}), [date]: ids.length };
      // Persist before fetching so a crash doesn't re-list the whole day.
      await writeRow("params", "invoiceSyncCursor", cursor);
      console.log(`sync-invoices: ${date} listed ${ids.length} invoices`);
    }

    const cur = cursor.current;
    const chunkSize = Number(body.chunkSize) || CHUNK_INVOICES;
    const slice = sliceToFetch(cur, chunkSize);

    // ── Detail-fetch this chunk. Line items exist nowhere else.
    const results = await pool(slice, CONCURRENCY, async (id) => {
      try { return { id, inv: (await get(`${BASE}/invoices/${id}?organization_id=${ORG()}`)).invoice }; }
      catch (e) { console.error(`detail ${id}:`, e); return { id, inv: null }; }
    });
    const failedIds = results.filter((r) => !r.inv).map((r) => r.id);

    let rows: InvoiceRow[] = [];
    const statusSeen: Record<string, number> = {};
    for (const { inv } of results) {
      if (!inv) continue;
      // Diagnostic only. Recorded because the whole 2026-07-28 defect was an
      // unobserved status: partially_paid and sent were being discarded silently.
      const s = String(inv.status ?? "(none)");
      statusSeen[s] = (statusSeen[s] || 0) + 1;
      rows = rows.concat(mapInvoiceToRows(inv));
    }

    // ── Accumulate into the buffer. Never the target row.
    //
    // Keyed by date|round|offset rather than appended, so re-running the same chunk is
    // idempotent. That matters because the buffer is written before the cursor: if the
    // cursor write failed, the next slot would refetch this slice, and an append would
    // silently double-count those rows.
    const buf = (await readRow("team_data", BUFFER_ROW)) ?? { chunks: {}, statusSeen: {} };
    buf.chunks ??= {};
    buf.statusSeen ??= {};
    buf.chunks[`${cur.date}|${cur.round}|${cur.offset}`] = rows;
    for (const [s, n] of Object.entries(statusSeen)) {
      buf.statusSeen[s] = (buf.statusSeen[s] || 0) + (n as number);
    }
    const rowsForDate = (d: string) =>
      Object.entries(buf.chunks).filter(([k]) => k.startsWith(`${d}|`)).flatMap(([, v]) => v as InvoiceRow[]);
    await writeRow("team_data", BUFFER_ROW, buf);

    const step = advance(cur, slice.length, failedIds, MAX_RETRY_ROUNDS);
    const chunkStats = {
      date: cur.date, round: cur.round, offset: cur.offset,
      invoicesForDate: cur.total, fetched: slice.length, failed: failedIds.length,
      rowsThisChunk: rows.length, rowsForDate: rowsForDate(cur.date).length,
      statusSeen, elapsedSec: Math.round((Date.now() - started) / 1000),
    };

    // ── Date still in progress.
    if (step.status === "more") {
      cursor.current = step.progress;
      await writeRow("params", "invoiceSyncCursor", cursor);
      await setStatus({ ok: true, phase: "chunk", ...chunkStats, pending: cursor.pending, done: cursor.done });
      console.log(`sync-invoices: ${cur.date} chunk done — ${chunkStats.rowsForDate} rows so far, ${step.progress.retryIds.length} to retry`);
      return json({ ok: true, done: false, ...chunkStats });
    }

    // ── Retries exhausted. Tolerate a tiny loss, refuse a real one — but never
    //    silently, which is what the old code did.
    // Measured against the DAY's invoice count, never `cur.ids.length` — in a retry
    // round `ids` holds only the failures, so that would read 1-of-3 as 33% lost when
    // it is really 1 of 564 (0.18%) and abandon a good night.
    const lostPct = cur.total ? (step.progress.retryIds.length / cur.total) * 100 : 0;
    if (step.status === "exhausted" && lostPct > MAX_LOST_PCT) {
      await writeRow("params", "invoiceSyncCursor", { pending: [], current: null, done: [], plan: [], degradedDates: [] });
      await setStatus({
        ok: false, reason: "fetch_failures_exceeded", ...chunkStats,
        lostInvoices: step.progress.retryIds.length, lostPct: +lostPct.toFixed(2),
      });
      console.error(`sync-invoices: ${cur.date} lost ${step.progress.retryIds.length} invoices (${lostPct.toFixed(2)}%) — abandoning, target untouched`);
      return json({ ok: false, reason: "fetch_failures_exceeded", lostPct: +lostPct.toFixed(2), ...chunkStats }, 500);
    }

    const degraded = step.status === "exhausted";
    cursor.done = [...cursor.done, cur.date];
    if (degraded) cursor.degradedDates = [...cursor.degradedDates, cur.date];
    cursor.current = null;

    // ── More dates to go.
    if (cursor.pending.length) {
      await writeRow("params", "invoiceSyncCursor", cursor);
      await setStatus({ ok: true, phase: "date_complete", degraded, ...chunkStats, pending: cursor.pending, done: cursor.done });
      console.log(`sync-invoices: ${cur.date} complete${degraded ? " (degraded)" : ""} — ${cursor.pending.length} date(s) left`);
      return json({ ok: true, done: false, dateComplete: cur.date, degraded, ...chunkStats });
    }

    // ── Every planned date is pulled: guard, then publish in ONE verified write.
    return await publishPull(cursor, buf);
  } catch (e) {
    console.error("sync-invoices failed:", e);
    // Best-effort: if Supabase itself is the thing that broke, this write fails too,
    // and throwing here would replace the real error with a useless one.
    try { await setStatus({ ok: false, reason: "exception", error: String(e) }); } catch { /* noop */ }
    return json({ ok: false, error: String(e), elapsedSec: Math.round((Date.now() - started) / 1000) }, 500);
  }
});
