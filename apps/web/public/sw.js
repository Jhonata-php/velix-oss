/* Service worker do Velix (PWA): notificações push e uma página offline.
 * Não faz cache de dados da API — o painel mostra estado de servidores, e
 * mostrar estado velho como se fosse atual seria pior que avisar "sem rede". */
const CACHE = 'velix-shell-v1';
const OFFLINE_URL = '/offline.html';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll([OFFLINE_URL, '/pwa/icon-192.png'])));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

// Só navegação de página: sem rede, mostra a página offline em vez do
// dinossauro do navegador. API, WebSocket e assets seguem direto pra rede.
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request).catch(() => caches.match(OFFLINE_URL)));
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { title: 'Velix', body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'Velix';
  const extra = data.data || {};
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || '',
      icon: '/pwa/icon-192.png',
      badge: '/pwa/icon-192.png',
      tag: extra.fingerprint || undefined,
      renotify: !!extra.fingerprint,
      data: { url: extra.url || '/dashboard' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/dashboard';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      // Aviso da página de status só reaproveita uma aba da própria página de
      // status — não arrasta o painel de quem estiver logado pra lá.
      const isStatus = url.startsWith('/status');
      for (const c of list) {
        const path = new URL(c.url).pathname;
        if ((path.startsWith('/status') === isStatus) && 'focus' in c) {
          if (path !== url) c.navigate(url);
          return c.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
