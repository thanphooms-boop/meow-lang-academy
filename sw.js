const CACHE = 'meow-lang-v12-4-network-first-fix';
const ASSETS = [
  './manifest.json',
  './favicon.png',
  './icon-192.png',
  './icon-512.png',
  './track-everyday.webp',
  './track-account.webp',
  './track-market.webp',
  './track-gaming.webp',
  './cast-maya.webp',
  './cast-luna.webp',
  './cast-leo.webp',
  './cast-milo.webp',
  './cast-meow.webp'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  // NEVER intercept or cache API calls (/api/chat, /api/tts)
  if (url.pathname.startsWith('/api/')) return;

  // NETWORK-FIRST for HTML pages so new deployments show up immediately on refresh!
  const isHtml = event.request.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('.html');
  if (isHtml) {
    event.respondWith(
      fetch(event.request).then(resp => {
        if (resp && resp.status === 200) {
          const clone = resp.clone();
          caches.open(CACHE).then(c => c.put(event.request, clone));
        }
        return resp;
      }).catch(() => caches.match(event.request).then(c => c || caches.match('./index.html')))
    );
    return;
  }

  // Cache-first only for static images/icons
  event.respondWith(
    caches.match(event.request).then(cached => cached || fetch(event.request).then(resp => {
      if (resp && resp.status === 200 && resp.type === 'basic') {
        const clone = resp.clone();
        caches.open(CACHE).then(c => c.put(event.request, clone));
      }
      return resp;
    }))
  );
});
