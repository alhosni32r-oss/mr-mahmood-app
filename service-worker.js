// v2: network-first for the app shell (index.html) so installed PWAs always
// get the latest version when online — the old v1 strategy was cache-first,
// which meant an installed app could get permanently "stuck" on whatever
// version was cached the very first time it was installed.
const CACHE_NAME = 'mr-mahmood-v39';
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './icon-512-maskable.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  // The prop-firm rules file is fetched on demand by "Update rules": always
  // go to the network and never keep copies (each request carries a
  // cache-busting query, so caching would only pile up stale entries).
  if (event.request.url.includes('firms-rules.json')) {
    event.respondWith(
      fetch(event.request, { cache: 'no-store' })
        .catch(() => new Response('', { status: 503, statusText: 'Offline' }))
    );
    return;
  }

  const isNavigation = event.request.mode === 'navigate';
  const isAppShell = isNavigation || CORE_ASSETS.some((a) => event.request.url.endsWith(a.replace('./', '/')));

  if (isAppShell) {
    // Network-first: always try to get the latest index.html/app shell when
    // online. Only fall back to the cached copy if the network request
    // fails (offline), so the app still works without internet.
    event.respondWith(
      // cache:'no-cache' revalidates with the server instead of reusing the
      // browser's HTTP cache (GitHub Pages lets it keep pages for 10 minutes),
      // so a newly published version shows up on the next open.
      fetch(event.request, { cache: 'no-cache' })
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const clone = networkResponse.clone();
            // Caching is a nice-to-have for offline support, not critical —
            // if it fails for any reason (e.g. the connection drops mid-
            // write), that shouldn't surface as an unhandled error; the
            // response the person actually asked for is returned either way.
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {});
          }
          return networkResponse;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // Everything else (fonts, Chart.js from CDN, etc.): cache-first, since
  // these rarely change and this keeps the app fast and usable offline.
  // Always resolves to an actual Response — returning undefined here (which
  // happened when a resource was both uncached AND failed to fetch, e.g.
  // Firebase's own connectivity-check pixel while offline) is invalid for
  // respondWith() and throws "Failed to convert value to 'Response'".
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const clone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {});
          }
          return networkResponse;
        })
        .catch(() => new Response('', { status: 503, statusText: 'Offline and not cached' }));
    })
  );
});

// Tapping a cross-device sync notification focuses an already-open app
// window if there is one, or opens a new one otherwise.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow('./');
    })
  );
});
