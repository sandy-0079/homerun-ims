-- Give the service role its own statement timeout: 60s instead of the inherited 8s.
--
-- WHY (2026-12-30). service_role has no timeout of its own, so Data API requests made
-- with the service key inherit the `authenticator` role's 8s (Supabase docs, "Timeouts").
-- sync-invoices publishes team_data/invoice_data in ONE upsert; that row is ~18 MB and
-- the write takes ~8s. On 2026-12-29 at 22:05:21 UTC it was cancelled
-- ("canceling statement due to statement timeout", 57014) and the morning's Min/Max ran
-- a day short. 12-28's write had just made it. 60s is ~7x headroom.
--
-- BLAST RADIUS: only requests authenticated with the service key (edge functions,
-- api/run-engine.js, operator scripts). Anything that succeeds today behaves
-- identically — a timeout only ever ends a statement early. Browser users
-- (`authenticated`, 8s) and `anon` (3s) are untouched.
--
-- ROLLBACK:
--   alter role service_role reset statement_timeout;
--   notify pgrst, 'reload config';

alter role service_role set statement_timeout = '60s';

-- PostgREST caches role settings; make it pick the new value up now.
notify pgrst, 'reload config';
