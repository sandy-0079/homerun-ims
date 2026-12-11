# Settings guard + nightly snapshot restore — design (Open Work #47)

Date: 2026-12-10 · Status: draft for build · Owner decisions marked **(owner)**; builder's calls marked **(call)**.

## Why

On 2026-12-09 at 20:43 IST a teammate's tab, whose `params/global` read had failed with no localStorage
fallback, held `DEFAULT_PARAMS`. Apply wrote them over prod: all 11 `categoryStrategies` wiped,
`overallPeriod` 45→90, `newDSFloorTopN` 250→150, `newDSList` reset. Network Max fell ₹1.38Cr (−11.6%) and
the TO tool served those targets for 14 minutes. `params/paramsBackup` was overwritten by the same click.
Recovery depended on a stale localStorage copy in another browser. Full account: `docs/OPEN-WORK.md` #47.

Two things are wanted **(owner)**:
1. **Close the gap structurally**: no browser can write prod state it never managed to read, on any path,
   including ones added later.
2. **One-click restore, from IMS, by the admin, within minutes**, to the state of a **scheduled nightly
   run**. The usual case is "something went wrong mid-day; put it back to this morning".

**The overriding constraint (owner): nothing in prod may break.** No deploy without the owner's explicit
consent, stage by stage.

## Goals
- G1. A failed read of a row makes every browser write of that row impossible until reload, with a visible
  reason. Covers all current write sites and any future one by default.
- G2. A settings row that is structurally impossible for Bangalore (empty `categoryStrategies`) can never
  be published: refused in the browser, in the nightly run, and by the database itself.
- G3. Every nightly run saves a snapshot of **exactly** what it computed from and what it published.
  14 kept.
- G4. Admin restores everything to a chosen snapshot in one confirmed action, after a preview. Min/Max
  (the TO tool's `params/toTargets`) is republished as part of the same action.

## Non-goals
- Hyderabad (`hydGlobal`, `hyd_inputs`, …). It already has `hydReadFailed`; leave it alone.
- Per-part restore (owner chose all-or-nothing, option A).
- Restore points at arbitrary moments (before each Apply or upload). Owner chose nightly-only.
- Stock, PO and TO data (`stockData*`, `poData`, `toData`, caches). The hourly syncs regenerate them.
- Pushing PO targets to the checkout API on restore (#46). Restore republishes `toTargets` only.
- Retries for a slow `team_data/global` write (#43 items 1–2). This design closes #43 item 3 only.
- Replacing Supabase's own daily database backup. That remains the last resort.

## Anti-goals (would count as failure even if it "works")
- Any change that can stop or delay the nightly chain publishing `toTargets` (05:45/06:15) or the 06:30 digest.
  **The snapshot is a passenger: its failure must never fail the run.**
- A guard that blocks a correct write: e.g. refusing an upload because some *unrelated* row failed to load.
  Guards are per row.
- Snapshots writable or readable with the public anon key (it ships in the browser bundle).
- Restore leaving prod half-restored without saying exactly which steps did and did not apply.
- Changing the frozen PO CSV contract, `toTargets` shape, or anything the TO tool reads.

## Constraints (from the codebase)
- **No staging.** `npm run dev` reads and writes prod. Local verification uses `VITE_READ_ONLY=1`, which
  blocks writes in `saveToSupabase`.
- **Disk IO budget.** Large blobs must not go into table rows (`team_data/global` is already 8.7 MB and
  write-contended, see #43). Snapshots go to **Supabase Storage**.
- **Deploy windows.** Never deploy during the TO runs (~14:30, ~20:30 IST) or the nightly chain
  (21:55–06:30 IST). Daytime between 10:00 and 14:00, or 16:00–20:00, is safe.
- **Two-writer keys.** `skuMaster`/`priceData` (sync-catalogue), `newSKUQty` (sync-sku-floors), and
  `team_data/global` stock keys (sync-stock, sync-orders). A restore of `team_data/global` must replace only
  input keys from a fresh read, never the stock keys. Root `CLAUDE.md`, `saveTeamData` section.
- `api/run-engine.js` has `maxDuration: 60` (`vercel.json`) and today takes ~15 s.
- The nightly holds only the anon key today (`SUPABASE_ANON_KEY`). There is no service-role key in Vercel.

## Approaches considered
**Closing the gap**
- 1a. A guard at each of the 8 Bangalore write sites, copying `hydReadFailed`. Familiar, but it covers only
  known sites, and the next editor starts unguarded.
- **1b (picked).** One rule inside the save function (a "read receipt": the browser may write a row only if
  its read of that row succeeded), plus a shared settings validator used in three places, plus a database
  trigger as the last line. Removes the class of bug; the layers behind it hold even if one is bypassed.

**Backups**
- 2a. Database history tables via triggers. Can't be bypassed, but invoices alone add 16 MB/day of table
  writes, which is the Disk IO problem.
- **2b (picked).** Compressed snapshot files in a private Storage bucket, written by the nightly run.
  Restore runs server-side.

**Restore points**: every write vs nightly-only. **Nightly-only (owner)**. A nightly snapshot is internally
consistent (all syncs run before the engine), invoices only change overnight so nothing is lost restoring
the latest, and the browser gets no backup code. Trade-off accepted: restore discards every change since
the snapshot, deliberate ones included; the preview says so.

## Design

### Part 1 — the guard (browser)

**1.1 Read receipts (`src/supabase.js`).**
- Add `loadRow(table, id) → { ok: boolean, payload: any|null }`. `ok:false` only on a Supabase error;
  a row that does not exist is `ok:true, payload:null` (a confirmed absence is a successful read).
- `loadFromSupabase` keeps its signature (returns `payload` or `null`) for compatibility, implemented on
  top of `loadRow`, and both record the outcome per `table/id` in a module-level map.
- `saveToSupabase(table, id, …)` **refuses** (returns `false`, writes nothing) when that row's last recorded
  read failed **or the row was never read in this session**, except rows in an explicit
  `WRITE_ONLY_ROWS` allowlist: **`params/toTargets`** (derived output) and **`params/paramsBackup`**
  (derived copy). There are **10 Bangalore call sites** (`networkConfigs`, `plywoodNetworkConfig`,
  `overrides/global`, `invoice_data`, `team_data/global`, `uploadProvenance`, `params/global`,
  `paramsBackup`, `pincodeMap`, `toTargets`); the 8 not allowlisted all read their row first (verified by
  the builder check 2026-12-10). A future site that does not read first gets a read added, never an
  allowlist entry.
- **Hyderabad rows are out of scope for receipts** (`params/hydGlobal`, `params/hydPlywoodNetworkConfig`,
  `params/hydNetworkConfigs`, `team_data/hyd_inputs`). `hydStore.js` reads them through its own
  `loadHydRow` (no receipt is recorded) but writes through `saveToSupabase`, so an unscoped rule would
  refuse **every** Hyderabad save on deploy. They go in a `RECEIPT_EXEMPT_ROWS` list with a comment
  pointing at `hydReadFailed`, which already guards them. **Test: every Hyderabad save still succeeds.**
- `loadPayloadKey` (partial read, e.g. `payload->refreshedAt`) does **not** count as reading the row.
- On refusal, dispatch a `ims-write-refused` window event `{table, id}`, the same pattern as
  `ims-readonly-write`. App shows a red banner: *"<row> could not be loaded, so saving it is blocked.
  Reload the page."*
- `READ_ONLY` short-circuit stays first and unchanged.

**1.2 Fresh-read-then-write must check the read.** `saveTeamData` does
`(await loadFromSupabase("team_data","global")) ?? {}`. On a failed read that writes a row holding only
the uploaded key, wiping stock, `skuMaster` and everything else. Change it to `loadRow`; on `!ok`, abort
the whole save and alert. **This requires reordering:** today `invoice_data` is written *before* the fresh
read of `global`; the fresh read must move first, so a failed read aborts before anything is written. Same for the `uploadProvenance` read-merge. **Every read-merge-write in the browser follows this
rule**; the builder greps for `?? {}` after a load and lists each case.

**1.3 The guard lives inside `applyAndRun`, not on buttons.** There are **three** Bangalore Apply entry
points: Logic Tweaker, Upload Data, and the tab-switch modal's `▶ Apply & Continue` (App.jsx ~2574), which
calls `applyAndRun` directly. So:
- `applyAndRun` refuses up front, writing nothing, unless every engine input read succeeded this session:
  `params/global`, `team_data/global`, `team_data/invoice_data`, `overrides/global`, `pincodeMap`,
  `networkConfigs`, `plywoodNetworkConfig`, `plywoodNetworkV2Config`. A localStorage fallback (params
  ~1680, invoices/skuMaster ~1860) may populate screens for viewing but can never be applied or turned
  into a `toTargets`.
- If the `params/global` write returns false, `applyAndRun` **stops**: no `paramsBackup`, no `pincodeMap`,
  no engine run, no `toTargets`. Today it carries on and publishes targets regardless.
- The buttons are also disabled for UX (`applyDisabled` on `LogicTweakerTab`; same condition on Upload
  Data's button), with the tooltip *"Settings could not be loaded — reload before applying"*. These are
  cosmetic; the guard inside `applyAndRun` is the real one.

**1.4 Settings validator (`src/paramsSanity.js`, shared).** `checkBangaloreParams(p) → { ok, problems[] }`.
At minimum: `categoryStrategies` is a non-empty object; `overallPeriod` is a positive number; `newDSList`
and `openingDSList` are arrays (read `openingDSList` with `??`, never `||`: `[]` is valid);
every value in `categoryStrategies` is a known strategy id. **(call)** Keep it to structural impossibilities.
It must never encode current *preferences* (e.g. "period must be 45"), or a deliberate change gets refused.
Called from:
- `applyAndRun`: refuse with an alert listing the problems; nothing written.
- `api/run-engine.js`: refuse to run, `reason:"params_invalid"`, leave yesterday's `toTargets` in place,
  write `engineRunStatus` with the problems so the digest goes red. This mirrors the existing
  `assessTargetsChange` refusal.
- The restore endpoint: refuse to restore a snapshot whose params fail it.

**1.5 Database trigger (last line).** Migration: `BEFORE INSERT OR UPDATE ON params` raising an exception
when `NEW.id = 'global'` and `payload->'categoryStrategies'` is null or `'{}'::jsonb`. Writer-agnostic:
catches the browser, the nightly, scripts and hand-written PATCHes. Only `params/global`; Hyderabad uses
`hydGlobal` and is untouched.

**1.6 Max-drop tripwire, alert only at first (call).** The nightly compares its `invValue.max` with the
previous snapshot's and records `{prevMax, max, dropPct}` in `engineRunStatus`. The digest shows it and
turns amber at a drop ≥ 8%. **It does not refuse**: there is no history to calibrate a refusal threshold
(only the latest `engineRunStatus` survives), and a wrong refusal blocks a morning's POs. Revisit after 14
snapshots exist; the snapshots themselves are that history. G2 does not rely on it; 1.3–1.5 cover last
night's failure on their own.

**1.7 Stale-tab protection for settings rows (needed for restore to stick).** A receipt proves a read
succeeded, not that it is still current. After a restore, every tab opened before it holds the bad state
with valid receipts, and one Apply re-clobbers prod. So, for the **`params` and `overrides` rows** the
browser writes (`global`, `pincodeMap`, `networkConfigs`, `plywoodNetworkConfig`, `overrides/global`):
- the read records the row's `updated_at`;
- the write is **conditional**: update only where `updated_at` still equals what this tab read
  (insert only if the row was confirmed absent). Zero rows affected → refuse, banner *"Settings were changed
  elsewhere since you loaded this page — reload before saving"*;
- a successful write records the new `updated_at`, so the same tab can save twice.
- **Not** applied to `team_data/global`: the stock syncs update it ~5×/hour, so a conditional write would
  refuse almost every upload. It keeps fresh-read-merge (1.2).
- Restore writes every settings row, so its new `updated_at` makes every older tab's Apply refuse. That
  is the mechanism that makes G4 hold. It also partly closes the Apply half of #22.

### Part 2 — nightly snapshot (server)

- **Writer:** `api/run-engine.js`, **live mode only**, **after** the `toTargets` write succeeded. Wrapped in
  try/catch; outcome recorded as `engineRunStatus.snapshot = {ok, path, bytes, ms, error}`.
  **Never throws out of the run.**
- **Contents**: exactly what the engine ran on, as loaded:
  `params/global` (raw stored payload, not merged over defaults), `plywoodNetworkConfig`,
  `plywoodNetworkV2Config`, `pincodeMap`, `networkConfigs`, `overrides/global`;
  from `team_data/global` only `skuMaster`, `priceData`, `minReqQty`, `newSKUQty`, `deadStock`,
  `skuCeiling`; `team_data/invoice_data` whole; and what was published: the full `toTargets` payload,
  `invValue`, `engineCommit`, `takenAt`, and the `inputs` fingerprint. Format: one JSON document, gzip
  (Node `zlib`). Expected ~19 MB raw, ~3 MB compressed. **The builder measures both.**
- **Where:** private Storage bucket `ims-snapshots`, path `nightly/<IST date>.json.gz`. Both nightly
  firings (05:45, 06:15) write the same day's path; last write wins, which is the one ops saw. **(call)**
- **Auth:** new server-only Vercel env var `SUPABASE_SERVICE_ROLE_KEY` (never `VITE_`-prefixed, so it can
  never reach the browser bundle). Bucket private, no anon policies. **Owner action** to add the env var.
- **Retention:** after a successful write, delete `nightly/*` beyond the newest 14. Non-fatal.
- **Duration:** measure the added time. If the run would exceed ~45 s of its 60 s, raise `maxDuration`
  rather than skip the snapshot.

### Part 3 — restore (server endpoint + IMS screen)

**Endpoint `api/restore-snapshot.js`** (POST, `maxDuration` 120), three actions:
- `list` → snapshots newest first: date, `takenAt`, Max/Min, `engineCommit`, size.
- `preview {date}` → without writing: params keys that would change; per input, row count now vs in the
  snapshot; Max/Min now (latest `engineRunStatus`) vs the snapshot's; hours since the snapshot;
  `engineCommit` now vs then; and `problems` from `checkBangaloreParams`. **Red warning** when the snapshot is
  not today's: invoices for later days will be removed and the nightly sync only re-fetches ~3 days back.
- `restore {date, password}` → see below.

**Auth (call):** the admin types a password in the confirm dialog; the endpoint compares it with a new
server-only env var `IMS_RESTORE_PASSWORD` (**owner sets its value**). The client-side admin password in
`App.jsx` is not a secret (it ships in the bundle) and must not authorise a server-side prod write.
List and preview need the same password. Snapshots contain the full sales history, so no listing
without it.

**When restore may run (call):**
- **Refused between 21:55 and 06:30 IST.** The nightly chain rewrites these same inputs then
  (`sync-catalogue`, `sync-sku-floors`, `sync-invoices` mid-pull), so a restore would be overwritten or
  would merge into a half-finished night. The use case is mid-day anyway.
- **Claims the existing `params/syncLock` session lease** (`{sessionStart, source:"restore"}`, released in
  `finally`; the 12-minute self-expiry covers a crash). Crons and Sync Now get `busy` meanwhile. If the
  lease is held by someone else, refuse with *"A stock sync is running — try again in a minute"*.
  ⚠ The builder must check whether `sync-orders` honours the lease. If it doesn't, the step-4 read-back
  check is what protects against it; keep that either way.
- Restoring an **older** snapshot keeps the red invoice warning and does **not** trigger a
  `sync-invoices` backfill (owner accepted the trade-off with option A; a backfill is a separate decision).

**Restore order** (each step recorded; stop at the first failure and report what did and did not apply;
re-running the same restore is safe because every step is an idempotent full write):
1. Validate the snapshot (parse, `checkBangaloreParams`, fingerprint counts match its contents).
2. Write the own-row configs, `overrides/global`, then `params/global`.
3. Write `team_data/invoice_data`.
4. `team_data/global`: **fresh read → replace only the six input keys → write**. Abort if the read fails.
   Then **read back after ~5 s and verify the six keys**. A stock sync whose read landed before our write
   will write stale input keys after it. On mismatch re-apply, up to 3 times, and report if it still
   loses.
5. Write `params/toTargets` = the snapshot's published payload **verbatim**, plus
   `restoredAt`/`restoredFrom`. Verbatim (not recomputed) because it is exactly what ops saw that morning
   and does not depend on engine code deployed since. Keep the original `refreshedAt` so the TO tool's
   freshness display tells the truth about the demand basis. **Last**, so a mid-restore failure never
   publishes targets that disagree with stored inputs.
6. Append `{at, date, steps, by:"admin"}` to `params/restoreLog` (keep 50).

**IMS screen (call):** an admin-only card at the bottom of the Upload Data tab, *"Restore to a nightly
snapshot"*: list → select → preview modal (the preview above, with the red warning when applicable) →
password → **Restore**. On success the page reloads, so the tab recomputes from restored inputs. On failure
the per-step report is shown verbatim.

**Not in restore:** PO push (#46), Hyderabad, stock/PO/TO keys, `uploadProvenance` (it is provenance,
not state; leave it to tell the truth about uploads).

## Rollout: how "nothing in prod breaks" is enforced

Built on a branch. **No deploy, migration, bucket or env change without the owner's explicit yes per
stage.** Each stage ships alone, in a safe window, with a rollback.

| stage | what | proof before asking | rollback |
|---|---|---|---|
| S1 | Part 1.1–1.4 + 1.7 browser guard + validator in `applyAndRun` | vitest (new tests: failed read blocks write; never-read blocks write; allowlist; **every Hyderabad save still succeeds**; `saveTeamData` aborts before any write on failed read; all three Apply paths refuse on a failed input read; a stale `updated_at` refuses a settings write; validator), eslint problem count vs baseline, build, local `VITE_READ_ONLY=1` session doing uploads + Apply with a forced read failure | `git revert` |
| S2 | Owner adds `SUPABASE_SERVICE_ROLE_KEY`; create bucket; Part 2 in nightly | script builds a snapshot locally from prod (read-only) into scratch; replaying the engine from that file reproduces the latest `engineRunStatus.invValue` **exactly**; snapshot code proven non-fatal by a test that throws inside it | revert; bucket is inert |
| S3 | Validator in nightly (1.4) + DB trigger (1.5) + tripwire (1.6) | today's live params pass the validator; a dry nightly (`mode:"dry"`) passes; trigger tested against a throwaway row id, then `global` | revert; `DROP TRIGGER` |
| S4 | Restore endpoint + screen | `preview` against real snapshots; **first drill = restore today's snapshot**, a content no-op, then verify `toTargets` and inputs byte-identical to before | revert; the endpoint is inert unless called |

After each stage: next morning, confirm the nightly chain ran normally (`engineRunStatus.at`, digest).

## Left to the builder
Data structure for read receipts; exact banner/card styling (follow existing Upload Data cards); test
mocking approach; gzip streaming vs buffer; whether `list` reads object metadata or a small index file.
