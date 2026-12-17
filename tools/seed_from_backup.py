"""Load a backup JSON (downloaded from the app) into a Supabase project.

usage: python3 tools/seed_from_backup.py <project-ref> <backup.json> [--replace]

Runs SQL through the Supabase Management API (api.supabase.com). The access token is
supplied by the environment's network proxy; it is never read or stored here.
The backup contains real customer data: keep it out of this repository.
"""
import json, sys, secrets, urllib.request

ref, path = sys.argv[1], sys.argv[2]
replace = '--replace' in sys.argv
API = f'https://api.supabase.com/v1/projects/{ref}/database/query'

def q(sql):
    req = urllib.request.Request(API, data=json.dumps({'query': sql}).encode(), method='POST',
                                 headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read() or b'null')

def lit(v):
    tag = 'j' + secrets.token_hex(4)
    return f'${tag}${json.dumps(v, ensure_ascii=False)}${tag}$'

def txt(v):
    return 'null' if v is None else lit(v) + '::jsonb #>> \'{}\''

def chunks(rows, n):
    for k in range(0, len(rows), n):
        yield rows[k:k + n]

d = json.load(open(path, encoding='utf8'))
if replace:
    q('truncate items, customers, lds, audit, moves, bin, ann_reads, ann, notifs restart identity cascade')

heads = {'al'}  # from the backup; adjust roles later in Settings
for s in d['staff']:
    role = s.get('role') or ('head' if s['id'] in heads else 'staff')
    q(f"""insert into staff(id, emp_code, n, team, role, data) values
      ({txt(s['id'])}, {txt(s['id'])}, {txt(s['n'])}, {txt(s.get('team'))}, {txt(role)},
       {lit({k: v for k, v in s.items() if k not in ('id', 'n', 'team', 'role')})}::jsonb)
      on conflict (id) do update set n = excluded.n, team = excluded.team""")
q("""insert into staff(id, emp_code, n, role) values ('adm', 'admin', 'Admin', 'admin') on conflict (id) do nothing""")

for part in chunks(d['cust'], 100):
    vals = ','.join(f"({txt(c['id'])}, {txt(c.get('rm'))}, {lit(c)}::jsonb)" for c in part)
    q(f'insert into customers(id, rm, data) values {vals} on conflict (id) do update set rm = excluded.rm, data = excluded.data')

q('truncate lds')
for part in chunks(d['lds'], 150):
    vals = ','.join(f"({txt(r[1])}, {lit(r)}::jsonb)" for r in part)
    q(f'insert into lds(ld, row) values {vals}')

for part in chunks(d['items'], 120):
    vals = ','.join(f"({i['id']}, {i['ws']}, {txt(i.get('cust'))}, {txt(i.get('own'))}, {txt(i.get('asg'))}, {lit(i)}::jsonb)"
                    for i in part)
    q(f'insert into items(id, ws, cust, own, asg, data) values {vals} on conflict (id) do update set '
      'ws = excluded.ws, cust = excluded.cust, own = excluded.own, asg = excluded.asg, data = excluded.data')

for a in d.get('audit', []):
    q(f"insert into audit(by, data) values ({txt(a.get('by'))}, {lit(a)}::jsonb)")
for m in d.get('moves', []):
    q(f"insert into moves(by, data) values ({txt(m.get('by'))}, {lit(m)}::jsonb)")

print(q("""select (select count(*) from staff) staff, (select count(*) from customers) cust,
  (select count(*) from lds) lds, (select count(*) from items) items, (select count(*) from audit) audit"""))
