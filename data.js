// Connects the app to Supabase: sign-in, loading after sign-in, saving changes, live updates.
// The page itself holds no customer or staff data; everything comes from the database
// after a successful sign-in, and Row Level Security decides what each person can read or change.
(function () {
  const CFG = window.APP_CFG;
  const sb = supabase.createClient(CFG.url, CFG.key, { auth: { persistSession: true, autoRefreshToken: true } });
  const J = v => JSON.stringify(v);
  const clone = v => JSON.parse(JSON.stringify(v));
  const SNAP = { items: new Map(), ver: new Map(), cust: new Map(), cver: new Map(), staff: new Map(), ws: null, bin: new Map(),
    ann: new Map(), reads: new Set(), notifs: new Map(), lds: '', ldsv: '' };
  const SEEN = new WeakSet(); // audit / move entries already stored
  let me0 = null, started = false, busy = false, again = false, chan = null;

  const LAO_ERR = m => /Invalid login/i.test(m) ? 'ລະຫັດພະນັກງານ ຫຼື ລະຫັດຜ່ານບໍ່ຖືກຕ້ອງ'
    : /rate|too many/i.test(m) ? 'ລອງຫຼາຍຄັ້ງເກີນໄປ ກະລຸນາລໍຖ້າ 5 ນາທີ ແລ້ວລອງໃໝ່'
    : /fetch|network/i.test(m) ? 'ເຊື່ອມຕໍ່ລະບົບບໍ່ໄດ້ ກະລຸນາກວດອິນເຕີເນັດ' : m;
  const email = code => String(code).trim().toLowerCase().replace(/\s+/g, '.') + '@staff.ldbtodo.example.com'; // spaces in a username become dots

  async function myStaff() {
    const { data: { user } } = await sb.auth.getUser();
    if (!user) return null;
    const { data, error } = await sb.from('staff').select('id,must_change,active').eq('uid', user.id).maybeSingle();
    if (error) throw error;
    return data;
  }

  async function all(table, cols = '*', order = 'id') {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from(table).select(cols).order(order).range(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) return out;
    }
  }
  const fill = (arr, rows) => { arr.length = 0; rows.forEach(r => arr.push(r)); };

  const staffObj = r => ({ ...(r.data || {}), id: r.id, n: r.n, team: r.team, role: r.role, code: r.emp_code, div: r.div || 'corp', both: !!r.both_div });
  const staffRow = s => { const { id, n, team, role, code, div, both, ...data } = s; return { id, n, team: team || null, role: role || 'staff', div: div === 'sme' ? 'sme' : 'corp', both_div: !!both, data }; };
  const itemRow = i => ({ id: i.id, ws: i.ws, cust: i.cust ?? null, own: i.own ?? null, asg: i.asg ?? null, data: i });

  async function load() {
    const [staff, cust, lds, items, ws, ann, reads, notifs, meta, plans] = await Promise.all([
      all('staff', 'id,emp_code,n,team,role,active,div,both_div,data'), all('customers', 'id,ver,div,data'), all('lds', 'id,row,div'),
      all('items', 'id,ver,data'), all('workspaces', 'id,pos,data', 'pos'), all('ann', 'id,data'),
      all('ann_reads', 'ann_id,staff_id', 'ann_id'), all('notifs', 'id,data,read'), all('meta', 'k,v', 'k'),
      all('cust_plans', 'cust,data', 'cust').catch(() => [])]);
    fill(STAFF, staff.filter(r => r.id !== ADMIN.id && r.active !== false).map(staffObj));
    fill(OLDSTAFF, staff.filter(r => r.id !== ADMIN.id && r.active === false).map(staffObj));
    STAFF.forEach(s => SNAP.staff.set(s.id, J(s)));
    fill(CUST, cust.map(r => r.data)); cust.forEach(r => { SNAP.cust.set(r.id, J(r.data)); SNAP.cver.set(r.id, r.ver) });
    Object.keys(CDV).forEach(k => delete CDV[k]); cust.forEach(r => CDV[r.id] = r.div || 'corp');
    Object.keys(LDV).forEach(k => delete LDV[k]); lds.forEach(r => { if (r.row && r.row[1] != null) LDV[r.row[1]] = r.div || 'corp' });
    rebuildTeams();
    Object.keys(PLANS).forEach(k => delete PLANS[k]); (plans || []).forEach(r => PLANS[r.cust] = r.data);
    fill(LDS, lds.map(r => r.row)); SNAP.lds = J(LDS); if (typeof applyGrp === 'function') { applyGrp(); }
    Object.keys(LDX).forEach(k => delete LDX[k]); LDS.forEach(r => LDX[r[1]] = r);
    fill(ITEMS, items.map(r => r.data)); items.forEach(r => { SNAP.items.set(r.id, J(r.data)); SNAP.ver.set(r.id, r.ver) });
    if (ws.length) fill(WS, ws.map(r => r.data));
    SNAP.ws = J(WS);
    const rd = {}; reads.forEach(r => (rd[r.ann_id] ??= []).push(r.staff_id));
    fill(ANN, ann.map(r => ({ ...r.data, id: r.id, reads: new Set(rd[r.id] || []) })));
    ANN.forEach(a => { SNAP.ann.set(a.id, J({ ...a, reads: undefined })); a.reads.forEach(x => SNAP.reads.add(a.id + '|' + x)) });
    fill(NOTIFS, notifs.map(r => ({ ...r.data, id: r.id, read: r.read })));
    NOTIFS.sort((a, b) => b.id - a.id); NOTIFS.forEach(n => SNAP.notifs.set(n.id, J(n)));
    const mv = meta.find(m => m.k === 'ldsv'); if (mv) Object.assign(LDSV, mv.v); SNAP.ldsv = J(LDSV);
    const lk = meta.find(m => m.k === 'ldlink'); Object.keys(LDLINK).forEach(k => delete LDLINK[k]); if (lk) Object.assign(LDLINK, lk.v); SNAP.ldlink = J(LDLINK);
    const fx = meta.find(m => m.k === 'fx'); if (fx && fx.v) { Object.assign(FX, fx.v.r || {}); FXI.d = fx.v.d || ''; FXI.by = fx.v.by || '' } SNAP.fx = J({ FX, FXI });
    const gl = meta.find(m => m.k === 'golive'); GOLIVE.d = (gl && gl.v && gl.v.d) || '';
    AUDIT.length = 0; MOVES.length = 0; BIN.length = 0;
    if (['admin', 'mgmt', 'dir'].includes((USER(me) || {}).role)) {
      const { data } = await sb.from('audit').select('data').order('id', { ascending: false }).limit(500);
      (data || []).forEach(r => { AUDIT.push(r.data); SEEN.add(r.data) });
    }
    const { data: mvs } = await sb.from('moves').select('data').order('id', { ascending: false }).limit(500);
    (mvs || []).forEach(r => { MOVES.push(r.data); SEEN.add(r.data) });
    if (isAdmin()) {
      const { data } = await sb.from('bin').select('id,data').order('at', { ascending: false });
      (data || []).forEach(r => { BIN.push(r.data); SNAP.bin.set(r.id, 1) });
    }
  }

  // ---------- saving: compare with what the database last had, write only what changed ----------
  const fail = (what, e) => { console.error(what, e); try { logErr(`${what}: ${e.message || e}`, 'db') } catch (x) {} };
  function merge3(base, mine, theirs) { // field-level merge; history lists are joined
    const out = { ...theirs };
    new Set([...Object.keys(base || {}), ...Object.keys(mine)]).forEach(k => {
      if (J(mine[k]) === J(base && base[k])) return;
      if (k === 'hist') { const seen = new Set((theirs.hist || []).map(J)); out.hist = [...(theirs.hist || []), ...(mine.hist || []).filter(h => !seen.has(J(h)))] }
      else if (k === 'f' && mine.f && theirs.f) out.f = merge3(base && base.f, mine.f, theirs.f);
      else out[k] = mine[k];
    });
    return out;
  }
  async function saveItem(i) {
    const id = i.id, cur = J(i), base = SNAP.items.get(id);
    if (base === undefined) {
      const { data, error } = await sb.from('items').insert(itemRow(i)).select('ver').single();
      if (error) return fail('ບັນທຶກວຽກໃໝ່ບໍ່ສຳເລັດ', error);
      SNAP.items.set(id, cur); SNAP.ver.set(id, data.ver); return;
    }
    const { data, error } = await sb.from('items').update(itemRow(i)).eq('id', id).eq('ver', SNAP.ver.get(id)).select('ver');
    if (error) { fail('ບັນທຶກບໍ່ສຳເລັດ', error); return revert(id) }
    if (data.length) { SNAP.items.set(id, cur); SNAP.ver.set(id, data[0].ver); return }
    // someone saved this item first: merge both changes and try once more
    const { data: srv } = await sb.from('items').select('ver,data').eq('id', id).maybeSingle();
    if (!srv) return;
    const m = merge3(JSON.parse(base), JSON.parse(cur), srv.data);
    const { data: d2, error: e2 } = await sb.from('items').update(itemRow(m)).eq('id', id).eq('ver', srv.ver).select('ver');
    const k = ITEMS.findIndex(x => x.id === id);
    if (e2 || !d2.length) { if (k >= 0) ITEMS[k] = srv.data; SNAP.items.set(id, J(srv.data)); SNAP.ver.set(id, srv.ver); toast('ລາຍການນີ້ມີຄົນອື່ນແກ້ໄຂພ້ອມກັນ, ສະແດງຂໍ້ມູນລ່າສຸດແລ້ວ ກະລຸນາກວດຄືນ'); return }
    if (k >= 0) ITEMS[k] = m; SNAP.items.set(id, J(m)); SNAP.ver.set(id, d2[0].ver);
  }
  async function revert(id) {
    const { data } = await sb.from('items').select('ver,data').eq('id', id).maybeSingle();
    const k = ITEMS.findIndex(x => x.id === id);
    if (data) { if (k >= 0) ITEMS[k] = data.data; SNAP.items.set(id, J(data.data)); SNAP.ver.set(id, data.ver) }
    toast('ທ່ານບໍ່ມີສິດແກ້ໄຂລາຍການນີ້ ຫຼື ບັນທຶກບໍ່ສຳເລັດ'); render();
  }

  async function persist() {
    if (!started) return;
    if (window.divBusy && window.divBusy()) { setTimeout(persist, 50); return } // a screen is showing one division only: save from the full lists
    if (busy) { again = true; return }
    busy = true;
    try {
      // work items
      const list = ITEMS.slice(), now = new Set(list.map(i => i.id));
      for (const i of list) if (SNAP.items.get(i.id) !== J(i)) await saveItem(i);
      const gone = [...SNAP.items.keys()].filter(id => !now.has(id));
      if (gone.length > 60) { fail('ລະງັບການລຶບ', new Error(`ລຶບ ${gone.length} ລາຍການພ້ອມກັນ ເກີນຂອບເຂດ`)); gone.length = 0 }
      for (const id of gone) {
        const { error } = await sb.from('items').delete().eq('id', id);
        if (error) fail('ລຶບບໍ່ສຳເລັດ', error); else { SNAP.items.delete(id); SNAP.ver.delete(id) }
      }
      if (isAdmin()) await saveAdmin();
      // your own profile
      const u = STAFF.find(s => s.id === me);
      if (u && !isAdmin() && SNAP.staff.get(me) !== J(u)) {
        const { error } = await sb.from('staff').update({ data: staffRow(u).data }).eq('id', me);
        if (!error) SNAP.staff.set(me, J(u)); else fail('ບັນທຶກໂປຣໄຟລ໌ບໍ່ສຳເລັດ', error);
      }
      // announcements and read receipts
      for (const a of ANN) {
        const row = J({ ...a, reads: undefined });
        if (!SNAP.ann.has(a.id) && a.by === me) {
          const { error } = await sb.from('ann').insert({ id: a.id, by: a.by, data: { ...a, reads: undefined } });
          if (!error) SNAP.ann.set(a.id, row); else fail('ໂພສແຈ້ງການບໍ່ສຳເລັດ', error);
        }
        if (a.reads.has(me) && !SNAP.reads.has(a.id + '|' + me) && SNAP.ann.has(a.id)) {
          const { error } = await sb.from('ann_reads').upsert({ ann_id: a.id, staff_id: me });
          if (!error) SNAP.reads.add(a.id + '|' + me);
        }
      }
      const annNow = new Set(ANN.map(a => a.id));
      for (const id of [...SNAP.ann.keys()]) if (!annNow.has(id)) {
        const { error } = await sb.from('ann').delete().eq('id', id); if (!error) SNAP.ann.delete(id);
      }
      // notifications: new ones go to their recipient, read marks are your own
      for (const n of NOTIFS) {
        const was = SNAP.notifs.get(n.id);
        if (was === undefined) {
          const { error } = await sb.from('notifs').insert({ id: n.id, to_staff: n.to, data: n, read: !!n.read });
          if (!error) SNAP.notifs.set(n.id, J(n)); else fail('ສົ່ງແຈ້ງເຕືອນບໍ່ສຳເລັດ', error);
        } else if (was !== J(n) && n.to === me) {
          const { error } = await sb.from('notifs').update({ data: n, read: !!n.read }).eq('id', n.id);
          if (!error) SNAP.notifs.set(n.id, J(n));
        }
      }
      // change log
      const newA = AUDIT.filter(x => !SEEN.has(x)).reverse();
      if (newA.length) {
        const { error } = await sb.from('audit').insert(newA.map(x => ({ by: x.by || me, data: x })));
        if (!error) newA.forEach(x => SEEN.add(x)); else fail('ບັນທຶກປະຫວັດບໍ່ສຳເລັດ', error);
      }
    } catch (e) { fail('ບັນທຶກບໍ່ສຳເລັດ', e) }
    busy = false;
    if (again) { again = false; setTimeout(persist, 50) }
  }

  async function saveAdmin() {
    // customers
    const ids = new Set();
    for (const c of CUST) {
      ids.add(c.id);
      if (SNAP.cust.get(c.id) === J(c)) continue;
      const { error } = await sb.from('customers').upsert({ id: c.id, rm: c.rm ?? null, data: c });
      if (!error) SNAP.cust.set(c.id, J(c)); else fail('ບັນທຶກລູກຄ້າບໍ່ສຳເລັດ', error);
    }
    for (const id of [...SNAP.cust.keys()]) if (!ids.has(id)) {
      const { error } = await sb.from('customers').delete().eq('id', id); if (!error) SNAP.cust.delete(id);
    }
    // staff (new people get a sign-in with the temporary password)
    const sids = new Set();
    for (const s of STAFF) {
      if (s.id.startsWith('__t')) continue; // permission self-test users
      sids.add(s.id);
      if (SNAP.staff.get(s.id) === J(s)) continue;
      const isNew = !SNAP.staff.has(s.id), row = staffRow(s);
      const { error } = isNew ? await sb.from('staff').insert({ ...row, emp_code: s.code || s.id }) : await sb.from('staff').update(row).eq('id', s.id);
      if (error) { fail('ບັນທຶກພະນັກງານບໍ່ສຳເລັດ', error); continue }
      if (isNew) { await sb.rpc('admin_reset_login', { p_staff: s.id }); s.code = s.code || s.id }
      SNAP.staff.set(s.id, J(s));
    }
    for (const id of [...SNAP.staff.keys()]) if (!sids.has(id) && id !== me) {
      const { error } = await sb.from('staff').update({ active: false }).eq('id', id); if (!error) SNAP.staff.delete(id);
    }
    // workspaces
    if (J(WS) !== SNAP.ws) {
      const { error } = await sb.from('workspaces').upsert(WS.map((w, k) => ({ id: w.id, pos: k, data: w })));
      const keep = WS.map(w => w.id);
      if (!error) { await sb.from('workspaces').delete().not('id', 'in', `(${keep.join(',')})`); SNAP.ws = J(WS) } else fail('ບັນທຶກໜ້າວຽກບໍ່ສຳເລັດ', error);
    }
    // customer master (LD level)
    if (J(LDS) !== SNAP.lds) {
      const M = divMaps(CUST), d = LDS.map(r => ldDivOf(r, M));
      const { error } = await sb.rpc('replace_lds', { p: LDS, d });
      if (!error) LDS.forEach((r, k) => { if (r[1] != null) LDV[r[1]] = d[k] });
      if (!error) SNAP.lds = J(LDS); else fail('ອັບເດດຖານ LDS ບໍ່ສຳເລັດ', error);
    }
    if (J(LDLINK) !== SNAP.ldlink) { const { error } = await sb.from('meta').upsert({ k: 'ldlink', v: LDLINK }); if (!error) SNAP.ldlink = J(LDLINK); else fail('ບັນທຶກວົງເງິນຮ່ວມບໍ່ສຳເລັດ', error) }
    if (J({ FX, FXI }) !== SNAP.fx) { const snap = J({ FX, FXI }); const { error } = await sb.from('meta').upsert({ k: 'fx', v: { r: { USD: FX.USD, THB: FX.THB, CNY: FX.CNY }, d: FXI.d, by: FXI.by } }); if (!error) SNAP.fx = snap; else fail('ບັນທຶກອັດຕາແລກປ່ຽນບໍ່ສຳເລັດ', error) }
    if (J(LDSV) !== SNAP.ldsv) { const { error } = await sb.from('meta').upsert({ k: 'ldsv', v: LDSV }); if (!error) SNAP.ldsv = J(LDSV) }
    // recycle bin
    const bids = new Set();
    for (const b of BIN) {
      bids.add(b.id);
      if (SNAP.bin.has(b.id)) continue;
      const { error } = await sb.from('bin').insert({ id: b.id, data: b }); if (!error) SNAP.bin.set(b.id, 1);
    }
    for (const id of [...SNAP.bin.keys()]) if (!bids.has(id)) { const { error } = await sb.from('bin').delete().eq('id', id); if (!error) SNAP.bin.delete(id) }
    // customer moves
    const newM = MOVES.filter(x => !SEEN.has(x)).reverse();
    if (newM.length) { const { error } = await sb.from('moves').insert(newM.map(x => ({ by: me, data: x }))); if (!error) newM.forEach(x => SEEN.add(x)) }
  }

  // ---------- live updates from other people ----------
  // pop-up while the tab is open but hidden, only on devices without a background push subscription
  // (with one, the push itself shows the pop-up). No customer names or amounts in pop-ups.
  const notifyOS = () => {
    try { if (PUSH.st === 'on' && !pushOn && 'Notification' in window && Notification.permission === 'granted' && document.hidden)
      new Notification('ລະບົບ To-Do-List', { body: 'ທ່ານມີແຈ້ງເຕືອນໃໝ່ 1 ລາຍການ', tag: 'todo-ldb' }) } catch (e) {}
  };

  // ---------- background push (Web Push, works when the app is closed) ----------
  const VAPID = CFG.vapid;
  const b64u = x => { const b = atob((x + '='.repeat((4 - x.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, c => c.charCodeAt(0)) };
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const pushOK = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && !!VAPID;
  let swReg = null, pushOn = false;
  async function sw() { if (!swReg) swReg = await navigator.serviceWorker.register('sw.js'); await navigator.serviceWorker.ready; return swReg }
  if ('serviceWorker' in navigator) sw().catch(e => console.warn('service worker', e));
  // the service worker reports back when a test push arrives, so the test button can say where it stopped
  let testWait = null;
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => {
    const m = e.data || {}; if (!testWait || m.tag !== 'todo-test') return; clearTimeout(testWait); testWait = null;
    toast(m.t === 'push-shown' ? 'ເຄື່ອງນີ້ໄດ້ຮັບແຈ້ງເຕືອນແລ້ວ · ຖ້າບໍ່ເຫັນກ່ອງຂຶ້ນ ໃຫ້ກວດການຕັ້ງຄ່າແຈ້ງເຕືອນຂອງເຄື່ອງ' : 'ໄດ້ຮັບແລ້ວ ແຕ່ສະແດງບໍ່ໄດ້: ' + m.msg);
  });
  async function saveSub(sub) {
    const j = sub.toJSON();
    const { error } = await sb.from('push_subs').upsert({ endpoint: j.endpoint, staff_id: me, sub: j, prefs: PUSH.t, ua: navigator.userAgent.slice(0, 200) });
    if (error) throw error;
  }
  const sameKey = sub => { const k = sub && sub.options && sub.options.applicationServerKey; if (!k) return true; const a = new Uint8Array(k), b = b64u(VAPID); return a.length === b.length && a.every((x, i) => x === b[i]) };
  async function currentSub() { if (!pushOK()) return null; const s = await (await sw()).pushManager.getSubscription(); return s && sameKey(s) ? s : null }
  async function pushSync() { // show the real state of this device in the profile settings
    if (!pushOK()) return;
    try {
      let sub = await currentSub();
      if (Notification.permission === 'denied') PUSH.st = 'off';
      else if (Notification.permission === 'granted' && (sub || PUSH.st === 'on')) {
        // this device allowed notifications before: link it to whoever signed in, re-subscribing if the phone dropped it
        if (!sub) { const r = await sw(), old = await r.pushManager.getSubscription(); if (old) await old.unsubscribe(); sub = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(VAPID) }) }
        await saveSub(sub); PUSH.st = 'on'; PUSH.hide = false; pushOn = true; if (typeof pushRefresh === 'function') pushRefresh();
      }
      else if (PUSH.st === 'on') PUSH.st = 'ask';
      pushSave();
    } catch (e) { console.warn('push sync', e) }
  }
  async function pushEnable() {
    if (!pushOK()) return toast(isIOS && !standalone
      ? 'ໃນ iPhone/iPad: ເປີດລະບົບໃນ Safari → ກົດປຸ່ມ Share → "Add to Home Screen" ແລ້ວເປີດລະບົບຈາກໄອຄອນນັ້ນ ຈຶ່ງເປີດແຈ້ງເຕືອນໄດ້'
      : 'Browser ນີ້ບໍ່ຮອງຮັບແຈ້ງເຕືອນ ກະລຸນາໃຊ້ Chrome, Edge ຫຼື Safari ລຸ້ນໃໝ່');
    const p = await Notification.requestPermission();
    if (p !== 'granted') { PUSH.st = p === 'denied' ? 'off' : 'ask'; pushSave(); pushRefresh(); return toast(p === 'denied' ? 'ທ່ານກົດ Block ໄວ້ · ເປີດຄືນໄດ້ໃນການຕັ້ງຄ່າ browser' : 'ຍັງບໍ່ໄດ້ອະນຸຍາດ') }
    try {
      const r = await sw();
      let sub = await r.pushManager.getSubscription();
      if (sub && !sameKey(sub)) { await sub.unsubscribe(); sub = null; } // made with another server key (e.g. the test system)
      if (!sub) sub = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(VAPID) });
      await saveSub(sub); pushOn = true; PUSH.st = 'on'; PUSH.hide = false; pushSave(); pushRefresh(); toast('ເປີດແຈ້ງເຕືອນແລ້ວ · ກົດ "ທົດລອງສົ່ງ" ເພື່ອກວດ');
    } catch (e) { console.error(e); toast('ເປີດແຈ້ງເຕືອນບໍ່ສຳເລັດ ກະລຸນາລອງໃໝ່') }
  }
  // quiet = signing out: stop sending to this device but keep its permission, so the next sign-in turns notifications back on by itself
  async function pushDisable(quiet) {
    try { const sub = await currentSub(); if (sub) { await sb.from('push_subs').delete().eq('endpoint', sub.endpoint); if (!quiet) await sub.unsubscribe() } } catch (e) { console.warn(e) }
    pushOn = false; if (quiet) return; PUSH.st = 'ask'; PUSH.hide = true; pushSave(); pushRefresh(); toast('ປິດແຈ້ງເຕືອນໃນເຄື່ອງນີ້ແລ້ວ');
  }
  async function pushPrefs() { try { const sub = await currentSub(); if (sub) await sb.from('push_subs').update({ prefs: PUSH.t }).eq('endpoint', sub.endpoint) } catch (e) { console.warn(e) } }
  async function pushTest() {
    try {
      const { data: { session } } = await sb.auth.getSession();
      const res = await fetch(CFG.url + '/functions/v1/push', { method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: CFG.key, Authorization: 'Bearer ' + session.access_token }, body: '{"type":"test"}' });
      const j = await res.json().catch(() => ({}));
      if (!j.sent) return toast('ສົ່ງບໍ່ສຳເລັດ ກະລຸນາປິດ ແລ້ວເປີດແຈ້ງເຕືອນໃໝ່');
      toast('ສົ່ງແລ້ວ · ກຳລັງລໍຖ້າເຄື່ອງນີ້ຮັບ…');
      clearTimeout(testWait); testWait = setTimeout(() => { testWait = null; toast('ເຄື່ອງນີ້ຍັງບໍ່ໄດ້ຮັບພາຍໃນ 20 ວິນາທີ · ກະລຸນາກົດ "ປິດ" ແລ້ວ "ເປີດແຈ້ງເຕືອນ" ໃໝ່') }, 20000);
    } catch (e) { toast('ສົ່ງບໍ່ສຳເລັດ') }
  }

  let rt = null; const soon = () => { clearTimeout(rt); rt = setTimeout(() => { if (!document.querySelector('#modalRoot .modal')) render(); renderBell() }, 300) };
  function live() {
    chan = sb.channel('todo')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'items' }, p => {
        if (p.eventType === 'DELETE') { const k = ITEMS.findIndex(x => x.id === p.old.id); if (k >= 0) ITEMS.splice(k, 1); SNAP.items.delete(p.old.id); return soon() }
        const r = p.new; if (SNAP.ver.get(r.id) >= r.ver) return;
        const k = ITEMS.findIndex(x => x.id === r.id), mine = k >= 0 && J(ITEMS[k]) !== SNAP.items.get(r.id);
        if (mine) return; // our own unsaved edit wins locally; the save merges
        if (k >= 0) ITEMS[k] = r.data; else ITEMS.push(r.data);
        SNAP.items.set(r.id, J(r.data)); SNAP.ver.set(r.id, r.ver); soon();
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifs' }, p => {
        const r = p.new; if (SNAP.notifs.has(r.id)) return;
        const n = { ...r.data, id: r.id, read: r.read }; NOTIFS.unshift(n); SNAP.notifs.set(n.id, J(n));
        if (n.to === me) notifyOS(); soon();
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'ann' }, p => {
        const r = p.new; if (SNAP.ann.has(r.id)) return;
        const a = { ...r.data, id: r.id, reads: new Set([r.data.by]) }; ANN.unshift(a); SNAP.ann.set(a.id, J({ ...a, reads: undefined }));
        if (a.by !== me && (a.to === 'all' || a.to === (USER(me) || {}).team)) notifyOS(); soon();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cust_plans' }, p => {
        const r = p.new; if (r && r.cust) { PLANS[r.cust] = r.data; soon() }
      })
      .subscribe();
  }

  // ---------- public API used by the page ----------
  window.APP = {
    sb,
    async setPlan(key, st, tx, next) {
      const { data, error } = await sb.rpc('set_plan', { p_key: key, p_st: st, p_tx: tx, p_next: next || null });
      if (error) return { err: LAO_ERR(error.message) };
      PLANS[key] = data; return { ok: true };
    },
    async signIn(code, pw) {
      const { error } = await sb.auth.signInWithPassword({ email: email(code), password: pw });
      if (error) return { err: LAO_ERR(error.message) };
      const s = await myStaff();
      if (!s || !s.active) { await sb.auth.signOut(); return { err: 'ບັນຊີນີ້ບໍ່ມີສິດເຂົ້າລະບົບ ກະລຸນາຕິດຕໍ່ Admin' } }
      me0 = s; try { localStorage.setItem(ACT, Date.now()) } catch (e) {} return { mustChange: s.must_change };
    },
    async setPassword(pw) {
      const { error } = await sb.auth.updateUser({ password: pw });
      if (error) throw new Error(error.code === 'same_password' || /same|different/i.test(error.message) ? 'ລະຫັດຜ່ານໃໝ່ຕ້ອງບໍ່ຊ້ຳກັບລະຫັດເກົ່າ' : /weak|short|length/i.test(error.message) ? 'ລະຫັດຜ່ານສັ້ນ ຫຼື ງ່າຍເກີນໄປ' : LAO_ERR(error.message));
      await sb.rpc('pw_changed');
    },
    async start() {
      const s = me0 || await myStaff(); if (!s) throw new Error('ບໍ່ພົບບັນຊີພະນັກງານ');
      me = s.id;
      if (typeof showSkeleton === 'function') try { showSkeleton() } catch (e) {}
      await load();
      started = true;
      if (!chan) live();
      pushSync();
      renderMe(); renderBell(); go({ v: 'dash' });
      if (window.bootDone) window.bootDone();
    },
    async signOut() { await pushDisable(true); started = false; if (chan) { await sb.removeChannel(chan); chan = null } await sb.auth.signOut(); me0 = null },
    persist,
    pushEnable, pushDisable: () => pushDisable(false), pushPrefs, pushTest,
    pending: () => ITEMS.some(i => SNAP.items.get(i.id) !== J(i)),
  };

  // save shortly after every screen update, and every few seconds as a safety net
  let pt = null; const _r = render;
  render = function () { const out = _r.apply(this, arguments); clearTimeout(pt); pt = setTimeout(persist, 300); return out };
  setInterval(persist, 4000);
  addEventListener('beforeunload', e => { if (started && APP.pending()) { persist(); e.preventDefault(); e.returnValue = '' } });

  // auto sign-out after 30 min without use, on computers only (shared PCs); phones keep the session so Push keeps working
  // phones and tablets (by device, not screen width) stay signed in until the user signs out
  const mobileDev = standalone || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) || (matchMedia('(pointer:coarse)').matches && !matchMedia('(hover:hover)').matches);
  const IDLE = 30 * 60e3, ACT = 'tt-act', onPC = () => !mobileDev;
  const lastAct = () => { try { return +localStorage.getItem(ACT) || 0 } catch (e) { return 0 } };
  let actT = 0; const touch = () => { const n = Date.now(); if (n - actT < 15e3) return; actT = n; try { localStorage.setItem(ACT, n) } catch (e) {} };
  ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(ev => addEventListener(ev, touch, { passive: true, capture: true }));
  const idleOut = async () => {
    if (!started || !onPC() || Date.now() - lastAct() < IDLE) return;
    try { await persist() } catch (e) {}
    try { if (typeof closeM === 'function') closeM() } catch (e) {}
    await APP.signOut(); showLogin(); toast('ອອກຈາກລະບົບອັດຕະໂນມັດ ເພາະບໍ່ໄດ້ໃຊ້ງານ 30 ນາທີ');
  };
  setInterval(idleOut, 60e3); document.addEventListener('visibilitychange', () => { if (!document.hidden) idleOut() });

  // reopen where you left off if the browser still holds a valid sign-in
  (async () => {
    try {
      const { data: { session } } = await sb.auth.getSession();
      if (session && onPC() && lastAct() && Date.now() - lastAct() >= IDLE) { await sb.auth.signOut(); toast('ອອກຈາກລະບົບອັດຕະໂນມັດ ເພາະບໍ່ໄດ້ໃຊ້ງານ 30 ນາທີ'); }
      else if (session) { const s = await myStaff(); if (s && s.active && !s.must_change) { me0 = s; await APP.start(); return } }
    } catch (e) { console.error(e) }
    showLogin();
  })();
})();
