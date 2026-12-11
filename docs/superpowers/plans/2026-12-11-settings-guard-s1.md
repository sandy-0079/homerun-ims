# Settings guard (stage S1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No Bangalore browser tab can write a prod row it failed to read (or never read), publish settings that are structurally impossible, or overwrite settings changed since it loaded them.

**Architecture:** The rule lives in `saveToSupabase` (read receipts + conditional `updated_at` writes for settings rows), so every current and future write site is covered. `applyAndRun` adds a whole-input gate plus a shared validator before anything is written, and stops if the `params/global` write fails. `saveTeamData` moves into a testable module that reads before it writes anything. Browser-only; no server, DB, env or Vercel change.

**Tech Stack:** React 19 + Vite, `@supabase/supabase-js` v2, vitest 4.

**Spec:** `docs/superpowers/specs/2026-12-10-settings-guard-and-nightly-restore-design.md` (Part 1: 1.1–1.4 and 1.7; rollout row S1). Read both.

## Global Constraints

- **Branch `settings-guard-s1` off `main`. Never push, merge or deploy.** The owner approves S1 separately, in a safe window (10:00–14:00 or 16:00–20:00 IST).
- `npm run dev` reads **and writes prod**. Run the app only as `VITE_READ_ONLY=1 npm run dev`.
- The `READ_ONLY` short-circuit stays the **first** statement of `saveToSupabase`, unchanged.
- Hyderabad rows are exempt: `params/hydGlobal`, `params/hydPlywoodNetworkConfig`, `params/hydNetworkConfigs`, `team_data/hyd_inputs`. Do not edit `src/hyd/`.
- Write-only rows (no receipt needed): `params/toTargets`, `params/paramsBackup`. A new site that doesn't read first gets a read added, never an allowlist entry.
- Conditional (`updated_at`) writes only for `params/global`, `params/pincodeMap`, `params/networkConfigs`, `params/plywoodNetworkConfig`, `overrides/global`. **Never** `team_data/global` (stock syncs write it ~5×/hour).
- Validator checks structural impossibilities only, never preferences (no "period must be 45").
- Copy (exact):
  - Read-failed banner: `"<table>/<id> could not be loaded, so saving it is blocked. Reload the page."`
  - Stale banner: `"Settings were changed elsewhere since you loaded this page — reload before saving"`
  - Apply button tooltip when blocked: `"Settings could not be loaded — reload before applying"`
- Baselines on `main` today: **vitest 1065 passed**; **eslint 65 problems (56 errors, 9 warnings)**. The branch must end with all tests passing and eslint ≤ 65 problems.

## Review Focus

1. **A transient read failure in the realtime stock handler must not lock Apply or uploads.** It reads `team_data/global` ~5×/hour only to refresh stock keys. Those reads (and `onSyncComplete`) pass `{ receipt: false }`. Test in Task 1.
2. **Apply clicked before the load finishes** (rows never read) must refuse with a "still loading" message, not the reload message. Test in Task 4.
3. **First save of a row that does not exist yet** (`pincodeMap` before its first Apply) must insert; a second save from the same tab must succeed using the new `updated_at`. Tests in Task 2.
4. **A row whose `updated_at` is null** must use `.is('updated_at', null)`, not `.eq`, or every save of it refuses. Test in Task 2.
5. **Read-failure is sticky until reload.** A later successful read of the same row must not clear it, because the tab's state came from the fallback. Test in Task 1.

---

### Task 0: Branch

- [ ] **Step 1:** `git checkout -b settings-guard-s1 && git add docs/superpowers/specs/2026-12-10-settings-guard-and-nightly-restore-design.md docs/superpowers/plans/2026-12-11-settings-guard-s1.md && git commit -m "docs(#47): settings guard + nightly restore design and S1 plan"`

### Task 1: Read receipts in `src/supabase.js`

**Files:**
- Modify: `src/supabase.js`
- Create: `src/test/fakeSupabase.js` (test helper)
- Create: `src/readReceipts.test.js`
- Modify: `src/readOnly.test.js` (its "writes normally" case saves a never-read row; read it first, and switch its mock to `fakeSupabase`)

**Interfaces:**
- Produces:
  - `loadRow(table, id, { receipt = true } = {}) → Promise<{ ok: boolean, payload: any|null, updatedAt: string|null }>`. Selects `payload, updated_at` with `.maybeSingle()`. `ok:false` on a returned error **or a throw**. A missing row is `ok:true, payload:null, updatedAt:null` and records "confirmed absent".
  - `loadFromSupabase(table, id, opts)` keeps returning `payload | null`, implemented on `loadRow`.
  - `readReceipt(table, id) → "ok" | "failed" | "never"`. Sticky: once `"failed"`, it stays failed for the module's life (= until reload).
  - `rowsReadOk(rows: Array<[table, id]>) → { ok: boolean, failed: string[], never: string[] }`, keys formatted `"table/id"`.
  - `WRITE_ONLY_ROWS`, `RECEIPT_EXEMPT_ROWS`: exported `Set`s of `"table/id"`.
  - `saveToSupabase(table, id, payload) → Promise<boolean>`. Order: READ_ONLY branch (unchanged) → exempt/write-only rows pass → receipt `"failed"` refuses with reason `"read_failed"` → `"never"` refuses with reason `"never_read"` → write.
  - Events on `window`: `ims-read-failed` `{table, id}` (only when `receipt` is true); `ims-write-refused` `{table, id, reason}`.
  - Dev-only fault injection: when `import.meta.env.DEV` and the URL has `?failRead=params/global,team_data/global`, `loadRow` treats those rows as errors. Inert in a production build.
- `fakeSupabase.js`: `makeFakeSupabase({ rows, failReads, throwReads })` returning `{ client, calls }`, where `client.from(table)` supports the chains used here: `select().eq().maybeSingle()`, `upsert()`, `update().eq().eq()|.is().select()`, `insert().select()`. `rows` is keyed `"table/id" → { payload, updated_at }`; `calls` records every write.

- [ ] **Step 1: Write the failing tests** in `src/readReceipts.test.js` (mock `@supabase/supabase-js` so `createClient` returns the fake client; `vi.resetModules()` + dynamic import per test):
  - `refuses a write to a row whose read failed`: `failReads:["params/global"]`, `loadRow("params","global")` → `ok:false`; `saveToSupabase("params","global",{})` → `false`; no write call; one `ims-write-refused` with `reason:"read_failed"`; one `ims-read-failed`.
  - `refuses a write to a row never read`: `saveToSupabase("overrides","global",{})` → `false`, reason `"never_read"`.
  - `allows a write after a successful read`: → `true`, one write call.
  - `treats a missing row as a successful read`: `loadRow` of an absent row → `{ok:true,payload:null,updatedAt:null}`; `readReceipt` → `"ok"`.
  - `treats a thrown read as a failure`: `throwReads:["params/global"]` → `ok:false`.
  - `failure is sticky`: fail then succeed on the same row → `readReceipt` stays `"failed"`, save refuses.
  - `receipt:false reads record nothing`: a failing `loadRow("team_data","global",{receipt:false})` leaves `readReceipt` `"never"` and fires no `ims-read-failed`.
  - `write-only rows need no read`: `params/toTargets` and `params/paramsBackup` save → `true`.
  - `every Hyderabad save still succeeds without a receipt`: the four exempt rows each save → `true`.
  - `loadPayloadKey records no receipt`: after it, `readReceipt("params","toTargets")` → `"never"`.
  - `rowsReadOk` returns `{ok:false, failed:["params/global"], never:["overrides/global"]}` for one failed + one never + one ok.
  - `READ_ONLY still short-circuits first`: with `VITE_READ_ONLY=1`, a never-read row save returns `true`, records in `blockedWrites()`, fires `ims-readonly-write`, no `ims-write-refused`.

- [ ] **Step 2:** `npx vitest run src/readReceipts.test.js` → FAIL (`loadRow` is not exported).
- [ ] **Step 3: Implement** in `src/supabase.js`. A module-level `Map` of `"table/id" → { state, updatedAt, absent }` is enough. Comment `RECEIPT_EXEMPT_ROWS` pointing at `hydReadFailed` in `src/hyd/hydStore.js`. Plain upsert stays the write for non-conditional rows (Task 2 adds the conditional branch).
- [ ] **Step 4: Update `src/readOnly.test.js`** so "writes normally when unset" calls `loadRow("params","x")` before saving.
- [ ] **Step 5:** `npx vitest run` → all pass (1065 + new).
- [ ] **Step 6:** Commit `feat(#47): read receipts — refuse writes to rows this tab failed to read or never read`.

### Task 2: Conditional `updated_at` writes for settings rows (spec 1.7)

**Files:** Modify `src/supabase.js`, `src/test/fakeSupabase.js`; Test `src/conditionalWrites.test.js`

**Interfaces:**
- Consumes: Task 1 receipts (they hold `updatedAt` and `absent`).
- Produces: `CONDITIONAL_ROWS` (exported `Set`, the five rows in Global Constraints). For those rows `saveToSupabase`:
  - if the row was read with an `updatedAt`, runs `update({payload, updated_at: now}).eq('id',id).eq('updated_at', readUpdatedAt).select('updated_at')`;
  - if the read `updatedAt` was null on an existing row, uses `.is('updated_at', null)` instead;
  - if the row was confirmed absent, runs `insert({id,payload,updated_at:now}).select('updated_at')`; a conflict error counts as stale;
  - zero rows returned → `false`, event reason `"stale"`; success → stores the returned `updated_at` in the receipt.
  - Any other Supabase error → `false` with `console.error` (today's behaviour), no `"stale"` event.

- [ ] **Step 1: Write the failing tests:**
  - `refuses when the row changed since this tab read it`: read (`updated_at:"T1"`), the fake row's `updated_at` becomes `"T2"`, save → `false`, reason `"stale"`, payload unchanged.
  - `succeeds when unchanged, and the same tab can save twice`: two saves in a row → both `true`.
  - `inserts a row that was confirmed absent, then updates it`: absent `params/pincodeMap` → first save inserts, second save updates; both `true`.
  - `insert refuses if someone created the row meanwhile`: absent at read, present at write → `false`, `"stale"`.
  - `null updated_at uses .is`: row with `updated_at:null` → save `true`, and `calls` shows an `is` filter.
  - `team_data/global is not conditional`: read, external change, save → `true` (plain upsert).
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npx vitest run` → all pass.
- [ ] **Step 5:** Commit `feat(#47): conditional updated_at writes for settings rows — a stale tab cannot undo a newer save`.

### Task 3: Settings validator `src/paramsSanity.js` (spec 1.4)

**Files:** Create `src/paramsSanity.js`, `src/paramsSanity.test.js`

**Interfaces:**
- Produces: `KNOWN_STRATEGIES = ["standard","percentile_cover","fixed_unit_floor","manual","network_design","network_design_v2"]` (from the Logic Tweaker `<option>` values) and `checkBangaloreParams(p) → { ok: boolean, problems: string[] }`. Pure, no `import.meta`: S3 will import it from `api/run-engine.js` under Node.

- [ ] **Step 1: Failing tests:**
  - `DEFAULT_PARAMS fails` (import from `src/engine/constants.js`): `ok:false`, a problem mentioning `categoryStrategies`. This is the 2026-12-09 state.
  - `a realistic live shape passes`: 11 strategies drawn from the known ids, `overallPeriod:45`, `newDSList:["DS06","DS07","DS08"]`, `openingDSList:[]` → `ok:true`.
  - `openingDSList [] is valid; missing is valid; non-array fails`.
  - `overallPeriod 0, negative, "45" or NaN fails`.
  - `newDSList non-array fails`.
  - `unknown strategy id fails and names the category`.
  - `null / undefined params fail without throwing`.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** run → PASS.
- [ ] **Step 5:** Commit `feat(#47): checkBangaloreParams — structural settings validator`.

### Task 4: The Apply gate, wired into `applyAndRun` and the three buttons (spec 1.3)

**Files:**
- Create `src/applyGate.js`, `src/applyGate.test.js`, `src/applyPaths.test.js`
- Modify `src/App.jsx`:
  - `applyAndRun` (~2282)
  - the realtime handler (~2016) and `onSyncComplete` (~2739) → `{ receipt: false }`
  - the tab-switch modal button (~2574)
  - the `<LogicTweakerTab>` / `<UploadDataTab>` props (~2644, ~2748)
  - a new `WriteRefusedBanner` beside `ReadOnlyBanner` (~1591)
- Modify `src/tabs/UploadDataTab.jsx` (~89–98: an `applyDisabled` prop joins `disabled2`, with the tooltip)

**Interfaces:**
- Consumes: `rowsReadOk` (Task 1), `checkBangaloreParams` (Task 3).
- Produces:
  - `ENGINE_INPUT_ROWS`: the eight `[table,id]` pairs from spec 1.3 (`params/global`, `team_data/global`, `team_data/invoice_data`, `overrides/global`, `params/pincodeMap`, `params/networkConfigs`, `params/plywoodNetworkConfig`, `params/plywoodNetworkV2Config`).
  - `checkApplyAllowed({ receipts, params }) → { ok: boolean, blocked: boolean, message: string }`, where `receipts` = `rowsReadOk(ENGINE_INPUT_ROWS)`. Precedence: failed → `blocked:true`, message starts with the tooltip copy and lists the rows; never-read → `blocked:false`, `"Data is still loading — try again in a few seconds."`; validator problems → `"Settings look invalid, so nothing was saved:\n- …"`.

- [ ] **Step 1: Failing tests** in `applyGate.test.js`:
  - `refuses when any input read failed` (`message` contains `params/global`, `blocked:true`).
  - `refuses while inputs are still loading` (never → the loading copy, `blocked:false`).
  - `refuses invalid params` (`DEFAULT_PARAMS` with all receipts ok).
  - `allows a valid state`.
- [ ] **Step 2: Failing source test** `applyPaths.test.js` (reads `src/App.jsx` and the two tab files as text):
  - `saveToSupabase("params","global"` occurs exactly once in App.jsx, and inside `applyAndRun`, after `checkApplyAllowed(`.
  - Every Apply button in `LogicTweakerTab.jsx`, `UploadDataTab.jsx` and the App.jsx modal calls `applyAndRun(`, and App.jsx has no other `"toTargets"` write.
  - That pins "all three Apply paths go through the gate", including a fourth path added later.
- [ ] **Step 3:** run both → FAIL.
- [ ] **Step 4: Implement `applyGate.js`**, then wire App.jsx:
  - (a) The first lines of `applyAndRun`: `const gate = checkApplyAllowed({ receipts: rowsReadOk(ENGINE_INPUT_ROWS), params: np })`; on `!gate.ok`, `alert(gate.message)` and return **before** `setModelDirty`, `setSaved`, `LS.set` or any write.
  - (b) If `const ok = await saveToSupabase("params","global",…)` is false: `setSyncStatus("error")` and return. No `paramsBackup`, `pincodeMap`, engine run or `toTargets`.
  - (c) The realtime handler and `onSyncComplete` read with `{ receipt: false }`.
  - (d) An App `readTick` state, bumped by `ims-read-failed` and `ims-write-refused`, recomputes `applyBlocked = rowsReadOk(ENGINE_INPUT_ROWS).failed.length > 0`. Pass `applyDisabled={applyBlocked}` to both tabs, and disable the modal's `▶ Apply & Continue` the same way.
  - (e) `WriteRefusedBanner` keeps the latest refusal and renders the read-failed or stale copy.
- [ ] **Step 5:** `npx vitest run` → all pass.
- [ ] **Step 6:** Commit `feat(#47): Apply refuses on any failed engine-input read or invalid settings, and stops if params/global fails to save`.

### Task 5: `saveTeamData` reads before it writes (spec 1.2)

**Files:** Create `src/teamDataSave.js`, `src/teamDataSave.test.js`; Modify `src/App.jsx` `saveTeamData` (~2066)

**Interfaces:**
- Consumes: `loadRow`, `saveToSupabase`, `buildTeamDataBundle` (`src/teamDataBundle.js`).
- Produces: `saveTeamDataRows(overrides, { loadRow, save, now }) → Promise<{ ok: boolean, reason?: string }>`. Order:
  1. read `team_data/global`;
  2. if `overrides` has keys, read `params/uploadProvenance`;
  3. any `!ok` → return `{ok:false, reason:"<row> could not be read"}` having written **nothing**;
  4. write `invoice_data` (only if `overrides.invoiceData !== undefined`), then `global` (the bundle from the fresh read), then provenance (`{...prev, [k]:{at}}`);
  5. the first write that returns false stops the sequence: `{ok:false, reason:"<row> write failed"}`.
- App's `saveTeamData` becomes a thin wrapper: call it, `alert(r.reason)` when not ok, `setProvTick` when ok.

- [ ] **Step 1: Failing tests:**
  - `a failed global read writes nothing, not even invoice_data`.
  - `a failed uploadProvenance read writes nothing`.
  - `happy path writes invoice_data, global, provenance in that order` (assert the call order).
  - `stock keys in the fresh read survive` (an `existing.stockData` passes through).
  - `no invoiceData override → no invoice_data write`.
  - `a failed global write stops before provenance`.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement and replace the App body.
- [ ] **Step 4:** `grep -n "?? {}" src/App.jsx src/tabs/*.jsx` and list every load-then-merge hit in the commit message. Expected: only the two this task fixes. Any other gets the same treatment.
- [ ] **Step 5:** `npx vitest run` → all pass. **Step 6:** Commit `fix(#43 item 3, #47): saveTeamData aborts before any write when its fresh read fails`.

### Task 6: Prove it locally, then document

**Files:** Modify `docs/OPEN-WORK.md` (#47: S1 built, not deployed), root `CLAUDE.md` (the `saveTeamData` / `applyAndRun` notes and the "Logic Tweaker Params Backup" paragraph get one line each on receipts, conditional writes and the gate); run `node scripts/check-claude-md.mjs`.

- [ ] **Step 1:** `npx vitest run` → all pass. `npx eslint . | grep problem` → ≤ 65. `npm run build` → succeeds.
- [ ] **Step 2: Local session, prod untouched.** `VITE_READ_ONLY=1 npm run dev` on a port other than 5173 (5173 is the owner's). Check:
  - (a) A normal load: Apply on Logic Tweaker is enabled, and Apply records `params/global`, `paramsBackup` and `toTargets` in the read-only banner count.
  - (b) `?failRead=params/global`: the red banner shows; the Logic Tweaker Apply, Upload Data Apply and modal `Apply & Continue` are all disabled; calling `applyAndRun` anyway (via the modal path) alerts and records **zero** blocked writes.
  - (c) `?failRead=team_data/global`: a CSV upload alerts and records zero writes.
  - (d) `?city=hyd`: Hyderabad saves still record as blocked writes (i.e. they reached the write, not refused).
  - The READ_ONLY banner count is the evidence for each check.
- [ ] **Step 3:** Commit the docs, `docs(#47): S1 guard built on branch — not deployed`.
- [ ] **Step 4: Stop.** Report to the owner: the test count, eslint count, the four local checks, and the branch name. Do not push.
