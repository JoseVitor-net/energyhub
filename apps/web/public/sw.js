/* EnergyHub PWA — service worker (pattern adapted from ObraFlow).
 * Strategies:
 *  1. Static assets (js/css/img/fonts/manifest): cache-first with background
 *     revalidation.
 *  2. Navigations: network-first with a *usable* app-shell fallback (the
 *     cached HTML's JS bundle must also be cached/reachable).
 *  3. API + WebSocket + non-GET: network-only (never cache authenticated
 *     data or mutations).
 */
const CACHE_VERSION = 'energyhub-shell-v2';
const STATIC_CACHE = `${CACHE_VERSION}-static`;
const PAGES_CACHE = `${CACHE_VERSION}-pages`;

const PRECACHE_ASSETS = [
  '/',
  '/manifest.webmanifest',
  '/logo-192.png',
  '/logo-512.png',
  '/favicon.svg',
];

const SKIP_PREFIXES = ['/socket.io', '/auth', '/devices', '/agent-tokens', '/notifications', '/telemetry', '/users', '/settings', '/integrations', '/health'];

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(STATIC_CACHE).then(cache => cache.addAll(PRECACHE_ASSETS)).catch(() => undefined),
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    Promise.all([
      caches.keys().then(keys =>
        Promise.all(
          keys
            .filter(k => k.startsWith('energyhub-shell-') && k !== STATIC_CACHE && k !== PAGES_CACHE)
            .map(k => caches.delete(k)),
        ),
      ),
      self.clients.claim(),
    ]),
  );
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (SKIP_PREFIXES.some(p => url.pathname.startsWith(p))) return;

  const isStaticAsset =
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('.png') ||
    url.pathname.endsWith('.svg') ||
    url.pathname.endsWith('.woff2') ||
    url.pathname.endsWith('.webmanifest') ||
    url.pathname === '/favicon.ico';

  if (isStaticAsset) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async cache => {
        const cached = await cache.match(request);
        const network = fetch(request)
          .then(response => {
            if (response && response.status === 200) cache.put(request, response.clone());
            return response;
          })
          .catch(() => undefined);
        if (cached) {
          network.catch(() => undefined);
          return cached;
        }
        const response = await network;
        return response || new Response('', { status: 504, statusText: 'Gateway Timeout (Offline)' });
      }),
    );
    return;
  }

  const isNavigation = request.mode === 'navigate';
  if (isNavigation) {
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(PAGES_CACHE).then(cache => {
              cache.put(request, clone.clone());
              cache.put('/', clone);
            });
          }
          return response;
        })
        .catch(async () => {
          const cachedPage = await caches.match(request);
          if (cachedPage && (await isUsableShell(cachedPage))) return cachedPage;
          const appShell = (await caches.match('/')) || (await caches.match('/index.html'));
          if (appShell && (await isUsableShell(appShell))) return appShell;
          return new Response('Offline — abra o EnergyHub quando a conexão voltar.', {
            status: 503,
            statusText: 'Service Unavailable',
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }),
    );
  }
});

async function isUsableShell(response) {
  try {
    const html = await response.clone().text();
    const match = html.match(/src="([^"]+\.js)"/);
    if (!match) return true;
    const assetUrl = new URL(match[1], self.location.origin).toString();
    const cached = await caches.match(assetUrl);
    if (cached) return true;
    const probe = await fetch(assetUrl, { method: 'HEAD' });
    return probe.ok;
  } catch {
    return false;
  }
}
