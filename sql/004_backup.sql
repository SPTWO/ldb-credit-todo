-- Daily snapshot inside the database (kept 14 days), so a mistaken bulk change can be undone.
-- This is in addition to the backup file Admin downloads from the app (keep that weekly, offline).
create extension if not exists pg_cron;
create schema if not exists backup;
revoke all on schema backup from public, anon, authenticated;
create table if not exists backup.snapshots (
  id bigserial primary key, at timestamptz not null default now(), data jsonb not null
);
create or replace function backup.take() returns void language sql security definer set search_path=public as $$
  insert into backup.snapshots(data) select jsonb_build_object(
    'items', (select coalesce(jsonb_agg(data order by id), '[]') from items),
    'customers', (select coalesce(jsonb_agg(data order by id), '[]') from customers),
    'lds', (select coalesce(jsonb_agg(row order by id), '[]') from lds),
    'staff', (select coalesce(jsonb_agg(jsonb_build_object('id',id,'emp_code',emp_code,'n',n,'team',team,'role',role,'active',active,'data',data) order by id), '[]') from staff),
    'workspaces', (select coalesce(jsonb_agg(data order by pos), '[]') from workspaces),
    'ann', (select coalesce(jsonb_agg(data order by id), '[]') from ann),
    'meta', (select coalesce(jsonb_object_agg(k, v), '{}') from meta));
  delete from backup.snapshots where at < now() - interval '14 days';
$$;
revoke execute on function backup.take() from public, anon, authenticated;
-- 23:00 Vientiane time = 16:00 UTC
select cron.unschedule(jobid) from cron.job where jobname = 'daily-snapshot';
select cron.schedule('daily-snapshot', '0 16 * * *', 'select backup.take()');
select backup.take();
