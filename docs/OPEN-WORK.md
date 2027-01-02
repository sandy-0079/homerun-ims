# HomeRun IMS — open work (full entries)

Root `CLAUDE.md` keeps a one-line index of every item; this file holds the reasoning — the
measurements, the rejected alternatives, and the ⚠ marks explaining why the obvious fix is wrong.

**Read this before picking anything up.** Several entries exist specifically to stop
someone re-deriving a conclusion that was already measured and rejected — item 25's
"fetch only modified invoices" and item 31's hysteresis are both recorded as decisions,
not oversights.

**Numbers are stable IDs** (commit messages, PRs): never renumbered or reused. The index and the
next free number live only in root `CLAUDE.md` — a second copy here went stale.
Closed items move to `docs/CHANGELOG-ARCHIVE.md`, "Closed open-work items".

---

## Open Work

Items are listed in priority order, not numeric order (IDs: see above).

### 50. Access follow-ups (after the 2026-12-14/15 lockdown + staff sign-in, #49)
Since #49 the anon key reads nothing from `team_data`/`params`/`overrides`; IMS has self-serve
`@home-run.co` sign-in; `create-to` needs `app_metadata.to_access`. Open:
1. **The GitHub repo `sandy-0079/homerun-ims` is PUBLIC.** Root `CLAUDE.md` holds the anon key (harmless
   now) and the admin password. Make it private (owner's GitHub setting; Vercel deploys are unaffected).
   Everything ever committed is already exposed, so also see 4.
2. **⚠ IMS diagnostic scripts in `scripts/*.mjs` still read with the anon key and now get EMPTY results
   rather than an error** — a check that reads nothing reports "nothing wrong". Move them to the service
   key at run time (pattern: `homerun-to/scripts/build-binlocations.mjs`, which exits loudly without it).
   The two TO refresh scripts were done 2026-12-15 (dry runs: 0 changes vs the sheet).
3. **`homerun-ims-v2` (ims-v2-blue.vercel.app, last deployed ~June)** uses this database and now loads no
   data. Old IMS code can overwrite current rows, so retire the Vercel project rather than revive it.
4. **Admin password is checked in the browser** (`VITE_ADMIN_PASSWORD`, shipped in the bundle, also in
   this public repo's history). Insiders only now, but any signed-in staff member can find it. Rotate it,
   and eventually replace it with a role on the account (`app_metadata.ims_admin`, enforced by RLS on
   writes).
5. **Brevo DKIM for `home-run.co`.** Sign-in emails arrived in the Inbox on the 2026-12-15 test, but without
   DKIM some mailboxes will send them to Spam (Sales & Margin saw this). Needs DNS records from whoever
   manages the domain. **Also the cause of Gmail's yellow "Be careful with this message" strip on the
   nightly digest** (From = the owner's own address, sent by Brevo unauthenticated). Checked 2027-01-02:
   DNS is at GoDaddy (`domaincontrol.com`), no `brevo._domainkey`, DMARC `p=none`. Fix: Brevo → Senders &
   IP → Domains → Add `home-run.co` → paste its records into GoDaddy. The digest has 3 recipients now.
6. **TO-tool view for unflagged users.** A self-signed-up user can open the TO tool and only fails at
   Generate. Hiding it needs a small change in homerun-to (read `to_access` from the session).

### 48. OS stock source follow-ups (switched 2026-12-11)
Stock for DC + DS01–DS04 + DS06–DS08 has come from the internal stock tool since 2026-12-11 19:35 IST
(`sync-stock` + `_shared/osStock.ts`, crons in migration `20261211000001`). Open:
1. **Service account.** `OS_STOCK_USER`/`OS_STOCK_PASS` hold the owner's personal login; the password
   also sits in `~/stock-sync/stock_cron.sh` on the owner's laptop. Swap both for a read-only service
   account, and rotate the owner's password.
2. **DS05 → OS** once its cycle count completes (~end Dec 2026): add `DS05` to `OS_BRANCHES`, move it
   into `stock-sync-1`'s body, retire `stock-sync-2`.
3. **Browser pull groups.** `SYNC_GROUPS` (Stock Health) and `PULL_GROUPS` (homerun-to) still pace five
   Zoho-era pairs 90 s apart (~6 min) though OS pairs return in seconds. Works; could be one OS call
   plus DS05.
4. **Negative OS stock** (233 rows on day one) is floored to 0 by every reader, so those stores get a
   full refill. Expected to fall as cycle counts settle; watch it.
5. A published API doc (`/inv/ops/ledger`) exposed an `X-API-Key`; unpublished 2026-12-11 — confirm the
   key was rotated.

### 47. Bangalore Apply can publish `DEFAULT_PARAMS` after a failed params read (prod hit 2026-12-09)
**Incident, 2026-12-09 IST:** a teammate uploaded SKU Floors (20:26) and Ceilings (20:32), then
Apply & Re-run (20:43). The tab's params were the **code defaults**, so Apply wrote them to
`params/global`: all 11 `categoryStrategies` → `{}`, `overallPeriod` 45→90, `newDSFloorTopN` 250→150,
`newDSList` → `DS04/05/07/08`, Asian Paints lead time, `recencyWt` and `baseMinDays` lost. Network Max
**−₹1.38Cr (−11.6%)**; the TO tool served those targets 20:43–20:57.
- **Mechanism (App.jsx load effect, ~line 1673):** `loadFromSupabase` returns `null` on ANY error →
  falls back to localStorage `params` → if that is empty too, state stays at its `useState(DEFAULT_PARAMS)`
  initial value. No error is shown, and Apply saves whatever is in state. ↩ Reset restores
  `savedParams`, not defaults, so nothing else in the UI produces a default-only `params/global`.
- **The guard already exists — for Hyderabad only.** `hydReadFailed` blocks Hyderabad's Apply
  (`src/hyd/hydApply.js`, `applyDisabled` in `HydShell.jsx`). Bangalore passes no `applyDisabled`, and
  the **Upload Data** Apply (`UploadDataTab.jsx`, gated only on `modelDirty`) has no equivalent at all.
- **`params/paramsBackup` cannot undo this.** It is written with the NEW params in the same click, so the
  bad Apply overwrote the backup too. Recovery came from the pre-incident localStorage copy in another
  browser's Chrome LevelDB, verified by an engine replay matching the 06:15 `engineRunStatus.invValue` to
  0.04%. Not a plan, just luck.
- **Fix (not started):**
  1. Track a `paramsReadFailed` flag in the load effect (the read failed AND no LS fallback, or keep it
     simple: the read failed at all) and pass `applyDisabled` to **both** Bangalore Apply buttons
     (Logic Tweaker and Upload Data), with a banner saying "Settings could not be loaded — reload before
     applying". Mirror `hydReadFailed`; don't invent a second pattern.
  2. Make `paramsBackup` a real restore point: write the **previous** `params/global` (read fresh before
     the write) to it, or keep the last N. Today it is a copy of what was just written.
  3. Consider a sanity refusal in `applyAndRun`: refuse if `categoryStrategies` is empty when the stored
     row has entries. It is cheap, and empty strategies is never an intended state for Bangalore.
- Tests first: a load where `loadFromSupabase("params","global")` returns null must leave both Apply
  buttons disabled.
- **⚠ Interim habit:** before any Apply, Logic Tweaker must show the 11 category strategies filled in.

### 19. The Zoho export locale is still `DD/MM/YYYY` — the documented rollback is unusable
Measured again 2026-08-03: all rows. The date guard correctly refuses it (see the 2026-07-29 outage), so
**the manual-CSV override — the fallback every rollback plan in this file points at — cannot currently be
used.** Not a code change; a Zoho setting. Cheap, and it is the emergency path.

### 8. DC calculation for PCT + Fixed Unit Floor — 639 SKUs, measured 2026-08-03
`sumDailyAvg × (leadTime+1)` (`runEngine.js:397`) understocks the DC for erratic demand. Proposed fix:
`Σ DS Mins × mult`, as floored SKUs already use.
- **⚠ IT LOOKS FIXED AND IS NOT — don't re-close it from memory.** Two *adjacent* things did get
  `Σ DS Min`: **floored SKUs** (`runEngine.js:387`, gated on having a manual `newSKUQty` floor — a
  strategy-independent condition) and **Network Design**, which has its own
  `P95 + ceil(Σ DS_Min × dcMult)` in `plywoodNetwork.js`. The `else` branch is untouched and applies to
  every non-dead, non-floored SKU whatever its strategy.
- **Scope, of 2,019 DC-inventorised active SKUs:** Fixed Unit Floor **406**, PCT **233**. PCT is
  already 75% covered via the floor path (714 of 947), so **the gap is concentrated in Fixed Unit Floor
  — 30% floored** — i.e. exactly Wires/MCB and Overhead Tanks, the erratic categories the item was
  written about. Standard is out of scope by design.
- Its old blocker ("held pending Network Design learnings") was satisfied on 2026-04-28 and nobody
  revisited for three months. **Decide it: do it, or park it with a stated reason.**

### 25. The D-3 recheck re-fetches ~585 invoices to change ~2 rows
**Half the runway problem is fixed AND NOW PROVEN; the waste is not.** Slots went 8 → 12 on 2026-08-04
(migration `20260804000002`), which carries N to 2,750 invoices/night ≈ **~1,375 orders/day** against
~600 today. Verified working on its first night (2026-08-05: 12/12, publish 01:55, zero 429s), so the
runway is real — but it **bought time, not a cure**, and there is now slack in the window precisely
because the publish finishes two hours before the last slot.

**The waste, measured on two nights (08-04, 08-05; table in `docs/CHANGELOG-ARCHIVE.md`, "Trimmed
2026-11-10"):** about half the night's detail calls, to correct 1–2 rows. The ratio was stable.

- **⚠ THE RECHECK IS NOT OPTIONAL, and the reason is not voids.** It catches four things, and *three*
  are under-counts (the expensive direction): an invoice **created** after the pull, a **line item
  added** to an existing one, and invoices lost to `MAX_LOST_PCT` — the initial pull may silently
  publish having lost up to 0.5% of a day, and this is the only thing that heals it. Voids are the
  cheap direction. Do not "simplify" this away.
- **⚠ AND THE OBVIOUS FIX IS WRONG.** "Fetch only *modified* invoices for D-3" collides with
  `mergeInvoiceRows`, which drops each fetched date **wholesale** — and stored rows carry no invoice
  identity (`{date,sku,ds,qty,shopifyOrder,pin}`; `shopifyOrder` is `reference_number` and can be
  blank). A partial set would delete the rest of that day.
- **⚠ SO IS THE FIRST FIX FOR THAT.** Using modified-time as a *trigger* (list; skip the date if
  nothing changed) only pays off on nights where **nothing at all** changed — and night 1 changed. With
  ~585 invoices/day at a ~0.9% void rate, something probably changes most nights, so the trigger likely
  saves ~nothing. **Nobody has measured the rate.**
- **The design that works — splice, don't re-fetch.** List the date (~3 header calls), then: now
  `void`/`draft` ⇒ **delete its rows, zero detail calls** (you already know from the list); id we don't
  hold ⇒ detail-fetch it; `last_modified_time` newer than recorded ⇒ detail-fetch and replace. **~5
  calls instead of 585.** Needs `inv` (Zoho `invoice_id`) on stored rows.
  - **Guard 1: NEVER delete on absence from the list — only on an explicit `void`/`draft` status.** A
    partial/paginated list is indistinguishable from a mass void, and that mistake deletes real demand.
  - **Guard 2: only splice a date where EVERY stored row carries `inv`; otherwise fall back to today's
    full re-fetch.** D-3 is always three days old, so every recheck date qualifies within three days of
    shipping, and the fallback is current behaviour — the failure mode is "no saving", never "wrong data".
  - **Guard 3: keep a full re-fetch WEEKLY** (Sunday, the lightest day) to sweep up anything the
    splice's assumptions missed — e.g. a change that does not bump `last_modified_time`. Average cost
    ~88 calls/night instead of 585.
- **⚠ DO PHASE 1 FIRST, AND IT IS MEASUREMENT, NOT CODE.** Stamp `inv` on new rows, record per-date
  invoice count + `max(last_modified_time)` at publish, and record how much each recheck actually
  changed. **Zero behaviour change**, and after a week it says whether the splice is worth building or
  whether dropping the recheck to weekly is enough. Every option above — including the ones here — is
  currently a guess.

### 18. `lastOkAt` written by each sync
`sync-catalogue` and `sync-sku-floors` stamp `at` on **every** exit including failures, and store no
last-success timestamp — so a failed night can claim to be the source of the current value.
`sync-sku-floors` is `ok`-gated by hand in `App.jsx`; **`catalogueAt` still has the flaw.** Fix it at the
source, then drop the hand-gating. ⚠ Piggyback on a deploy you are making anyway — never redeploy live
functions for observability alone.

### 20. Pin the provenance invariant with a test
Extract `autoAtFor` from `App.jsx` and assert that **every input with an auto writer has a non-null
`autoAt`** — literally the 2026-08-03 bug. Same shape as `invoiceCsvRoundTrip` / `paramConfigRows` /
`teamDataBundle`.
- `src/freshness.test.js` covers the pure functions; only the `autoAtFor` **map** is unpinned.

### 21. `demand through …` in the TO tool footer
The IMS chip has it since 2026-08-03; the TO tool footer still shows only `refreshedAt` and flags stale
merely as "not from today IST", so it renders no ⚠ while running on days-old demand. Same one-line fix,
but here the consequence is transfer quantities. Repo: `homerun-to`.

### 22. Stale-tab gap — a long-lived tab computes from a stale catalogue
It can no longer *clobber* `team_data` (see `teamDataBundle.js`) but still computes from a stale
catalogue, and can publish a stale `params/toTargets` if someone clicks Apply. Wants change-detection or
a "catalogue updated, reload" prompt. Habit meanwhile: **reload before clicking Apply.**
- **✅ The DOWNLOAD half of this gap is closed (2026-08-03)** — every Tool Output download is now
  gated on demand freshness, so a stale tab cannot produce a CSV. See the Tool Output Download section.
  What remains is **Apply**, which is the higher-consequence half: it writes `params/toTargets`. The same
  tri-state assessment could gate it, but Apply is not a download — blocking it would strand a genuine
  config change, so it likely wants the "catalogue updated, reload" prompt instead.

### 7. Read-only config visibility for non-admins — Logic Tweaker + Overrides tabs
**Verified still open 2026-08-03:** `PUBLIC_TABS` (`App.jsx:2420` as of 2026-09-17 — grep, do not trust
the number) lacks `logic` and `overrides`, so
non-admins cannot see them at all. Plan: add both to `PUBLIC_TABS` and disable every input with
`disabled={!isAdmin}`. Upload Data stays admin-only. Plywood Network Design Config is already done this
way (visible to all, inputs disabled, Save hidden) — copy that pattern.
- **⚠ THIS NOW INTERACTS WITH ITEM 35, which proposes REMOVING the Overrides tab (2026-09-17).**
  Do not action them independently: making `overrides` publicly visible and deleting it are
  opposite moves on the same tab. Item 35 option (c) — keep the tab, make it read-only — IS this
  item for that half, so settle 35 first and then apply 7 to whatever survives (`logic` at minimum).

### 23. DS06 cluster assignment
Clusters are DS01+DS05 (C1), DS02+DC/Rampura (C2), DS03+DS04 (C3). DS06 went live ~2026-07-08 and has
never been assigned one. Flagged "review later" since then. **Now three stores, not one (audited
2026-09-28):** DS07 (live 09-22) and DS08 (live 09-25) have no cluster either. Clusters exist only in
prose (root `CLAUDE.md`, Replenishment Logic), so this is an ops decision to record, not code.

### 24. Make the invoice row-count sanity floor day-of-week aware
The Stage 5 runbook's flat `< 800 rows ⇒ stop` false-alarmed on 08-02's 752 rows, which was the
**second-busiest Sunday on record** (13 Sundays: min 382 / median 522 / max 760, vs non-Sunday median
866). Compare against the same weekday's median. A guard that cries wolf on schedule gets ignored.
**⚠ Audited 2026-09-28: no such floor exists in code today.** The `< 800` rule lived only in the Stage 5
runbook, deleted in `5c87347` (2026-08-04), and nothing in `sync-invoices`, `nightly-digest` or
`scripts/` checks a row count. So this item is really "add a row-count floor at all, weekday-aware from
the start". The existing guards are the unknown-SKU rate (`assessCoverage`) and `MAX_LOST_PCT`.

### 28. A browser Apply strips `toTargets.invValue`, so the digest loses its ₹ line
Measured 2026-08-15: `params/toTargets.invValue` was **null** with `refreshedAt` at 06:38 IST — a
browser **Apply & Re-run Model**, not either nightly slot. `api/run-engine.js` stamps `invValue`
(`computeInvValue`); `applyAndRun` in `App.jsx` imports `computeInvValue` for the Overview KPI card but
does **not** write it into the row. So any daytime Apply blanks it until the next 05:45 engine run.
- Self-healing within a night and purely cosmetic — the digest omits the value line rather than
  printing a wrong one, which is the designed behaviour.
- Same shape as the Stage 8 duplicate bug: **two writers of one row, one of them silently dropping a
  field the other maintains.** Fix is one line in `applyAndRun`; worth doing next time `App.jsx` is
  open rather than on its own.

### 29. SKU Ceiling follow-ups, all consciously descoped 2026-08-15
Shipped without these, deliberately. Listed so they are decisions, not omissions.
- **Google Sheet sync.** CSV upload first, on the Stage 8 pattern — a sheet + published URL + sync all
  landing at once, the day after a sheet sync broke, was not worth it. When it arrives it inherits the
  `newSKUQty` situation: two writers that MUST agree on ambiguous input (append rule, blank vs 0).
- **An outlier discovery report.** Nothing surfaces ceiling candidates in the app, so the input will
  stay as empty as ops leaves it. `scripts/dryrun-sku-ceiling.mjs` and a days-of-cover sort are the
  manual substitutes. ⚠ This is the item most likely to make the feature quietly unused.
- **The rate-based DC gap** — 81 SKUs, ₹4.4L. See the ceiling section. ⚠ **Still open, and DC-only
  SKUs are NOT affected** — they take the strategy branch, then the `DC Cap`, so they are cappable.
- ✅ **A `DC Cap` column now exists** (2026-09-07), added for DC-only SKUs but applying to all. Ops
  adoption of the ceiling has been strong meanwhile: **815 SKUs** carry one, up from 0 at ship.
- **A DOC cap for Fixed Unit Floor.** PCT has `pctDocCap`/`pctDocCapLow`, plywood has `maxCap: 20`,
  Fixed Unit Floor has **nothing** — which is why all 10 top ceiling candidates are Fixed Unit Floor
  Finolex wire at 42–62 days of cover. One parameter would clear today's crop with no ops maintenance.
  Ceiling first was the right call (it generalises), but this is cheap and still open.

### 31. Purchase/Move follow-ups, all consciously deferred 2026-09-07
Listed so they are decisions, not omissions.
- **Hysteresis on `status`.** The operator confirmed `status` stays the FIRST gate (inactive ⇒ 0/0
  everywhere, beating everything), which is the conservative choice and keeps a discontinued item
  self-zeroing without anyone setting `Purchase=No`. **The cost is that the 2026-08-28 whipsaw stays**:
  a transient bulk deactivation still zeroes ~2,150 SKU×DS cells the same night and reverses the next,
  with **₹0.00** of visible value movement because those SKUs were unpriced. Hysteresis — apply a
  deactivation only after N consecutive nights, apply a re-activation **immediately** — is the fix, and
  the discriminator it exploits is the real one: **not magnitude, but persistence**. Machinery is a
  `{sku: consecutiveInactiveNights}` counter in `catalogueSyncStatus`. Explicitly the operator's call.
- **Dropping SKUs absent from `skuMaster` from `res`.** Agreed to defer: those entries are already
  `0/0` so **no number changes**, it only affects which lists include them (the Overview card's
  `Unknown` category row of 5 would go). ⚠ It is the ONE change here that **cannot** produce a
  byte-identical diff, because it changes the key set of `res` — so it wants its own change with its
  own diff, where a changed key set is the expected result rather than noise.
  ⚠ **Dropping from `skuMaster` on absence from the Zoho pull is a firm NO** — `assessCoverage` builds
  `knownSkus` from master keys, so it would push `unknownPct` past 1% and make **`sync-invoices` refuse
  to write**. One sync silently breaking another.
- Three lesser deferrals — the `Purchase` dropdown's `ON`/`OFF` vocabulary, a `Sell` flag, and "sold at
  the DC *and* the DSes" — verbatim in `docs/CHANGELOG-ARCHIVE.md`, "Trimmed 2026-11-10".

### 35. Remove the Manual Overrides tab — decide editor-only vs the whole feature
Queued 2026-09-17 alongside the tab retirement, to be looked at **before** item 36.
`OverridesTab` (`App.jsx`, admin-only, `tab==="overrides"&&isAdmin`) reads and writes the
Supabase **`overrides`** table (`overrides/global`), the third table beside `params` and
`team_data`.
- **Live `coreOverrides` count is 0** (measured 2026-09-17 via `snapshot-engine-inputs.mjs`).
  So removing the tab today would be provably inert for targets — but **re-measure at the
  time rather than trusting this number**, since a non-empty row changes the answer.
- **⚠⚠ THE TAB IS THE EDITOR, NOT THE FEATURE — and this is the whole decision.**
  `mergeCoreOverrides` (`src/toTargets.js:38`) is called by **both** `toTargets` writers:
  `applyAndRun` in App.jsx **and `api/run-engine.js:128`, the nightly Vercel run**. Separately
  `buildPoTargetsCsv` (`src/poTargetsCsv.js:83`) applies overrides to the PO Team Download.
  Deleting the tab leaves all three paths intact.
- **⚠ That leaves a real hazard worth naming.** With the editor gone, a non-empty
  `overrides/global` would still move published targets and the PO file, with **no UI to
  inspect or clear it** — a writer with no reader, the shape this codebase keeps getting bitten
  by. Either also remove the merge, or keep the tab visible read-only.
- So the decision is explicit: **(a)** remove only the editor and leave the merge, **(b)** remove
  the merge too — a larger change touching the nightly engine path, `poTargetsCsv` and their
  tests, needing the inertness proof — or **(c)** make the tab read-only for everyone, the
  pattern already used for the Plywood Network Design config.
- **⚠ Settle this BEFORE item 7**, which proposes the opposite: adding `overrides` to `PUBLIC_TABS`
  so non-admins can see it read-only. Option (c) here IS item 7 for this tab. Two open items
  pointing opposite ways at one tab is exactly the kind of thing that gets actioned twice.
- Same treatment as the 2026-09-17 retirement: `docs/retired/README.md` gains an entry, no code
  is copied, and the restore SHA is recorded.

### 36. The Plywood v2 engine is still in the tree with no way to reach it
Its **tab** was retired 2026-09-17; the **engine was deliberately kept**, because removing it
edits the file that computes every Min/Max and deserves its own change and its own proof.
Footprint: `src/engine/strategies/plywoodV2/` — **21 files, 184 KB**, plus a **32,909-char
`CLAUDE.md`** and its own `__tests__/`.
- **Inert today, verified:** no category maps to `network_design_v2` (live 2026-09-17 —
  Plywood/MDF is on `network_design`, v1), so it computes nothing. **Re-verify at the time.**
- **Every site that must change together** — grep rather than trusting these line numbers:
  `runEngine.js:17` (import) · `runEngine.js:138` (dispatch) · `runEngine.js:270` (the
  `network_design || network_design_v2` fallback) · `src/engine/index.js:7` (re-export) ·
  **`App.jsx:3424` `<option value="network_design_v2">Network Design v2</option>`** and the
  conditional at `3429` · `params/plywoodNetworkV2Config` and its entry in
  `loadParamConfigRows()` · the tests under `plywoodV2/__tests__/`.
- **⚠⚠ THE LOGIC TWEAKER OPTION MUST GO IN THE SAME CHANGE.** Leave it and an admin can select
  a strategy whose implementation no longer exists — and because `resolveStrategy` falls back
  silently, the symptom would be Plywood quietly computing on the wrong strategy rather than an
  error.
- **⚠ Decide the config row separately from the code.** Dropping `plywoodNetworkV2Config` from
  `loadParamConfigRows()` is the `pincodeConfig` trap in reverse — safe here only because
  nothing would read it, but it is a params own-row and those have bitten before. Leaving two
  inert keys in a row is the cheaper trade (precedent: `maxBufferPercentile`/`abqMultiplier`).
- **Proof required:** `snapshot-engine-inputs.mjs` → `dump-engine-output.mjs` (both sides) →
  `diff-engine-dumps.mjs`, expecting **0 of ~19,500 cells differing**, plus build, tests, lint
  with the problem count read, and the app actually loaded.
- **Context to preserve:** the 32,909-char `plywoodV2/CLAUDE.md` is the design record and does
  not rot. Move it to `docs/retired/` rather than deleting, and extend
  `docs/retired/README.md` — which already documents why the *code* is not copied anywhere.

### Later, not urgent
- **IMS reads the canonical stored result** instead of recomputing client-side — makes divergence
  structurally impossible and page loads much faster. Costs the "engine changes go live on next page
  load" property, and Impact Preview still needs client-side compute.

### 38. `sync-stock` with an EMPTY body syncs every branch
Chunks into pairs sequentially: 8 branches = 4 pairs ≈ 128s vs a 150s wall clock at ~200 req/min —
the 2026-07-09 storm shape. **Latent:** both callers send explicit branch lists. DS07/DS08 worsened
an existing foot-gun, not a new one. ⚠ Left alone 2026-09-18 so the go-live's "0 cells differ" proof
stayed clean. Fix: reject an empty body, or cap it to one group.

### 40. Stock sync: probe `per_page`, then re-plan the cycle
Goal (2026-09-25): all stores fresh within ~10 min. **Not by compressing the stagger** — groups already run at Zoho's ~100 req/min ceiling, and a 2-min stagger caused DB
timeouts. **Route: `per_page` > 200** (untested; ~14 pages → ~3 per chain). Order: (1) measure
per-group `execution_time_ms` — ⚠ the documented `logs.all` endpoint returned **410 Gone** on
2026-09-25; (2) probe ONE branch outside :35–:50; (3) re-plan the slots.
### 43. A failed Upload Data save is SILENT (floors lost 2026-10-12)
A floors upload's write to the 7.5 MB `team_data/global` row hit a stock-sync write, timed out (`57014`),
and was reported as saved; the floors were gone on reload (incident narrative archived, "Trimmed 2026-11-10").
**Fix (agreed, not started)** in `saveTeamData`/`saveToSupabase`, all Upload Data inputs:
1. On `57014`/5xx, **re-read fresh and retry** (≤2).
2. Still failing: **alert**, no provenance stamp, no Apply as if it saved.
3. **Never write when the fresh read failed.** `loadFromSupabase` returns null on error, and `?? {}` would
   write a payload holding only the changed key: a whole-row wipe.
4. **Clear** asks to confirm; an upload already replaces everything.
Tests first. Later: stock keys in their own row (as #13 did for invoices).
**Decided 2026-11-12:** browser fix only; retry with backoff (no sync-window gate); on final failure
alert + revert state to stored; scope = Upload Data writes (`global`, `invoice_data`, `uploadProvenance`).
**Workaround:** no Clear before upload; avoid sync windows; reload + check before Apply.

### 52. `team_data/invoice_data` is an ~18 MB single-row write, and growing (logged 2026-12-30)
Each nightly publish rewrites the whole row in ONE upsert (~8 s on Micro). At the old 8 s service-role
timeout it failed on 2026-12-29; the timeout is now 60 s and the publish is verified + retried (#44 closed),
so this is headroom, not an outage. It grows with Pati and volume (8.6 MB Aug → 17.8 MB Dec).
- **Options, cheapest first:** compact storage (rows as arrays, not 6-key objects ≈ −60%) — but **every
  reader** of `invoiceData` changes (App load, `api/run-engine.js`, Zero Sale, scripts, the round-trip
  test); or split by month into several rows. Either is a project with a frozen-snapshot replay.
- ~~Also unexplained: the 2026-12-27 Postgres restart~~ — **explained 2026-12-31: memory.** A hand-run save
  at 11:36 IST crashed Postgres (503s to IMS + the TO tool for ~7 s); the dashboard showed the Micro's 1 GB
  swap full all morning and memory commitment SEVERE. **Upgraded to Small (2 GB) at 11:52 IST.** Two days
  later swap was back to ~50% — the row is the pressure, and the upgrade bought time, not a fix. The digest
  now shows a DB memory chip (amber ≥ 60% swap, red ≥ 90%).
- **Related, `sync-invoices` v10 (2027-01-02):** yesterday + D-3 always publish first; a missing day is caught
  up as a SEPARATE publish only if the slots left fit it. At ~1,000–1,150 invoices/day a weekday night
  rarely has room, so the D-3 recheck fills the day instead. If faster catch-up matters, add slots (e.g.
  `:00` in hours 19–22 UTC) — a cron change, and `SLOT_HOURS_UTC`/`SLOT_MINUTES` must follow.

### 41. Split-shipment invoices — DECIDED 2026-10-08: build the merge (not started)
**From 2026-09-24 Zoho raises one invoice per shipment.** The engine counts one invoice **line** as one
order (`oMap` → ABQ, `collectOrderQtys` → Fixed Unit Floor P90, `orderLines` → Plywood bulk filter), so a
**same-SKU** split (100 shipped 50 + 50) reads as two orders of 50. Total demand is unaffected; **order
size is understated**: FUF floors and ABQ run low; Plywood slightly high (bulk passes as regular).

Readings 09-28 → 10-08 (+₹0.85L Min at 14/45 days, rising) and the ops check are archived ("Trimmed
2026-11-10"). **Operator decided to build; the checked splits were genuine, so summing is right.**

**The fix:** merge rows by `(order, sku, ds, date)`, summing qty, in one function called right after
`applyAttribution` in `runEngine`. Stored rows, sync and crons stay untouched, and both `toTargets` writers get it.
- **Normalise the order ref first:** split on `,`, trim, dedupe. 91 refs since July repeat one order (88 twice,
  3 **three times**, e.g. `HR/26/127245`); 0 combine different orders. Test 2× and 3×. Unnormalised, `X` and
  `X,X` on one split won't merge (`HR/26/154685`).
- ⚠ **Same-date only**, and ⚠ **never drop identical lines as duplicates**. See the script header.
- Blank refs: leave unmerged (identical result). Open: does the DC-only branch merge across DSs? Also relabel
  `inputSummary.js` "invoices" → "orders".

**Build plan:** test "split = unsplit" (ABQ, FUF) → frozen-snapshot replay (snapshot + dump + diff scripts) →
operator review → push outside TO windows.

### 45. Hyderabad (`HYDS01` Pati) follow-ups — branch `hyderabad-hyds01`, 2026-11-10
Spec: `docs/superpowers/specs/2026-11-10-hyderabad-hyds01-design.md`.
- **Rollout (spec §6), each on the operator's go:** Vercel deploy → first Hyderabad floor upload +
  Apply → `sync-stock` **done 2026-11-12** (v42; `stock-sync-5` = DS08 + HYDS01) → optional `sync-orders`
  `'HYDS01 Pati': 'HYDS01'`.
- **⚠ Only the `stock-sync-5` cron changes for Pati stock.** Leave `SYNC_GROUPS` (`StockHealthTab`)
  and homerun-to's `PULL_GROUPS` as `["DS08"]`: adding HYDS01 there makes Bangalore Sync Now and the
  DC team's TO-tool pull fetch Pati stock, and needs a homerun-to deploy (spec §3.9 rules it out).
  Pati has its own Sync Now group `["HYDS01"]` in the Hyderabad view (stock only, never `sync-orders`;
  hidden until HYDS01 has synced once).
- **Deliberate for now:** Bangalore's Zero Sale list and Data Health read raw `invoiceData`, HYDS01
  rows included — same as `main`.
- **⚠ THE ENGINE FLIP HAPPENED 2026-12-29** (`params/hydGlobal.floorsOnly.HYDS01 = false`, set in the
  browser at 05:20 UTC; found 2027-01-02). The demand-freshness gate on the Hyderabad PO that was meant to
  come first was **never built** — build it, or confirm with the owner it is not needed. Since 2027-01-02
  the nightly engine run also computes Pati (same `runHydEngine`) for the digest only; nothing else reads it.
- ~~**Before the Engine flip:** a demand-freshness gate on the Hyderabad PO (none today; floors-only
  reads no demand).~~ ~~a Zoho "HYD Purchase" field~~ **done 2026-12-21 (#51)**: `cf_hyd_purchase` /
  `cf_hyd_move`, Bangalore's flags no longer reach Pati. Later: nightly Pati floors-sheet sync.
- **HYD_PURCHASE / HYD_MOVE follow-ups (#51, logged 2026-12-21, owner: "pick up later"):**
  1. **HYD_MOVE acts on nothing, by design** — Pati has no DC, so no DC→DS arc. If Hyderabad ever gets a
     DC, wire it like Bangalore's `Move` (`policyOf` topology rule) in the Hyderabad pass.
  2. **Checkout push (#46) sends Bangalore only.** `PARTNER_DS` excludes HYDS01 and the payload's
     `purchase`/`move` are Bangalore's. When Pati joins, send `hydPurchase`/`hydMove` for HYDS01 —
     never Bangalore's flags.
  3. **Digest has no Hyderabad block.** `catalogueSyncStatus.hydPolicy` carries `fromZoho` (the
     `cf_hyd_*` api_name detector), `no`, `changed`; the email reads only `policy.*`. Add a green line
     (needs a `nightly-digest` deploy). ⚠ The first real night (2026-12-21) shows ~4,600 `changed` —
     blank → value, not churn.
  4. **Zero Sale CSV** shows only Bangalore's flags, labelled plain `Purchase`/`Move`. Rename/extend
     to the four tags (not a frozen contract).
  5. **Rule asymmetry outside Purchase:** in Hyderabad a floor still beats **Supplier** and **Dead
     Stock**; in Bangalore both zero the SKU over a floor. Only Purchase was aligned (owner's ask).
     Decide whether to align these too.
  6. **First night's data:** 309 of 985 floored Pati SKUs were HYD_PURCHASE = OFF (≈₹12.9L Max) and go
     0/0 from the 2026-12-21 sync; the team is reviewing
     (`~/Downloads/HYD_floored_but_HYD_PURCHASE_OFF_2026-12-21.csv`). Fix = set ON in Zoho.
- Minors: Pati Sync Now shares Bangalore's cooldown (`uploadedAtPerDS`) · unfloored Supplier SKUs
  show 0/0 in Pati Stock Health · Pati floor parser: a duplicate header wins silently, SKUs not
  case-normalised.
- **Bangalore display bugs kept for byte-identity (fix on `main`):** Logic Tweaker's pincode "+N
  more" counts `Object.keys(missing)`, the wrong variable, not `cov.unmapped`; Tool Output's DS Level
  card says "15 columns" but writes 19, and the PO blurb says "DS01–DS06" (writes DC + DS01–DS08).
