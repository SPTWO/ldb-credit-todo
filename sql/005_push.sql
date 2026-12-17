-- Background push notifications (Web Push).
-- The browser registers a subscription in push_subs; a trigger on notifs / ann asks the Edge Function "push"
-- to deliver it. A weekday 08:00 job sends a count of overdue / soon-due work. No customer names or amounts leave the DB.
create extension if not exists pg_net;

create table if not exists push_subs (
  endpoint text primary key,
  staff_id text not null,
  sub jsonb not null,
  prefs jsonb not null default '{}'::jsonb,
  ua text,
  created_at timestamptz not null default now()
);
create index if not exists push_subs_staff on push_subs(staff_id);
alter table push_subs enable row level security;
drop policy if exists own on push_subs;
create policy own on push_subs for all to authenticated
  using (staff_id = me_id()) with check (staff_id = me_id());
grant select, insert, update, delete on push_subs to authenticated;
-- the Edge Function reads subscriptions and staff names with the service role
grant select, delete on push_subs to service_role;
grant select on staff to service_role;

-- private settings (function URL and shared secret); not reachable through the API
create schema if not exists app_private;
revoke all on schema app_private from public, anon, authenticated;
create table if not exists app_private.cfg (k text primary key, v text not null);

create or replace function app_private.push_call(body jsonb) returns void
language plpgsql security definer set search_path=public as $$
declare u text; s text;
begin
  select v into u from app_private.cfg where k = 'push_url';
  select v into s from app_private.cfg where k = 'push_secret';
  if u is null or s is null then return; end if;
  perform net.http_post(url := u, body := body,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', s), timeout_milliseconds := 8000);
end $$;
revoke execute on function app_private.push_call(jsonb) from public, anon, authenticated;

create or replace function app_private.on_notif() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  if exists (select 1 from push_subs where staff_id = new.to_staff) then
    perform app_private.push_call(jsonb_build_object('type', 'notif', 'to', new.to_staff,
      'kind', new.data->>'kind', 'from', new.data->>'from', 'id', new.id));
  end if;
  return new;
end $$;
drop trigger if exists notifs_push on notifs;
create trigger notifs_push after insert on notifs for each row execute function app_private.on_notif();

create or replace function app_private.on_ann() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  perform app_private.push_call(jsonb_build_object('type', 'ann', 'from', new."by", 'to', new.data->>'to', 'id', new.id));
  return new;
end $$;
drop trigger if exists ann_push on ann;
create trigger ann_push after insert on ann for each row execute function app_private.on_ann();

-- weekday reminder: per person, how many open items are overdue / due within 3 days
create or replace function app_private.due_push() returns void
language plpgsql security definer set search_path=public as $$
declare today date := (now() at time zone 'Asia/Vientiane')::date; rows jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('to', o, 'od', od, 'soon', soon)), '[]') into rows from (
    select o, count(*) filter (where due < today) od, count(*) filter (where due between today and today + 3) soon
    from (select coalesce(i.asg, case when i.cust is not null then c.rm else i.own end) o, (i.data->>'due')::date due
          from items i left join customers c on c.id = i.cust
          where i.ws <> 6 and i.data->>'st' not in ('ສຳເລັດ', 'ຍົກເລີກ') and i.data->>'due' ~ '^\d{4}-\d{2}-\d{2}$') x
    where o in (select staff_id from push_subs) group by o) y where od + soon > 0;
  if jsonb_array_length(rows) > 0 then perform app_private.push_call(jsonb_build_object('type', 'due', 'rows', rows)); end if;
end $$;
revoke execute on function app_private.due_push() from public, anon, authenticated;
-- 08:00 Vientiane, Monday–Friday = 01:00 UTC
select cron.unschedule(jobid) from cron.job where jobname = 'due-push';
select cron.schedule('due-push', '0 1 * * 1-5', 'select app_private.due_push()');
