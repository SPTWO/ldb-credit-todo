// Edge Function "push": delivers Web Push messages for the To-Do-List app.
// Called by database triggers (header x-push-secret) or by a signed-in user for a test (Authorization: Bearer <jwt>).
// Messages never carry customer names, amounts or item text: only who/what kind, and counts.
import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2.49.1';

const env = (k: string) => Deno.env.get(k) ?? '';
const APP_URL = env('APP_URL');
webpush.setVapidDetails(APP_URL || 'https://example.com', env('VAPID_PUBLIC'), env('VAPID_PRIVATE'));
const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });

const NK: Record<string, string> = {
  m: 'ກ່າວເຖິງທ່ານ', c: 'ຄອມເມັ້ນລາຍການຂອງທ່ານ', r: 'ຕອບຄອມເມັ້ນທີ່ທ່ານຂຽນ',
  d: 'ມອບທິດຊີ້ນຳໃຫ້ທ່ານ', du: 'ອັບເດດທິດຊີ້ນຳທີ່ທ່ານມອບ', dd: 'ສຳເລັດທິດຊີ້ນຳທີ່ທ່ານມອບ',
};
const prefKey = (kind: string) => (kind === 'm' ? 'm' : kind === 'c' || kind === 'r' ? 'c' : 'a');
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

type Msg = { title: string; body: string; tag: string };

async function sendTo(staff: string[], pref: string | null, msg: Msg) {
  if (!staff.length) return { sent: 0, gone: 0, failed: 0 };
  const { data: subs, error } = await db.from('push_subs').select('endpoint,sub,prefs').in('staff_id', staff);
  if (error) { console.log('subs read failed', error.message); return { sent: 0, gone: 0, failed: 0, error: 'db' } }
  let sent = 0, gone = 0, failed = 0;
  const payload = JSON.stringify({ ...msg, url: APP_URL });
  await Promise.all((subs ?? []).map(async (s) => {
    if (pref && s.prefs && s.prefs[pref] === 0) return;
    try {
      await webpush.sendNotification(s.sub, payload, { TTL: 86400 });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) { gone++; await db.from('push_subs').delete().eq('endpoint', s.endpoint); }
      else { failed++; console.log('push failed', code); }
    }
  }));
  return { sent, gone, failed };
}

const nameOf = async (id: string) => (await db.from('staff').select('n').eq('id', id).maybeSingle()).data?.n ?? 'ມີຄົນ';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  const body = await req.json().catch(() => ({}));

  // A signed-in user asking for a test message to their own devices
  if (body.type === 'test') {
    const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: u } = await db.auth.getUser(jwt);
    if (!u?.user) return json({ error: 'auth' }, 401);
    const { data: me } = await db.from('staff').select('id').eq('uid', u.user.id).eq('active', true).maybeSingle();
    if (!me) return json({ error: 'auth' }, 401);
    return json(await sendTo([me.id], null, { title: 'ທົດລອງແຈ້ງເຕືອນ', body: 'ການແຈ້ງເຕືອນເຮັດວຽກແລ້ວ', tag: 'todo-test' }));
  }

  if (!env('PUSH_SECRET') || req.headers.get('x-push-secret') !== env('PUSH_SECRET')) return json({ error: 'auth' }, 401);

  if (body.type === 'notif') {
    const who = body.from ? await nameOf(body.from) : 'ມີຄົນ';
    const what = NK[body.kind] ?? 'ສົ່ງຂໍ້ຄວາມຫາທ່ານ';
    return json(await sendTo([body.to], prefKey(body.kind), { title: `${who} ${what}`, body: 'ກົດເພື່ອເປີດລະບົບ', tag: 'todo-n' + body.id }));
  }
  if (body.type === 'ann') {
    let q = db.from('staff').select('id').eq('active', true).neq('id', body.from ?? '');
    if (body.to && body.to !== 'all') q = q.eq('team', body.to);
    const { data: ppl } = await q;
    const who = body.from ? await nameOf(body.from) : '';
    return json(await sendTo((ppl ?? []).map((p) => p.id), 'ann',
      { title: 'ແຈ້ງການໃໝ່ທີ່ຕ້ອງຮັບຊາບ', body: who ? `ຈາກ ${who} · ກົດເພື່ອເປີດອ່ານ` : 'ກົດເພື່ອເປີດອ່ານ', tag: 'todo-a' + body.id }));
  }
  if (body.type === 'due') {
    let tot = { sent: 0, gone: 0, failed: 0 };
    for (const r of body.rows ?? []) {
      const parts = [r.od ? `ເກີນກຳນົດ ${r.od} ວຽກ` : '', r.soon ? `ຈະຄົບກຳນົດໃນ 3 ວັນ ${r.soon} ວຽກ` : ''].filter(Boolean);
      const x = await sendTo([r.to], 'due', { title: 'ວຽກໃກ້ຄົບກຳນົດ', body: parts.join(' · '), tag: 'todo-due' });
      tot = { sent: tot.sent + x.sent, gone: tot.gone + x.gone, failed: tot.failed + x.failed };
    }
    return json(tot);
  }
  return json({ error: 'type' }, 400);
});
