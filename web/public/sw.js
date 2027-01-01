// App-shell service worker. API calls are NEVER cached (always live data).
const CACHE = 'yagami-shell-v3';
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/', '/manifest.webmanifest', '/icons/autotech-192.png'])));
  self.skipWaiting();
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).catch(() => caches.match('/')));
    return;
  }
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      if (res.ok && url.pathname.startsWith('/assets/')) caches.open(CACHE).then((c) => c.put(e.request, res.clone()));
      return res;
    })),
  );
});

// Alerts that arrive while the app is closed.
self.addEventListener('push', (e) => {
  let n = {};
  try { n = e.data.json(); } catch { /* show a plain alert */ }
  e.waitUntil(self.registration.showNotification(n.title || 'Yagami Autotech', { body: n.body || '', icon: '/icons/autotech-192.png', badge: '/icons/autotech-badge.png', tag: 'yg-' + (n.id || Date.now()), data: { link: n.link || '/' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.link || '/', location.origin);
  if (url.origin !== location.origin) return;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (ws) => {
    if (ws[0]) { await ws[0].focus(); return ws[0].navigate(url.href); }
    return self.clients.openWindow(url.href);
  }));
});
