-- Keep-alive: a harmless public function the scheduled GitHub workflow calls every 3 days,
-- so the free Supabase project is not paused for inactivity. Returns no data.
create or replace function public.ping() returns int language sql stable as $$ select 1 $$;
revoke all on function public.ping() from public;
grant execute on function public.ping() to anon, authenticated;
