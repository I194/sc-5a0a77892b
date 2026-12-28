// Работа без интернета: страница и её файлы хранятся на устройстве.
// Всё берётся с сайта; сохранённое показываем, только если сети нет или сайт долго молчит.
// Ответ, который пришёл позже ожидания, всё равно сохраняется: следующий запуск откроет уже его, прежняя версия не застревает.
const CACHE = 'seven-chords-3';
const FILES = ['./', 'listen.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
const WAIT = 10000, WAIT_UPDATE = 30000;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, {cache: 'no-store'})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => e.waitUntil((async () => {
  const old = (await caches.keys()).filter(k => k !== CACHE);
  for (const k of old) await caches.delete(k);
  await self.clients.claim();
  // на устройстве было прежнее хранилище, и открытая страница могла прийти из него: открываем свежую
  if (old.length) for (const p of await self.clients.matchAll({type: 'window'})) p.navigate(new URL('./?v=' + Date.now(), self.location.href).href).catch(() => {});
})()));

// Свой файл хранится под адресом без «?v=…»: метка версии нужна только чтобы сервер отдал свежее.
const plain = url => { const u = new URL(url); u.search = ''; return u.href; };

function fresh(e) {
  const request = e.request;
  const net = fetch(request.url, {cache: 'no-store'}).then(async reply => {
    if (reply.ok && !reply.redirected) { const copy = reply.clone(); await (await caches.open(CACHE)).put(plain(request.url), copy).catch(() => {}); }
    return reply;
  });
  e.waitUntil(net.catch(() => {}));
  // страница сама перешла на новую версию («?v=…»): прежняя пока на экране, поэтому ждём дольше
  const wait = request.mode === 'navigate' && /[?&]v=/.test(request.url) ? WAIT_UPDATE : WAIT;
  return Promise.race([net, new Promise((_, no) => setTimeout(no, wait))]).catch(async () =>
    (await caches.match(plain(request.url))) || (request.mode === 'navigate' && (await caches.match('./'))) || net);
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
  if (url.origin === location.origin) { if (!/\/version\.json$/.test(url.pathname)) e.respondWith(fresh(e)); }
  else if (FONT.test(request.url)) e.respondWith(stored(request));
});
