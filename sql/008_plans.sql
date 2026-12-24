-- Follow-up plan per customer (ແນວທາງການຕິດຕາມ). Kept apart from customers so an Admin's
-- customer save never overwrites it. Every save is appended to the history (h); nothing is removed.
create table if not exists cust_plans (
  cust text primary key,
  data jsonb not null default '{}'::jsonb,   -- {st, tx, next, by, at, h:[{st,tx,next,by,at}, ...]}
  updated_at timestamptz not null default now()
);
alter table cust_plans enable row level security;
drop policy if exists r on cust_plans;
create policy r on cust_plans for select to authenticated using (me_id() is not null);
-- no write policy: changes go through set_plan() only

-- who may write: Admin, or the customer's responsible person, committee head or coordinator
create or replace function can_plan(p_cust text) returns boolean language sql stable security definer set search_path=public as $$
  select is_admin() or exists (select 1 from customers c where c.id = p_cust
    and me_id() in (c.rm, c.data->>'rm', c.data->>'head', c.data->>'coord'))
$$;

create or replace function set_plan(p_cust text, p_st text, p_tx text, p_next date) returns jsonb
  language plpgsql security definer set search_path=public as $$
declare e jsonb; old jsonb; d jsonb;
begin
  if not can_plan(p_cust) then raise exception 'not allowed'; end if;
  if p_st not in ('1','2','3') then raise exception 'bad status'; end if;
  e := jsonb_build_object('st', p_st, 'tx', left(coalesce(p_tx,''), 8000), 'next', p_next, 'by', me_id(), 'at', now());
  select data into old from cust_plans where cust = p_cust for update;
  d := e || jsonb_build_object('h', coalesce(old->'h', '[]'::jsonb) || jsonb_build_array(e));
  insert into cust_plans (cust, data, updated_at) values (p_cust, d, now())
    on conflict (cust) do update set data = excluded.data, updated_at = now();
  insert into audit(by, data) values (me_id(), jsonb_build_object('t', now(), 'by', me_id(), 'act', 'ແນວທາງການຕິດຕາມ', 'target', p_cust));
  return d;
end $$;

revoke execute on function set_plan(text,text,text,date), can_plan(text) from public, anon;
grant execute on function set_plan(text,text,text,date), can_plan(text) to authenticated;
grant select on cust_plans to authenticated;
do $$ begin
  begin alter publication supabase_realtime add table cust_plans; exception when others then null; end;
end $$;
