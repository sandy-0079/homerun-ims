-- 2026-12-14 lockdown: nobody outside HomeRun can read or write IMS data.
--
-- team_data, params, overrides become readable/writable ONLY by a signed-in user
-- whose (confirmed) email ends in @home-run.co — the TO tool's existing accounts.
-- The anon (logged-out) role gets nothing.
--
-- Unaffected by design:
--   * every edge function (sync-stock/orders/invoices/catalogue/sku-floors,
--     create-to, nightly-digest) — they use the service_role key, which bypasses RLS;
--   * pg_cron jobs — they only POST to those functions (anon JWT is still valid for
--     invoking a function) or run SQL as the table owner;
--   * api/run-engine.js — switched to SUPABASE_SERVICE_ROLE_KEY in the same change.
--     ⚠ That Vercel env var + deploy MUST be live before this migration is applied.
--
-- Why a domain check and not just `to authenticated`: sign-ups are open
-- (disable_signup=false), so anyone could create and confirm an account with their
-- own email. They cannot confirm an @home-run.co address they don't own.
--
-- ROLLBACK (seconds; restores the previous open behaviour):
--   do $$ declare t text; begin
--     foreach t in array array['team_data','params','overrides'] loop
--       execute format('create policy "rollback_open_%1$s" on public.%1$I for all to anon, authenticated using (true) with check (true)', t);
--     end loop; end $$;

do $$
declare
  t text;
  p record;
begin
  foreach t in array array['team_data', 'params', 'overrides'] loop
    -- Drop whatever policies exist today (names were created in the dashboard and
    -- are not in migrations), so no permissive anon policy survives alongside ours.
    for p in select policyname from pg_policies where schemaname = 'public' and tablename = t loop
      execute format('drop policy %I on public.%I', p.policyname, t);
    end loop;

    execute format('alter table public.%I enable row level security', t);

    execute format($f$
      create policy "staff_only_%1$s" on public.%1$I
        for all to authenticated
        using      ((auth.jwt() ->> 'email') ilike '%%@home-run.co')
        with check ((auth.jwt() ->> 'email') ilike '%%@home-run.co')
    $f$, t);
  end loop;
end $$;
