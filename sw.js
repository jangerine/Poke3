// 오프라인용: 게임 파일을 저장해 두고, 인터넷이 되면 항상 새 파일을 먼저 받아요.
const CACHE = 'pokerhythm-v21';
const SHELL = ['./', 'index.html', 'css/style.css', 'icon.svg', 'icon-192.png', 'icon-512.png', 'manifest.webmanifest',
  'js/main.js', 'js/game.js', 'js/chartgen.js', 'js/editor.js', 'js/audio.js', 'js/db.js', 'js/settings.js', 'js/synth.js', 'js/util.js', 'js/badges.js', 'js/resultimg.js', 'js/pixelbg.js', 'js/partners.js', 'js/builtin-partners.js', 'js/version.js', 'js/cloud.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const same = url.origin === self.location.origin;
  const font = /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (!same && !font) return;
  e.respondWith(
    fetch(req).then(res => {
      if (res && (res.ok || res.type === 'opaque')) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then(r => r || (req.mode === 'navigate' ? caches.match('index.html') : undefined)))
  );
});
