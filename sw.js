// Meow Lang Academy Service Worker — V13.0 Network-First (never caches /api/ or stale HTML!)
const CACHE = 'meow-lang-v13-0-fix-logStudyActivity-crash';
const STATIC_ASSETS = ['./manifest.webmanifest', './icon-192.png', './icon-512.png'];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(STATIC_ASSETS).catch(() => {})).catch(() => {})
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;

  // NEVER intercept API routes
  if (url.pathname.startsWith('/api/')) return;

  // Network-First for HTML / root navigation so updates apply immediately
  const isHtmlNav = e.request.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('.html');
  if (isHtmlNav) {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(e.request).then((r) => r || caches.match('./index.html')))
    );
    return;
  }

  // Cache-First for static icons/manifests
  e.respondWith(
    caches.match(e.request).then((cached) => cached || fetch(e.request))
  );
});
