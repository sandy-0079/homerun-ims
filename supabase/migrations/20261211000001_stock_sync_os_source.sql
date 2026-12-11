-- 2026-12-11: stock for DC + every Bangalore DS except DS05 now comes from the internal stock
-- tool (OS), via sync-stock (_shared/osStock.ts routes those branches). OS is one fast call per
-- location with no Zoho rate limit, so all eight go in ONE slot at :05 IST (:35 UTC).
-- DS05 and HYDS01 stay on Zoho in their own slots. stock-sync-3 and -4 are retired.
--
-- ROLLBACK (back to all-Zoho): redeploy sync-stock from before this change, then restore
--   stock-sync-1 ["DC","DS01"] :35 · -2 ["DS02","DS03"] :38 · -3 ["DS04","DS05"] :41 ·
--   -4 ["DS06","DS07"] :44 · -5 ["DS08","HYDS01"] :47  (UTC).
-- ⚠ THREE LISTS MIRROR THE CRON GROUPS (IMS StockHealthTab SYNC_GROUPS, homerun-to PULL_GROUPS):
--   left unchanged deliberately — their pairs still work, OS pairs just return in seconds.

select cron.unschedule(j) from unnest(array['stock-sync-1','stock-sync-2','stock-sync-3','stock-sync-4','stock-sync-5']) j
  where exists (select 1 from cron.job where jobname = j);

select cron.schedule('stock-sync-1', '35 * * * *', $$
  select net.http_post(
    url     := 'https://rgyupnrogkbugsadwlye.supabase.co/functions/v1/sync-stock',
    headers := '{"Authorization":"Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJneXVwbnJvZ2tidWdzYWR3bHllIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI3NzgzMzgsImV4cCI6MjA4ODM1NDMzOH0.sbZh8CbmW7hhpiUCg5OoS7hQzHaNqExkaAlACEqJ9sc","Content-Type":"application/json"}'::jsonb,
    body    := '{"branches":["DC","DS01","DS02","DS03","DS04","DS06","DS07","DS08"]}'::jsonb
  );
$$);

select cron.schedule('stock-sync-2', '38 * * * *', $$
  select net.http_post(
    url     := 'https://rgyupnrogkbugsadwlye.supabase.co/functions/v1/sync-stock',
    headers := '{"Authorization":"Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJneXVwbnJvZ2tidWdzYWR3bHllIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI3NzgzMzgsImV4cCI6MjA4ODM1NDMzOH0.sbZh8CbmW7hhpiUCg5OoS7hQzHaNqExkaAlACEqJ9sc","Content-Type":"application/json"}'::jsonb,
    body    := '{"branches":["DS05"]}'::jsonb
  );
$$);

select cron.schedule('stock-sync-5', '47 * * * *', $$
  select net.http_post(
    url     := 'https://rgyupnrogkbugsadwlye.supabase.co/functions/v1/sync-stock',
    headers := '{"Authorization":"Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJneXVwbnJvZ2tidWdzYWR3bHllIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI3NzgzMzgsImV4cCI6MjA4ODM1NDMzOH0.sbZh8CbmW7hhpiUCg5OoS7hQzHaNqExkaAlACEqJ9sc","Content-Type":"application/json"}'::jsonb,
    body    := '{"branches":["HYDS01"]}'::jsonb
  );
$$);
