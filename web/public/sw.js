/* Private RC service worker. Caches the app shell only: /api and /ws are never touched. */
const BUILD = '__BUILD__';
const SHELL = ['__SHELL__'];
const CACHE = `prc-shell-${BUILD}`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' })))),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key.startsWith('prc-shell-') && key !== CACHE).map((key) => caches.delete(key))),
    ),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'skip-waiting') self.skipWaiting();
});

function isPrivatePath(pathname) {
  return /^\/(api|ws)(\/|$)/.test(pathname);
}

async function openPage(request) {
  const cached = () => caches.match('/', { cacheName: CACHE });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(request.url, {
      signal: controller.signal,
      credentials: 'same-origin',
      headers: { Accept: 'text/html' },
    });
    if (response.ok && !response.redirected) return response;
    return (await cached()) || response;
  } catch {
    return (await cached()) || Response.error();
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || isPrivatePath(url.pathname)) return;
  if (request.mode === 'navigate') {
    event.respondWith(openPage(request));
    return;
  }
  if (SHELL.includes(url.pathname)) {
    event.respondWith(caches.match(url.pathname, { cacheName: CACHE }).then((hit) => hit || fetch(request)));
  }
});

/** Only paths of this same origin, and never the API. */
function safePath(value) {
  if (typeof value !== 'string' || !value) return '/';
  try {
    const url = new URL(value, self.location.origin);
    if (url.origin !== self.location.origin || isPrivatePath(url.pathname)) return '/';
    return url.pathname + url.search + url.hash;
  } catch {
    return '/';
  }
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = (event.data && event.data.json()) || {};
  } catch {
    /* a malformed payload still shows a generic notification */
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Private RC';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === 'string' ? data.body : 'Hay novedades en tus sesiones.',
      tag: typeof data.tag === 'string' && data.tag ? data.tag : undefined,
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      data: { url: safePath(data.url) },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = safePath(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const target = windows.find((client) => client.focused) || windows.find((client) => client.visibilityState === 'visible') || windows[0];
      if (!target) return self.clients.openWindow(path);
      target.postMessage({ type: 'open', url: path });
      try {
        await target.focus();
      } catch {
        await self.clients.openWindow(path);
      }
    })(),
  );
});
