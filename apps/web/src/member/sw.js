/* The member area's service worker (/account/sw.js, scope /account/), written by hand and kept small.
 *
 * - Pages (every /account address serves the same app shell, member.html): network first, so a deploy shows at
 *   once; offline, the last shell that loaded.
 * - Built files under /account/assets/: their names carry a content hash and never change, so cache first.
 * - Everything else goes to the network untouched: other sites (Firebase sign-in, Firestore, Cloud Functions,
 *   Google), the website's /api, and any request that isn't a GET. Account data is never cached here; the library ID
 *   card the Profile page shows offline is kept by the app itself (src/member/offlineCard.ts).
 *
 * vite.member.config.ts copies this file into the build and stamps BUILD with the build's id, so each deploy is a
 * new worker that clears the previous deploy's caches once it takes over. Registered only in production builds
 * (src/memberMain.tsx); firebase.json serves it with Cache-Control: no-cache.
 */
const BUILD = '__BUILD_ID__';
const SHELL = `stories-account-shell-${BUILD}`;
const ASSETS = `stories-account-assets-${BUILD}`;
const SHELL_URL = '/account/';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) => cache.add(new Request(SHELL_URL, { cache: 'reload' })))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('stories-account-') && k !== SHELL && k !== ASSETS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith('/account')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches.open(SHELL).then((cache) => cache.put(SHELL_URL, copy));
          }
          return response;
        })
        .catch(() => caches.match(SHELL_URL, { cacheName: SHELL }).then((cached) => cached || Response.error())),
    );
    return;
  }

  if (url.pathname.startsWith('/account/assets/')) {
    event.respondWith(
      caches.open(ASSETS).then((cache) =>
        cache.match(request).then(
          (cached) =>
            cached ||
            fetch(request).then((response) => {
              if (response.ok) void cache.put(request, response.clone());
              return response;
            }),
        ),
      ),
    );
  }
});
