-- Accounts: staff sign in with their employee code. Each code maps to a sign-in address
-- that is never used for mail: <code>@staff.ldbtodo.example.com
create or replace function code_email(p_code text) returns text language sql immutable as
  $$ select regexp_replace(lower(trim(p_code)), '\s+', '.', 'g') || '@staff.ldbtodo.example.com' $$;

-- create (or reset) the sign-in for one staff row; temporary password, must change at first login
create or replace function _ensure_login(p_staff text, p_temp text) returns void
  language plpgsql security definer set search_path=public, auth, extensions as $$
declare s staff; u uuid; e text;
begin
  select * into s from staff where id = p_staff; if not found then raise exception 'staff not found'; end if;
  e := code_email(s.emp_code); u := s.uid;
  if u is null then select id into u from auth.users where email = e; end if;
  if u is null then
    u := gen_random_uuid();
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current, phone_change, phone_change_token, reauthentication_token)
    values ('00000000-0000-0000-0000-000000000000', u, 'authenticated', 'authenticated', e, crypt(p_temp, gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '', '', '', '', '');
    insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), u, u::text, jsonb_build_object('sub', u::text, 'email', e, 'email_verified', true), 'email', now(), now(), now());
  else
    update auth.users set email = e, encrypted_password = crypt(p_temp, gen_salt('bf')), updated_at = now() where id = u;
    update auth.identities set identity_data = identity_data || jsonb_build_object('email', e) where user_id = u and provider = 'email';
  end if;
  update staff set uid = u, must_change = true, updated_at = now() where id = p_staff;
end $$;
revoke execute on function _ensure_login(text, text) from public, anon, authenticated;

-- Admin: give someone a new temporary password (also used for a new staff member)
create or replace function admin_reset_login(p_staff text) returns void
  language plpgsql security definer set search_path=public as $$
begin
  if not is_admin() then raise exception 'admin only'; end if;
  perform _ensure_login(p_staff, '1234');
  insert into audit(by, data) values (me_id(), jsonb_build_object('act','ຕັ້ງລະຫັດຊົ່ວຄາວ','target',p_staff));
end $$;

-- Admin: change someone's employee code (keeps their password)
create or replace function admin_set_code(p_staff text, p_code text) returns void
  language plpgsql security definer set search_path=public, auth as $$
declare u uuid;
begin
  if not is_admin() then raise exception 'admin only'; end if;
  update staff set emp_code = trim(p_code), updated_at = now() where id = p_staff returning uid into u;
  if u is not null then
    update auth.users set email = code_email(p_code), updated_at = now() where id = u;
    update auth.identities set identity_data = identity_data || jsonb_build_object('email', code_email(p_code)) where user_id = u and provider='email';
  end if;
end $$;

-- After the person sets their own password at first login
create or replace function pw_changed() returns void language sql security definer set search_path=public as
  $$ update staff set must_change = false where uid = auth.uid() $$;

grant execute on function admin_reset_login(text), admin_set_code(text,text), pw_changed(), code_email(text) to authenticated;
grant execute on function code_email(text) to anon;
