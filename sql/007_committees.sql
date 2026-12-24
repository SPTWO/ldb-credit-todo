-- Committees (ຄະນະ): each customer carries ຫົວໜ້າຄະນະ (data->>'head') and ຜູ້ປະສານງານ (data->>'coord').
-- A 'head' role may fully edit items of customers where they are head or coordinator;
-- items without a customer keep the old rule (same team label as the owner).
create or replace function can_edit_item(p items) returns boolean
  language plpgsql stable security definer set search_path=public as $$
declare r text := me_role(); m text := me_id(); o text; c jsonb;
begin
  if m is null then return false; end if;
  if r in ('admin','mgmt') then return true; end if;
  o := item_owner(p.asg, p.cust, p.own);
  if o = m then return true; end if;
  if p.data->'f'->>'by' = m then return true; end if;
  if r = 'head' then
    if p.cust is not null then
      select data into c from customers where id = p.cust;
      if c is not null and coalesce(c->>'head','') <> '' then
        return c->>'head' = m or c->>'coord' = m;
      end if;
    end if;
    if (select team from staff where id = o) = me_team() then return true; end if;
  end if;
  return false;
end $$;
