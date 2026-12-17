// Service worker: shows push messages when the app is closed, and opens the app when one is tapped.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch (x) { m = { body: e.data && e.data.text() }; }
  const base = self.registration.scope;
  const tell = msg => self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(l => l.forEach(c => c.postMessage(msg)));
  e.waitUntil(self.registration.showNotification(m.title || 'ລະບົບ To-Do-List', {
    body: m.body || 'ທ່ານມີແຈ້ງເຕືອນໃໝ່',
    tag: m.tag || 'todo-ldb',
    icon: base + 'icon-192.png',
    badge: base + 'icon-192.png',
    data: { url: m.url || base },
  }).then(() => tell({ t: 'push-shown', tag: m.tag }), err => tell({ t: 'push-error', msg: String(err) })));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || self.registration.scope;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) if (c.url.startsWith(self.registration.scope) && 'focus' in c) return c.focus();
    return self.clients.openWindow(url);
  }));
});
