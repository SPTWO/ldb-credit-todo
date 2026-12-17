-- LDB credit To-Do-List: tables, roles and access rules (RLS).
-- Customer data lives only in these tables, never in the repository.
create extension if not exists pgcrypto with schema extensions;

-- ---------- tables ----------
create table if not exists staff (
  id text primary key,                 -- short staff id used across the app (e.g. 'sp')
  emp_code text unique not null,       -- what the person types on the login page
  n text not null,                     -- display name
  team text,
  role text not null default 'staff' check (role in ('admin','dir','mgmt','head','staff')),
  uid uuid unique references auth.users(id) on delete set null,
  must_change boolean not null default true,
  active boolean not null default true,
  data jsonb not null default '{}'::jsonb, -- photo etc.
  updated_at timestamptz not null default now()
);
create table if not exists customers (
  id text primary key, rm text, data jsonb not null,
  ver int not null default 1, updated_at timestamptz not null default now(), updated_by text
);
create table if not exists lds (id bigserial primary key, ld text, row jsonb not null);
create index if not exists lds_ld on lds(ld);
create table if not exists items (
  id bigint primary key, ws int not null, cust text, own text, asg text, data jsonb not null,
  ver int not null default 1, updated_at timestamptz not null default now(), updated_by text
);
create index if not exists items_ws on items(ws);
create table if not exists workspaces (id int primary key, pos int not null default 0, data jsonb not null);
create table if not exists audit (id bigserial primary key, at timestamptz not null default now(), by text, data jsonb not null);
create table if not exists moves (id bigserial primary key, at timestamptz not null default now(), by text, data jsonb not null);
create table if not exists bin (id bigint primary key, at timestamptz not null default now(), data jsonb not null);
create table if not exists ann (id bigint primary key, by text, data jsonb not null);
create table if not exists ann_reads (ann_id bigint references ann(id) on delete cascade, staff_id text, primary key(ann_id, staff_id));
create table if not exists notifs (id bigint primary key, to_staff text not null, data jsonb not null, read boolean not null default false);
create index if not exists notifs_to on notifs(to_staff);
create table if not exists meta (k text primary key, v jsonb not null);

-- ---------- who is calling ----------
create or replace function me_id() returns text language sql stable security definer set search_path=public as
  $$ select id from staff where uid = auth.uid() and active $$;
create or replace function me_role() returns text language sql stable security definer set search_path=public as
  $$ select role from staff where uid = auth.uid() and active $$;
create or replace function me_team() returns text language sql stable security definer set search_path=public as
  $$ select team from staff where uid = auth.uid() and active $$;
create or replace function is_admin() returns boolean language sql stable as $$ select coalesce(me_role()='admin',false) $$;

-- owner of a work item = assignee override, else the customer's RM, else the creator
create or replace function item_owner(p_asg text, p_cust text, p_own text) returns text
  language sql stable security definer set search_path=public as
  $$ select coalesce(p_asg, (select rm from customers where id = p_cust), p_own) $$;

-- full edit rights on an item (same rule as the app's canEdit/canCancel)
create or replace function can_edit_item(p items) returns boolean
  language plpgsql stable security definer set search_path=public as $$
declare r text := me_role(); m text := me_id(); o text;
begin
  if m is null then return false; end if;
  if r in ('admin','mgmt') then return true; end if;
  o := item_owner(p.asg, p.cust, p.own);
  if o = m then return true; end if;
  if p.data->'f'->>'by' = m then return true; end if;
  if r = 'head' and (select team from staff where id = o) = me_team() then return true; end if;
  return false;
end $$;

-- ---------- item update guard ----------
-- people without full edit rights (leaders commenting on someone else's item) may only append
-- history entries written by themselves; every other field must stay the same.
create or replace function items_guard() returns trigger language plpgsql security definer set search_path=public as $$
declare m text := me_id(); n int; o int;
begin
  if m is null then
    if current_user in ('postgres','supabase_admin','service_role') then return new; end if;
    raise exception 'not signed in';
  end if;
  if tg_op = 'UPDATE' then
    if not can_edit_item(old) then
      if (new.data - 'hist') is distinct from (old.data - 'hist') or new.ws <> old.ws
         or new.cust is distinct from old.cust or new.own is distinct from old.own or new.asg is distinct from old.asg then
        raise exception 'no permission to change this item';
      end if;
      n := jsonb_array_length(coalesce(new.data->'hist','[]')); o := jsonb_array_length(coalesce(old.data->'hist','[]'));
      if n < o or exists (select 1 from jsonb_array_elements(old.data->'hist') e where not (new.data->'hist') @> jsonb_build_array(e)) then
        raise exception 'history can only grow';
      end if;
      if exists (select 1 from jsonb_array_elements(new.data->'hist') e
                 where not (old.data->'hist') @> jsonb_build_array(e) and e->>'by' is distinct from m) then
        raise exception 'new history entries must be your own';
      end if;
    end if;
    new.ver := old.ver + 1;
  end if;
  new.updated_at := now(); new.updated_by := m;
  return new;
end $$;
drop trigger if exists items_guard on items;
create trigger items_guard before insert or update on items for each row execute function items_guard();

create or replace function touch_ver() returns trigger language plpgsql as $$
begin if tg_op='UPDATE' then new.ver := old.ver + 1; end if; new.updated_at := now(); new.updated_by := me_id(); return new; end $$;
drop trigger if exists customers_ver on customers;
create trigger customers_ver before insert or update on customers for each row execute function touch_ver();

-- ---------- row level security ----------
alter table staff enable row level security;  alter table customers enable row level security;
alter table lds enable row level security;    alter table items enable row level security;
alter table workspaces enable row level security; alter table audit enable row level security;
alter table moves enable row level security;  alter table bin enable row level security;
alter table ann enable row level security;    alter table ann_reads enable row level security;
alter table notifs enable row level security; alter table meta enable row level security;

do $$ declare t text; p record; begin
  for p in select policyname, tablename from pg_policies where schemaname='public' loop
    execute format('drop policy %I on %I', p.policyname, p.tablename); end loop;
end $$;

-- everyone signed in (and active) can read the shared work data: ວິຊາການ sees others read-only
create policy r on staff      for select to authenticated using (me_id() is not null);
create policy r on customers  for select to authenticated using (me_id() is not null);
create policy r on lds        for select to authenticated using (me_id() is not null);
create policy r on items      for select to authenticated using (me_id() is not null);
create policy r on workspaces for select to authenticated using (me_id() is not null);
create policy r on moves      for select to authenticated using (me_id() is not null);
create policy r on ann        for select to authenticated using (me_id() is not null);
create policy r on ann_reads  for select to authenticated using (me_id() is not null);
create policy r on meta       for select to authenticated using (me_id() is not null);
create policy r on audit      for select to authenticated using (me_role() in ('admin','mgmt','dir'));
create policy r on bin        for select to authenticated using (is_admin());
create policy r on notifs     for select to authenticated using (to_staff = me_id() or is_admin());

-- work items: anyone active may add (except ຄະນະ ຜອ); edits checked by the guard trigger; delete = admin only
create policy i on items for insert to authenticated with check (me_id() is not null and me_role() <> 'dir');
create policy u on items for update to authenticated using (me_id() is not null) with check (me_id() is not null);
create policy d on items for delete to authenticated using (is_admin());
-- customer master, LDs, workspaces, staff, settings: admin only
create policy w on customers  for all to authenticated using (is_admin()) with check (is_admin());
create policy w on lds        for all to authenticated using (is_admin()) with check (is_admin());
create policy w on workspaces for all to authenticated using (is_admin()) with check (is_admin());
create policy w on meta       for all to authenticated using (is_admin()) with check (is_admin());
create policy w on bin        for all to authenticated using (is_admin()) with check (is_admin());
create policy u on staff      for update to authenticated using (is_admin()) with check (is_admin());
create policy i on staff      for insert to authenticated with check (is_admin());
create policy d on staff      for delete to authenticated using (is_admin());
-- logs: append your own entries
create policy i on audit  for insert to authenticated with check (by = me_id());
create policy i on moves  for insert to authenticated with check (is_admin());
-- announcements: leaders post, author or admin deletes; everyone marks their own read
create policy i on ann for insert to authenticated with check (by = me_id() and me_role() in ('admin','dir','mgmt','head'));
create policy d on ann for delete to authenticated using (by = me_id() or is_admin());
create policy i on ann_reads for insert to authenticated with check (staff_id = me_id());
-- notifications: anyone signed in can notify someone; only the recipient marks read
create policy i on notifs for insert to authenticated with check (me_id() is not null);
create policy u on notifs for update to authenticated using (to_staff = me_id()) with check (to_staff = me_id());

-- nobody reaches anything without signing in
revoke all on all tables in schema public from anon;
revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated; -- RLS above decides row by row
grant usage, select on all sequences in schema public to authenticated;

-- ---------- live updates ----------
do $$ begin
  begin alter publication supabase_realtime add table items; exception when others then null; end;
  begin alter publication supabase_realtime add table notifs; exception when others then null; end;
  begin alter publication supabase_realtime add table ann; exception when others then null; end;
end $$;
