// Работа без сети для установленного приложения: страница и её файлы хранятся на устройстве.
// Свои файлы берутся из сети, пока она есть (правки доходят сразу), без сети — из сохранённого.
// Шрифты берутся из сохранённого, если они там уже есть.
const CACHE = 'seven-chords-1';
const FILES = ['./', 'listen.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

const keep = (request, reply) => { if (reply.ok || reply.type === 'opaque') caches.open(CACHE).then(c => c.put(request, reply.clone())); return reply; };

async function fresh(request) {
  const saved = async () => (await caches.match(request, {ignoreSearch: true})) || (request.mode === 'navigate' ? caches.match('./') : undefined);
  try {
    // сеть есть, но не отвечает: через три секунды показываем сохранённое
    const reply = await Promise.race([fetch(request), new Promise((_, no) => setTimeout(no, 3000))]);
    return keep(request, reply);
  } catch (e) {
    return (await saved()) || Response.error();
  }
}
async function stored(request) {
  return (await caches.match(request)) || keep(request, await fetch(request));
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
  if (url.origin === location.origin) e.respondWith(fresh(request));
  else if (FONT.test(request.url)) e.respondWith(stored(request));
});
