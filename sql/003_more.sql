-- Replace the LD-level customer master in one step (admin only; RLS on lds applies)
create or replace function replace_lds(p jsonb) returns void language plpgsql security invoker set search_path=public as $$
begin
  if not is_admin() then raise exception 'admin only'; end if;
  delete from lds where true;
  insert into lds(ld, row) select e->>1, e from jsonb_array_elements(p) e;
end $$;
grant execute on function replace_lds(jsonb) to authenticated;

-- People may edit their own profile (photo, position, contact); role, team and code stay with Admin
create or replace function staff_guard() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if me_id() is null or is_admin() then return new; end if;
  if new.id <> old.id or new.role <> old.role or new.team is distinct from old.team or new.emp_code <> old.emp_code
     or new.uid is distinct from old.uid or (new.must_change and not old.must_change) or new.active <> old.active or new.n <> old.n then
    raise exception 'only Admin can change this';
  end if;
  new.updated_at := now(); return new;
end $$;
drop trigger if exists staff_guard on staff;
create trigger staff_guard before update on staff for each row execute function staff_guard();
drop policy if exists u_self on staff;
create policy u_self on staff for update to authenticated using (id = me_id()) with check (id = me_id());
