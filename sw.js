/* اقرأ — عامل الخدمة */
const V = 'iqra-v14';
const SHELL = [
  './', './index.html', './assets/app.css', './assets/app.js',
  './manifest.webmanifest', './fonts/amiri-400.woff2', './fonts/amiri-700.woff2',
  './icons/icon-192.png', './icons/icon-512.png', './books/index.json'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== V).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', e => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req, { cache: 'no-store' }).then(r => {
        caches.open(V).then(c => c.put('./index.html', r.clone()));
        return r;
      }).catch(() => caches.match('./index.html'))
    );
    return;
  }

  const shell = /\.(js|css|webmanifest)$/.test(url.pathname) || url.pathname.endsWith('/');

  if (shell) {
    // الشبكة أولًا لملفات التطبيق، حتى تصل التحديثات فورًا
    e.respondWith(
      fetch(req).then(r => {
        if (r && r.ok) caches.open(V).then(c => c.put(req, r.clone()));
        return r;
      }).catch(() => caches.match(req).then(hit => hit || caches.match('./index.html')))
    );
    return;
  }

  e.respondWith(
    caches.match(req).then(hit => {
      const net = fetch(req).then(r => {
        if (r && r.ok) caches.open(V).then(c => c.put(req, r.clone()));
        return r;
      }).catch(() => hit);
      return hit || net;
    })
  );
});
