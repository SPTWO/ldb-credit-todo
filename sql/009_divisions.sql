-- 009 Divisions: Corporate and SME in one system.
-- Every staff member belongs to one division (corp / sme). A customer belongs to the division of its
-- responsible person (rm); a work item to the division of its customer (or of its owner when it has no
-- customer); an LDS row to the division of the matching customer (worked out by the Admin's app on save).
-- People marked both_div (and Admins) can read both divisions; everyone else reads only their own.

alter table staff      add column if not exists div text not null default 'corp' check (div in ('corp','sme'));
alter table staff      add column if not exists both_div boolean not null default false;
alter table customers  add column if not exists div text not null default 'corp' check (div in ('corp','sme'));
alter table items      add column if not exists div text not null default 'corp' check (div in ('corp','sme'));
alter table lds        add column if not exists div text not null default 'corp' check (div in ('corp','sme'));
alter table cust_plans add column if not exists div text not null default 'corp' check (div in ('corp','sme'));
alter table moves      add column if not exists div text not null default 'corp' check (div in ('corp','sme'));
create index if not exists items_div_idx on items(div);
create index if not exists customers_div_idx on customers(div);

create or replace function me_div() returns text language sql stable security definer set search_path=public as
  $$ select div from staff where uid = auth.uid() and active $$;
create or replace function me_both() returns boolean language sql stable security definer set search_path=public as
  $$ select coalesce((select both_div or role = 'admin' from staff where uid = auth.uid() and active), false) $$;
create or replace function staff_div(p text) returns text language sql stable security definer set search_path=public as
  $$ select div from staff where id = p $$;
grant execute on function me_div(), me_both() to authenticated;
revoke execute on function staff_div(text) from public, anon;
grant execute on function staff_div(text) to authenticated;

-- division follows the responsible person
create or replace function customers_div() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.rm is not null then new.div := coalesce(staff_div(new.rm), new.div, 'corp'); end if;
  return new;
end $$;
drop trigger if exists customers_div on customers;
create trigger customers_div before insert or update on customers for each row execute function customers_div();

create or replace function customers_div_after() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.div is distinct from old.div then
    update items set div = new.div where cust = new.id and div is distinct from new.div;
    update cust_plans set div = new.div where cust in (new.data->>'n', new.data->>'grp') and div is distinct from new.div;
  end if;
  return null;
end $$;
drop trigger if exists customers_div_after on customers;
create trigger customers_div_after after update on customers for each row execute function customers_div_after();

create or replace function items_div() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.cust is not null then new.div := coalesce((select div from customers where id = new.cust), new.div);
  else new.div := coalesce(staff_div(coalesce(new.asg, new.own)), new.div); end if;
  return new;
end $$;
drop trigger if exists items_div on items;   -- fires before items_guard (alphabetical)
create trigger items_div before insert or update of cust, asg, own, div on items for each row execute function items_div();

create or replace function staff_div_after() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.div is distinct from old.div then
    update customers set div = new.div where rm = new.id;
    update items set div = new.div where cust is null and coalesce(asg, own) = new.id;
  end if;
  return null;
end $$;
drop trigger if exists staff_div_after on staff;
create trigger staff_div_after after update of div on staff for each row execute function staff_div_after();

-- only an Admin can change division or the see-both mark
create or replace function staff_guard() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if me_id() is null or is_admin() then return new; end if;
  if new.id <> old.id or new.role <> old.role or new.team is distinct from old.team or new.emp_code <> old.emp_code
     or new.uid is distinct from old.uid or (new.must_change and not old.must_change) or new.active <> old.active or new.n <> old.n
     or new.div <> old.div or new.both_div <> old.both_div then
    raise exception 'only Admin can change this';
  end if;
  new.updated_at := now(); return new;
end $$;

-- LDS: the Admin's app sends the division of each row (d, same order as p); without d, a row keeps the
-- division its LD number had before (so an older app version cannot move rows between divisions)
drop function if exists replace_lds(jsonb);
create or replace function replace_lds(p jsonb, d jsonb default null) returns void language plpgsql security invoker set search_path=public as $$
declare pv jsonb;
begin
  if not is_admin() then raise exception 'admin only'; end if;
  select coalesce(jsonb_object_agg(ld, div), '{}'::jsonb) into pv from lds where ld is not null;
  delete from lds where true;
  insert into lds(ld, row, div)
    select e->>1, e, coalesce(nullif(d->>(k - 1)::int, ''), pv->>(e->>1), 'corp')
    from jsonb_array_elements(p) with ordinality as t(e, k);
end $$;
grant execute on function replace_lds(jsonb, jsonb) to authenticated;

-- follow-up plans take the division of the customer group they belong to
create or replace function set_plan(p_key text, p_st text, p_tx text, p_next date) returns jsonb
  language plpgsql security definer set search_path=public as $$
declare e jsonb; old jsonb; d jsonb; dv text;
begin
  if not can_plan(p_key) then raise exception 'not allowed'; end if;
  if p_st not in ('1','2','3') then raise exception 'bad status'; end if;
  select c.div into dv from customers c where c.data->>'n' = p_key or c.data->>'grp' = p_key
    or exists (select 1 from lds l where l.row->>0 = c.data->>'n' and l.row->>14 = p_key) limit 1;
  e := jsonb_build_object('st', p_st, 'tx', left(coalesce(p_tx,''), 8000), 'next', p_next, 'by', me_id(), 'at', now());
  select data into old from cust_plans where cust = p_key for update;
  d := e || jsonb_build_object('h', coalesce(old->'h', '[]'::jsonb) || jsonb_build_array(e));
  insert into cust_plans (cust, data, updated_at, div) values (p_key, d, now(), coalesce(dv, me_div(), 'corp'))
    on conflict (cust) do update set data = excluded.data, updated_at = now(), div = excluded.div;
  insert into audit(by, data) values (me_id(), jsonb_build_object('t', now(), 'by', me_id(), 'act', 'ແນວທາງການຕິດຕາມ', 'target', p_key));
  return d;
end $$;

-- who can read what: own division, or both for see-both people and Admins
drop policy if exists r on customers;
create policy r on customers for select to authenticated using (me_id() is not null and (div = (select me_div()) or (select me_both())));
drop policy if exists r on items;
create policy r on items for select to authenticated using (me_id() is not null and (div = (select me_div()) or (select me_both())));
drop policy if exists u on items;
create policy u on items for update to authenticated
  using (me_id() is not null and (div = (select me_div()) or (select me_both())))
  with check (me_id() is not null and (div = (select me_div()) or (select me_both())));
drop policy if exists i on items;
create policy i on items for insert to authenticated
  with check (me_id() is not null and me_role() <> 'dir' and (div = (select me_div()) or (select me_both())));
drop policy if exists r on lds;
create policy r on lds for select to authenticated using (me_id() is not null and (div = (select me_div()) or (select me_both())));
drop policy if exists r on cust_plans;
create policy r on cust_plans for select to authenticated using (me_id() is not null and (div = (select me_div()) or (select me_both())));
drop policy if exists r on moves;
create policy r on moves for select to authenticated using (me_id() is not null and (div = (select me_div()) or (select me_both())));

-- customer moves take the division of the person the customer moved to
create or replace function moves_div() returns trigger language plpgsql security definer set search_path=public as $$
begin new.div := coalesce(staff_div(new.data->>'to'), staff_div(new.data->>'from'), new.div); return new; end $$;
drop trigger if exists moves_div on moves;
create trigger moves_div before insert on moves for each row execute function moves_div();
update moves m set div = coalesce(staff_div(m.data->>'to'), 'corp');

-- staff: people see their own division, plus the see-both people and Admins (they can comment on any work)
drop policy if exists r on staff;
create policy r on staff for select to authenticated using (me_id() is not null and
  (div = (select me_div()) or both_div or role = 'admin' or id = (select me_id()) or (select me_both())));

-- change log: managers see entries written by people of their own division
drop policy if exists r on audit;
create policy r on audit for select to authenticated using (me_role() = any (array['admin','mgmt','dir'])
  and ((select me_both()) or staff_div(by) = (select me_div())));

-- the see-both people
update staff set both_div = true where id in ('h04','h02','h13','h03','o44','o48','adm');
