-- 2026-12-15 IMS staff sign-in (design: docs/superpowers/specs/2026-12-15-ims-staff-signin-design.md;
-- pattern: owner's dashboard-auth-playbook, as on Sales & Margin).
--
-- 1. public.has_access(): the playbook's rule, word for word, so IMS and Margin read alike.
-- 2. The 2026-12-14 lockdown policies are re-pointed at it. Behaviour unchanged: signed-in, confirmed
--    @home-run.co only; anon still gets nothing. Done in this one transaction, so there is no open window.
-- 3. public.hook_staff_signup_only(): refuses to create accounts outside @home-run.co. INERT until the owner
--    switches it on (Authentication → Hooks → Before User Created). Project-wide: also covers the TO tool,
--    whose 12 accounts are all @home-run.co (verified 2026-12-14).
--
-- ROLLBACK:
--   do $$ declare t text; begin foreach t in array array['team_data','params','overrides'] loop
--     execute format('drop policy if exists "staff_only_%1$s" on public.%1$I', t);
--     execute format($f$create policy "staff_only_%1$s" on public.%1$I for all to authenticated
--       using ((auth.jwt() ->> 'email') ilike '%%@home-run.co') with check ((auth.jwt() ->> 'email') ilike '%%@home-run.co')$f$, t);
--   end loop; end $$;
--   (turn the hook off in the dashboard first; then optionally drop function public.hook_staff_signup_only(jsonb);)

create or replace function public.has_access() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(lower(split_part(auth.jwt() ->> 'email', '@', 2)) = 'home-run.co', false)
$$;
revoke all on function public.has_access() from public;
grant execute on function public.has_access() to authenticated, service_role;

do $$
declare t text;
begin
  foreach t in array array['team_data', 'params', 'overrides'] loop
    execute format('drop policy if exists "staff_only_%1$s" on public.%1$I', t);
    execute format($f$
      create policy "staff_only_%1$s" on public.%1$I
        for all to authenticated
        using (public.has_access())
        with check (public.has_access())
    $f$, t);
  end loop;
end $$;

create or replace function public.hook_staff_signup_only(event jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  parts text[] := string_to_array(lower(btrim(coalesce(event -> 'user' ->> 'email', ''))), '@');
begin
  if array_length(parts, 1) = 2 and parts[1] <> '' and parts[2] = 'home-run.co' then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object('error', jsonb_build_object(
    'message', 'Only @home-run.co email addresses can sign up.', 'http_code', 403));
end $$;
grant execute on function public.hook_staff_signup_only(jsonb) to supabase_auth_admin;
revoke execute on function public.hook_staff_signup_only(jsonb) from authenticated, anon, public;
