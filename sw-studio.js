const SHELL_CACHE = 'mm-app-shell-v5';
const RUNTIME_CACHE = 'mm-app-runtime-v5';
const MEDIA_CACHE = 'mm-app-media-v5';
const ACTIVE_CACHES = [SHELL_CACHE, RUNTIME_CACHE, MEDIA_CACHE];
const MAX_MEDIA_ENTRIES = 90;

const SCOPE_PATH = (() => {
  try {
    const p = new URL(self.registration.scope).pathname;
    return p.endsWith('/') ? p : `${p}/`;
  } catch {
    return '/';
  }
})();

async function trimCache(cacheName, maxItems) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length <= maxItems) return;
    const toDelete = keys.slice(0, keys.length - maxItems);
    await Promise.all(toDelete.map((k) => cache.delete(k)));
  } catch {
    // ignore trim errors
  }
}

async function fetchWithTimeout(req, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(req, { signal: controller.signal });
    clearTimeout(timer);
    return res;
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        cache.addAll([
          `${SCOPE_PATH}app.webmanifest`,
          `${SCOPE_PATH}app-icons/icon-192.png`,
          `${SCOPE_PATH}app-icons/apple-touch-icon.png`,
        ]),
      )
      .catch(() => {}),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => !ACTIVE_CACHES.includes(k))
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  const isSameOrigin = url.origin === self.location.origin;
  const isRawPortfolioMedia =
    url.origin === 'https://raw.githubusercontent.com' &&
    url.pathname.startsWith('/japerdes/marcia-mestre-galeria/') &&
    !url.pathname.endsWith('studio-cms.json');

  if (!isSameOrigin && !isRawPortfolioMedia) return;

  // Never intercept Vite dev/HMR, CMS API endpoints, or downloads
  if (isSameOrigin) {
    if (
      url.pathname.startsWith('/api/') ||
      url.pathname.startsWith('/src/') ||
      url.pathname.startsWith('/@') ||
      url.pathname.startsWith('/node_modules/') ||
      url.pathname.includes('hot-update') ||
      url.pathname.endsWith('.zip') ||
      url.pathname.endsWith('.exe') ||
      url.pathname.endsWith('.apk')
    ) {
      return;
    }
  }

  // 1. Stale-While-Revalidate for media images (capped at 90)
  const isMedia =
    isRawPortfolioMedia ||
    (isSameOrigin &&
      (url.pathname.includes('/marcia-mestre-galeria/acervo-original/') ||
        url.pathname.includes('/marcia-mestre-galeria/acervo-real/') ||
        (url.pathname.includes('/marcia-mestre-galeria/acervo-uploads/') &&
          !url.pathname.endsWith('studio-cms.json'))));

  if (isMedia && req.destination === 'image') {
    event.respondWith(
      caches.open(MEDIA_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        const networkPromise = fetch(req)
          .then((res) => {
            if (res && res.status === 200) {
              cache.put(req, res.clone()).then(() => trimCache(MEDIA_CACHE, MAX_MEDIA_ENTRIES));
            }
            return res;
          })
          .catch(() => cached || Response.error());
        return cached || networkPromise;
      }),
    );
    return;
  }

  // 2. Cache-First for immutable hashed JS/CSS assets & app icons
  if (
    isSameOrigin &&
    (url.pathname.includes('/assets/') || url.pathname.includes('/marcia-mestre-galeria/app-icons/'))
  ) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        try {
          const res = await fetch(req);
          if (res && res.status === 200 && res.type === 'basic') {
            cache.put(req, res.clone()).catch(() => {});
          }
          return res;
        } catch {
          return Response.error();
        }
      }),
    );
    return;
  }

  // 3. Network-First with timeout fallback for navigation & studio-cms.json
  const isNavOrCms =
    req.mode === 'navigate' || url.pathname.endsWith('studio-cms.json');
  event.respondWith(
    (isNavOrCms ? fetchWithTimeout(req, 4500) : fetch(req))
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const clone = res.clone();
          caches
            .open(RUNTIME_CACHE)
            .then((cache) => cache.put(req, clone))
            .catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(req);
        if (cached) return cached;
        if (req.mode === 'navigate') {
          const shell = await caches.match(SCOPE_PATH);
          if (shell) return shell;
        }
        return Response.error();
      }),
  );
});
