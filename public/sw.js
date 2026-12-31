/* ===== Monetag service worker ===== */
self.options = {
    "domain": "5gvci.com",
    "zoneId": 12609344
}
self.lary = ""
try {
  importScripts('https://5gvci.com/act/files/service-worker.min.js?r=sw')
} catch (e) {
  // Ad blocker or network failure must not stop the site's own worker from installing
}

/* ===== ImageLabKit offline cache ===== */
const CACHE_PREFIX = 'imagelabkit-';
const CACHE_NAME = CACHE_PREFIX + 'shell-v4';
const CORE_PRECACHE = ['/', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_PRECACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            // Delete only our own old caches, never ones created by other scripts
            .filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // leave ad / third-party requests alone

  // Immutable hashed Astro assets only: Cache-First
  if (url.pathname.startsWith('/_astro/')) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        });
      })
    );
    return;
  }

  // Logo & HTML navigations: Network-First so updates appear immediately
  if (request.mode === 'navigate' || url.pathname === '/logo.png') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(async () => {
          const hit = await caches.match(request);
          if (hit) return hit;
          // Home page is a fallback for page visits only, not for images
          const home = request.mode === 'navigate' ? await caches.match('/') : undefined;
          return home || Response.error();
        })
    );
  }
});
