/* The staff app's service worker (/sw.js, scope /), written by hand and kept small. It makes the staff console
 * installable and shows a page of its own when there is no connection; it never keeps library data.
 *
 * - Pages: always from the network, so a release shows at once and old code is never served. Offline, the offline
 *   page (public/offline.html), which tries again by itself.
 * - The check-in kiosk (/kiosk) is the one page that starts without internet (docs/HRMS.md §8): each time it opens
 *   from the network, its page is kept in this build's cache, and it is served from there when the network fails.
 *   Its files are the build's hashed ones below, kept as it loads them (the kiosk page loads itself again when a new
 *   release takes over, so the kept page and its files are always the same release's).
 * - Built files under /assets/: their names carry a content hash and never change, so cache first.
 * - Everything else goes to the network untouched: other sites (Firebase sign-in, Firestore, Cloud Functions,
 *   Google), Hosting's own /__/ addresses, /version.json (newVersion.ts), and any request that isn't a GET.
 *
 * The build copies this file in (staffBuildFiles in buildStamp.ts, used by vite.config.ts) and stamps BUILD with the
 * build's id, so each release is a new worker that clears the previous release's caches once it takes over.
 * Registered only in production builds (src/main.tsx); firebase.json serves it with Cache-Control: no-cache.
 */
const BUILD = '__BUILD_ID__';
const PREFIX = 'stories-staff-';
const PAGES = `${PREFIX}offline-${BUILD}`;
const ASSETS = `${PREFIX}assets-${BUILD}`;
const OFFLINE = '/offline.html';
const OFFLINE_FILES = [OFFLINE, '/icon-192.png'];
const KIOSK = '/kiosk';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(PAGES)
      .then((cache) => cache.addAll(OFFLINE_FILES.map((url) => new Request(url, { cache: 'reload' }))))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== PAGES && k !== ASSETS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/__/')) return;

  if (request.mode === 'navigate') {
    const offline = () => caches.match(OFFLINE, { cacheName: PAGES }).then((page) => page || Response.error());
    if (url.pathname === KIOSK) {
      event.respondWith(
        fetch(request)
          .then((response) => {
            if (response.ok) {
              const copy = response.clone();
              void caches.open(PAGES).then((cache) => cache.put(KIOSK, copy));
            }
            return response;
          })
          .catch(() => caches.match(KIOSK, { cacheName: PAGES }).then((page) => page || offline())),
      );
      return;
    }
    event.respondWith(fetch(request).catch(offline));
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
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
    return;
  }

  // The offline page's picture, while offline.
  if (OFFLINE_FILES.includes(url.pathname)) {
    event.respondWith(fetch(request).catch(() => caches.match(url.pathname, { cacheName: PAGES }).then((file) => file || Response.error())));
  }
});
