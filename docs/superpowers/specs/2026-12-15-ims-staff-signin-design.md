# IMS staff sign-in (self-serve passwords) — design

**Date:** 2026-12-15 · **Status:** awaiting owner approval
**Follows:** the emergency lockdown of 2026-12-14 (commit `8086ed2`, migration `20261214000001_lockdown_staff_only.sql`).
**Pattern:** the owner's playbook `~/Downloads/dashboard-auth-playbook.md`, reference implementation
`~/margin-dashboard-app` (`src/auth.tsx`, `src/SignIn.tsx`, `src/main.tsx`, migration `0040`).

## Intent

Anyone with a `@home-run.co` email can get into IMS on their own: first time via an emailed sign-in link, then they
set a password and sign in with email + password from then on. Nobody outside HomeRun can create an account or read
data. The admin side of IMS (the browser-checked admin password) stays exactly as it is. The TO tool stays exactly as
it is for the people who use it today.

## Goals / non-goals / anti-goals

- **Goals:** self-serve sign-in for all HomeRun staff; accounts outside `@home-run.co` cannot be created; sign-out;
  no new manual work per user.
- **Non-goals:** changing the admin password model; roles inside IMS; changing the TO tool's screens.
- **Anti-goals (a failure even if it works):** any existing TO user or cron stops working; a self-signed-up user can
  raise a Zoho TO; an email link lands on the wrong app.

## Constraints

- One Supabase project (`rgyupnrogkbugsadwlye`) is shared by IMS, the TO tool and the dormant `homerun-ims-v2`:
  same users, same Auth settings. Every Auth change is project-wide.
- Nothing pushed, deployed or applied without the owner's explicit OK; respect the 14:30 / 20:30 IST TO windows.
- Auth settings (SMTP, hook toggle, redirect URLs, rate limit) are changed **by the owner in the Supabase dashboard**,
  guided step by step. Claude does not read the keychain token.

## Approaches considered

1. **Port the playbook (chosen).** DB gate already live via RLS; add the sign-up hook, Brevo SMTP, and Margin's
   sign-in page. Proven on Sales & Margin; the owner already operates it.
2. Keep last night's password-only gate and create accounts by hand — no self-serve; owner becomes the help desk.
3. Vercel-level protection — does not protect the database (the anon key is public); rejected in the playbook §1.

## Design

### Layer A — database gate: already done, renamed for parity
RLS policies `staff_only_<table>` on `team_data`, `params`, `overrides` already allow only signed-in `@home-run.co`
users. IMS reads tables directly (no RPC layer), so RLS is the playbook's own answer for direct table reads (§4 step 3);
**no `db_pre_request` is added.** A migration swaps the inline `ilike` for a `public.has_access()` function written
exactly as the playbook's (`split_part` domain equality), so both projects use the same rule text. Behaviour unchanged.

### TO tool protection — the IMS-specific addition
`create-to` today accepts any signed-in user. Once sign-up is self-serve, that would include every HomeRun employee.
- The 12 current accounts get `app_metadata.to_access = true` (admin API, service key; `app_metadata` cannot be set by
  users themselves).
- `create-to` refuses a caller without it: HTTP 403 "This account doesn't have TO access — ask the IMS owner", checked
  right after the existing sign-in check, before anything touches Zoho.
- The TO tool's frontend is unchanged. A new IMS-only user can open it and look (owner decision 2026-12-15: view-only is
  fine), but cannot generate a TO.
- Granting TO access later = set the flag on that user (documented one-liner).
- `sync-stock` (the "Pull fresh stock" button) is not gated — it only refreshes stock, same as the hourly cron.

### Layer B — sign-up hook
`public.hook_staff_signup_only(event jsonb)` exactly as playbook §5, as a migration; owner switches it on in the
dashboard (Authentication → Hooks → Before User Created). Project-wide; all 12 existing accounts are `@home-run.co`,
verified 2026-12-14, so no one loses access.

### Auth settings (owner, in the dashboard)
- **Brevo SMTP** — same Brevo login + SMTP key as Sales & Margin; sender = the verified address; name `HomeRun IMS`.
  Rate limit raised to 60/hour.
- **Redirect URLs — append only:** `https://homerun-ims.vercel.app`, `https://homerun-ims.vercel.app/**`,
  `http://localhost:5173`, `http://localhost:5173/**`. **`site_url` is not changed** (the TO tool may rely on it).
- `password_min_length` 8; keep email confirmation on, anonymous sign-ins off.
- Known: emails land in Spam until DKIM for `home-run.co` (parked, same as Sales & Margin).

### Layer C — sign-in page
Port Margin's `auth.tsx` (AuthProvider/useAuth, `amr`-based `needsPassword`, `isStaffEmail`) and `SignIn.tsx` (Gate:
sign-in card → required "Set a password" → no-access → app; account menu with Sign out) to IMS as `.jsx`, replacing
`src/AuthGate.jsx`. Sign-out = `signOut()` then a full reload. Email links use `emailRedirectTo: window.location.origin`.
Where the account menu lives in IMS's header is the builder's call (a small "Signed in as … · Sign out" control).
Existing TO users already have passwords and sign in directly; anyone else uses the email link once.

## Rollout (each step reversible; none affects existing logins)

| # | Step | Owner of the action | Verify | Undo |
|---|---|---|---|---|
| 1 | Flag the 12 TO users | Claude (service key) | count = 12 | clear flag |
| 2 | Deploy `create-to` with the check, outside TO windows | Claude, after OK | unflagged token → 403; flagged token with an invalid body → 400 (auth passed, Zoho untouched) | redeploy previous version |
| 3 | `has_access()` + hook migration | Claude, after OK | rolled-back SQL cases of playbook §4 | migration rollback SQL |
| 4 | Turn on hook; SMTP; redirect URLs; rate limit | Owner, guided | outside address → 403, user count unchanged; staff recover email arrives | toggle off |
| 5 | Sign-in page on a branch, tested locally with the owner's inbox | Claude + owner | playbook §9 browser checklist | — |
| 6 | Deploy IMS | Claude, after OK | live sign-in; `auth.mfa_amr_claims` shows `otp` → `password` | revert commit |

## Left to the builder
Exact copy on the screens, placement of the account menu, and how the 12 users are flagged (script vs one-off command),
as long as no email or key is printed.
