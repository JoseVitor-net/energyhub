/* EnergyHub PWA — app-shell cache only.
 * API/WebSocket traffic always goes to the network; static hashed assets are
 * network-first with cache fallback so the shell opens offline after 1st load. */
const CACHE = 'energyhub-shell-v1';
const SKIP_PREFIXES = ['/socket.io', '/auth', '/devices', '/telemetry', '/users', '/settings', '/integrations', '/health'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.add('/')).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))),
    ).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (SKIP_PREFIXES.some(p => url.pathname.startsWith(p))) return;

  event.respondWith(
    fetch(req)
      .then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(cache => cache.put(req, copy));
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(req, {ignoreSearch: true});
        if (cached) return cached;
        if (req.mode === 'navigate') {
          const shell = await caches.match('/');
          if (shell) return shell;
        }
        throw new Error('offline and not cached');
      }),
  );
});
