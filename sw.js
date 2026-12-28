// Хранилища страницы больше нет: из-за него на айпаде застревала прежняя версия.
// Этот файл нужен только устройствам, где старое хранилище уже стоит: он стирает его, открывает свежую страницу и убирает себя.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) await caches.delete(k);
  await self.clients.claim();
  const pages = await self.clients.matchAll({type: 'window'});
  await self.registration.unregister();
  for (const p of pages) p.navigate(new URL('./?v=' + Date.now(), self.location.href).href).catch(() => {});
})()));
