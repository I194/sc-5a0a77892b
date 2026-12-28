// Работа без сети для установленного приложения: страница и её файлы хранятся на устройстве.
// Свои файлы всегда берутся из сети мимо кеша браузера (правки доходят сразу), без сети — из сохранённого.
// Шрифты берутся из сохранённого, если они там уже есть.
const CACHE = 'seven-chords-2';
const FILES = ['./', 'listen.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, {cache: 'no-store'})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

// Свой файл хранится под адресом без «?v=…»: метка версии нужна только чтобы сервер отдал свежее.
const plain = url => { const u = new URL(url); u.search = ''; return u.href; };

async function fresh(request) {
  try {
    // сеть есть, но не отвечает: через четыре секунды показываем сохранённое. Обновление («?v=…») ждём дольше: сохранённое — это прежняя версия
    const wait = /[?&]v=/.test(request.url) ? 30000 : 4000;
    const reply = await Promise.race([fetch(request.url, {cache: 'no-store'}), new Promise((_, no) => setTimeout(no, wait))]);
    if (reply.ok && !reply.redirected) { const copy = reply.clone(); caches.open(CACHE).then(c => c.put(plain(request.url), copy)); }
    return reply;
  } catch (e) {
    return (await caches.match(plain(request.url))) || (request.mode === 'navigate' && (await caches.match('./'))) || Response.error();
  }
}
async function stored(request) {
  const hit = await caches.match(request);
  if (hit) return hit;
  const reply = await fetch(request);
  if (reply.ok || reply.type === 'opaque') { const copy = reply.clone(); caches.open(CACHE).then(c => c.put(request, copy)); }
  return reply;
}

const FONT = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//;
// Страница присылает адреса шрифтов, которые успела загрузить до включения хранения.
self.addEventListener('message', e => {
  const urls = e.data && e.data.keep;
  if (!Array.isArray(urls)) return;
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(urls.filter(u => FONT.test(u)).map(async u => {
    if (await c.match(u)) return;
    const reply = await fetch(u, {mode: 'cors'});
    if (reply.ok) await c.put(u, reply);
  }))).catch(() => {}));
});

self.addEventListener('fetch', e => {
  const request = e.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // version.json страница спрашивает сама и всегда мимо всех кешей: его не трогаем
  if (url.origin === location.origin) { if (!/\/version\.json$/.test(url.pathname)) e.respondWith(fresh(request)); }
  else if (FONT.test(request.url)) e.respondWith(stored(request));
});
