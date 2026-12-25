/* Krikbuzz service worker: opens the app without a connection. Match data is kept by the app. */
const CACHE = 'krikbuzz-shell-1';

/** Saves the page with every script, style and font it needs, and drops the previous build. */
async function saveShell(page) {
  const cache = await caches.open(CACHE);
  const html = await page.clone().text();
  const files = new Set(
    [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]).filter((u) => u !== '/'),
  );
  const add = async (url) => {
    const known = url.startsWith('/assets/') ? await cache.match(url) : undefined;
    if (known) return known;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    await cache.put(url, res.clone());
    return res;
  };
  for (const url of [...files]) {
    const res = await add(url);
    if (!url.endsWith('.css')) continue;
    for (const [, font] of (await res.clone().text()).matchAll(
      /url\((\/assets\/[^)"']+\.woff2)\)/g,
    )) {
      files.add(font);
      await add(font);
    }
  }
  await cache.put('/', page);
  for (const req of await cache.keys()) {
    const path = new URL(req.url).pathname;
    if (path !== '/' && !files.has(path)) await cache.delete(req);
  }
}

self.addEventListener('install', (e) => {
  e.waitUntil(
    fetch('/', { headers: { accept: 'text/html' }, cache: 'no-cache' })
      .then(saveShell)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api') || url.pathname.startsWith('/ws')) return;
  if (request.mode === 'navigate') {
    // The newest page when there is a connection, the saved one when there is not.
    e.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) e.waitUntil(saveShell(res.clone()).catch(() => undefined));
          return res;
        })
        .catch(async () => (await caches.match('/')) ?? Response.error()),
    );
    return;
  }
  e.respondWith(caches.match(request).then((hit) => hit ?? fetch(request)));
});

/** A wicket alert. Always shown: browsers replace or punish a push that shows nothing. */
self.addEventListener('push', (e) => {
  const { title, body } = e.data.json();
  e.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag: 'wicket', // the newest replaces the one before
      renotify: true,
      icon: '/icon-192.png',
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients
      .matchAll({ type: 'window' })
      .then((pages) => (pages[0] ? pages[0].focus() : self.clients.openWindow('/'))),
  );
});
