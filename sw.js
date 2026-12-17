// Keeps the app's own files on the phone so it opens instantly; market data always comes fresh from Kraken.
const CACHE = 'trendpulse-v21';
const FILES = ['./', 'index.html', 'app.js', 'engine.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'lib/lightweight-charts.js', 'badge-96.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// App files: use the network when possible (so updates arrive), fall back to the saved copy when offline.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })                     // ask GitHub every time, so the page and its code always match
      .then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return res; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html')))
  );
});

// Notifications sent by your watcher (encrypted for this phone; only this phone can read them)
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { title: 'TrendPulse', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'TrendPulse', {
    body: d.body || '', icon: 'icon-192.png', badge: 'badge-96.png', timestamp: Date.now(),
    data: { market: d.market || null, tab: d.tab || 'quick' },
  }));
});

// Tapping a notification opens the app on that market and tab
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const d = e.notification.data || {};
  const url = new URL('./' + (d.market ? `#m=${d.market}&t=${d.tab}` : ''), self.registration.scope).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of wins) {
      if ('focus' in c) { c.postMessage({ type: 'open', market: d.market, tab: d.tab }); return c.focus(); }
    }
    return self.clients.openWindow(url);
  })());
});
