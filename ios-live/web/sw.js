/* Minimal service worker: keeps the app installable and handles chat notifications. */
const CACHE = 'maramm-health-v129';
const PRECACHE = ['/', '/index.html', '/manifest.webmanifest', '/fonts.css'];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(
    caches.open(CACHE).then((c) =>
      Promise.all(PRECACHE.map((u) =>
        c.add(new Request(u, { cache: 'reload' })).catch(() => {})
      ))
    )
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
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== self.location.origin) return;

  const url = new URL(e.request.url);
  const isDoc = e.request.mode === 'navigate' ||
    (e.request.headers.get('accept') || '').includes('text/html') ||
    url.pathname === '/' || url.pathname.endsWith('/index.html');
  /* Cache-busting reloads must stay out of the cache or every reload would
     leave another full copy of the app behind. */
  const hasBuster = /[?&](v|cb|bust|fresh)=/.test(url.search);
  /* Only the shell and fonts belong in the runtime cache. Everything else is
     fetched straight from the network so a version change can never strand
     stale copies or fill the iOS cache quota. */
  const cacheable = isDoc || url.pathname === '/fonts.css' ||
    url.pathname.endsWith('.woff2') || url.pathname.endsWith('.webmanifest') ||
    url.pathname.startsWith('/styles/') || url.pathname.startsWith('/scripts/');

  /* Documents must never come from the HTTP cache: a stale index.html is exactly
     what kept installed copies on an old build for days. */
  e.respondWith(
    fetch(e.request, isDoc ? { cache: 'reload' } : undefined).then((res) => {
      if (cacheable && res && res.ok && res.type === 'basic' && !(isDoc && hasBuster)) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
      }
      return res;
    }).catch(() => isDoc
      ? caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('/index.html'))
      : caches.match(e.request))
  );
});

self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch (err) {}
  const title = data.title || 'رسالة جديدة';
  const options = {
    body: data.body || data.text || 'عندك رسالة جديدة في الشات',
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    tag: 'maramm-chat',
    data: { openChat: true }
  };
  /* Ask every open page whether the chat is currently open & visible.
     If any says yes, skip the notification entirely. */
  e.waitUntil((async () => {
    try {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of clients) {
        try {
          const inChat = await new Promise((resolve) => {
            const ch = new MessageChannel();
            const timer = setTimeout(() => { try { ch.port1.close(); } catch (_) {} resolve(false); }, 1200);
            ch.port1.onmessage = (ev) => { clearTimeout(timer); resolve(!!ev.data); };
            c.postMessage({ type: 'chat-open-query' }, [ch.port2]);
          });
          if (inChat) return;
        } catch (err) {}
      }
    } catch (err) {}
    await self.registration.showNotification(title, options);
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL('/', self.location.origin).href;
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url === url || c.url.startsWith(self.location.origin)) {
          c.focus();
          try { c.postMessage({ type: 'open-chat' }); } catch (err) {}
          return;
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
