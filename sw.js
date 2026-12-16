/* LifeOS Service Worker — Cache-First app shell + Stale-While-Revalidate assets. */
const SHELL_CACHE = 'lifeos-shell-v3';
const RUNTIME_CACHE = 'lifeos-runtime-v3';

const PRECACHE = [
  './',
  './index.html',
  './manifest.json',
  './css/tokens.css',
  './css/desktop.css',
  './css/mobile.css',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/male-body.svg',
  './js/app.js',
  './js/store.js',
  './js/discipline.js',
  './js/ai-adapter.js',
  './js/tools.js',
  './js/books-api.js',
  './js/audio-fx.js',
  './js/desktop-ui.js',
  './js/mobile-ui.js',
  './js/markdown.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
      .catch((error) => console.warn('[LifeOS SW] pre-cache failed', error))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== SHELL_CACHE && key !== RUNTIME_CACHE)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

function staleWhileRevalidate(request, cacheName) {
  return caches.open(cacheName).then(async (cache) => {
    const cached = await cache.match(request);
    const network = fetch(request).then((response) => {
      if (response && (response.ok || response.type === 'opaque')) {
        cache.put(request, response.clone()).catch(() => {});
      }
      return response;
    }).catch(() => null);
    return cached || network || caches.match(request);
  });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put('./index.html', copy)).catch(() => {});
          return response;
        })
        .catch(() => caches.match('./index.html').then((hit) => hit || caches.match('./')))
    );
    return;
  }

  if (url.origin === self.location.origin) {
    event.respondWith(staleWhileRevalidate(request, SHELL_CACHE));
    return;
  }

  // CDN libraries and book cover images.
  event.respondWith(staleWhileRevalidate(request, RUNTIME_CACHE));
});
