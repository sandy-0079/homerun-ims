# HYD_PURCHASE / HYD_MOVE — Hyderabad's own commercial-policy flags (design, 2026-12-21)

Short design (small change). Builds on §3.6 of `2026-11-10-hyderabad-hyds01-design.md`, which
anticipated a separate Zoho "HYD Purchase" field and isolated its effect in `hydPurchaseOf`.

## Why
Zoho's `Purchase` / `Move` fields hold **Bangalore's** decisions. Ops created two new item fields so
Hyderabad (HYDS01 Pati, no DC) can be decided separately, and the PO team wants to see all four
decisions in its downloads.

| Zoho label | api_name | options | city |
|---|---|---|---|
| Purchase | `cf_purchase_status` | ON / OFF | Bangalore (unchanged) |
| Move | `cf_move` | Yes / No | Bangalore (unchanged) |
| HYD_PURCHASE | `cf_hyd_purchase` | ON / OFF | Hyderabad (new) |
| HYD_MOVE | `cf_hyd_move` | Yes / No | Hyderabad (new) |

## Decided with the owner
1. **Same rules as Bangalore.** Blank = Yes; `no`/`off` = No; anything else = Yes and reported.
2. **HYD_PURCHASE = OFF beats a Hyderabad floor**, as Bangalore's Purchase=OFF beats its floor (it
   is a later pass). Pati → 0/0. This applies in floors-only mode too, so it can change Pati numbers
   on day one for any floored SKU ops set to OFF.
3. **HYD_MOVE is stored and shown, never acts.** Bangalore ignores Move wherever the DC→DS arc does
   not exist (`policyOf`, "topology outranks policy"); Hyderabad has no DC, so no arc anywhere.
   Copying the Bangalore rule literally would zero Pati entirely — the catastrophic direction.
4. **Both PO downloads carry all four tags, positions frozen:**
   - Bangalore `PO_Targets_…csv`: `… DS08 Max · BLR_Purchase · BLR_Move · HYD_Purchase · HYD_Move`
     (the first two are today's `Purchase`/`Move` renamed in place — no column moves).
   - Hyderabad `PO_Hyderabad_…csv`: `… HYDS01 Max · HYD_Purchase · HYD_Move · BLR_Purchase · BLR_Move`
     (today's `Purchase` renamed in place, three appended).

## Build
- **Storage:** two new keys on each `skuMaster` entry, `hydPurchase` / `hydMove` (normalised Yes/No).
  Bangalore's engine reads only `purchase`/`move`, so it cannot see them — inert for Bangalore by
  construction; proven with the existing snapshot → dump → diff harness (expect 0 cells).
- **`sync-catalogue`** (`_shared/catalogueMap.ts` + `_shared/skuPolicy.ts`): read the two new fields
  through the same `resolvePolicy` cascade (Zoho → stored → Yes), and count them in
  `catalogueSyncStatus.policy` (`fromZoho`, `no`, `unrecognised`, `changed`), which is the
  only way to tell a wrong api_name from "nobody set it". A test pins both api_names.
- **SKU Master CSV** (download + upload, Upload Data and Tool Output): append `HYD Purchase`,
  `HYD Move`. On upload, a file **without** those columns keeps the stored values rather than
  blanking them (the upload replaces entirely; an old file must not wipe Hyderabad's decisions).
  `scripts/dryrun-sku-master.mjs` mirrors the mapping.
- **Hyderabad pass** (`hydEngine.js`): order becomes Inactive → **HYD_PURCHASE=OFF (0/0, tag
  `Flag: HYD_PURCHASE=OFF`)** → floors-only / floor / engine. `hydPurchaseOf` reads `hydPurchase`
  instead of Bangalore's `purchase` — which also closes the §3.6 known gap (a Bangalore OFF stopping
  Pati). Supplier and Dead Stock keep today's Hyderabad rule (floor wins); out of scope.

## Not changing
Bangalore Min/Max, `toTargets`, the TO tool, the checkout push (`poTargetsPush.js`), Stock Health,
the nightly engine run. No new `runEngine` argument (flags ride on `skuMaster`, as Bangalore's do).

## Decided after review (2026-12-21)
- **The four tag columns are the plain Zoho flags in both files** (owner's pick). The Hyderabad file's
  old `Purchase` was IMS's effective decision; measured on live data, **2,498 of 3,483 rows change from
  `No` to `Yes`** in that column (408 inactive + 2,090 active with no floor while floors-only). Their
  Min/Max stays 0/0. Tell the Hyderabad PO sheet owner before shipping.
- Builder calls: Hyderabad counts live in their own `catalogueSyncStatus.hydPolicy` block, so the
  digest (which reads `policy.*` by name) and `nightly-digest` are untouched; an unrecognised value
  still joins `policy.unrecognised`, named `hydPurchase`/`hydMove`. The floors screen lists floored SKUs
  zeroed by HYD_PURCHASE=OFF (`report.hydPurchaseOffFloored`).

## Proof (live snapshot 2026-12-21 09:48 UTC, read-only)
- Bangalore engine, main vs branch: **0 of 31,347 cells**; with HYD_PURCHASE=OFF + HYD_MOVE=No on **all
  3,483 SKUs**: **0 of 31,347**, Inv Value ₹9.8645Cr / ₹12.1994Cr unchanged.
- Same stress: checkout push payload, `toTargets` and every PO CSV cell except the two HYD columns
  byte-identical.
- Pati, main vs branch on live floors (1,057 rows): **0 Min/Max and 0 tag changes**, ΣMax 7,426.
  The floors screen's "override" list drops 143 → 0 (those were Bangalore Purchase=OFF, which no longer
  reach Pati).

## Rollout (nothing to prod without explicit consent)
Branch → tests → inertness diff for Bangalore → owner OK (2026-12-21: frontend pushed without a local check, owner verifying in prod) →
deploy `sync-catalogue` → push frontend. Tell the PO team the header renames on that day (positions
unchanged). Rollback: revert the frontend commit; redeploy the previous `sync-catalogue` (the extra
keys left in `skuMaster` are read by nothing).
