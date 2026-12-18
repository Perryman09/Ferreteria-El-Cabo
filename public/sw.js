/*
 * Service worker mínimo para poder instalar el sistema como aplicación.
 * No guarda datos ni llamadas a Supabase: el modo sin conexión lo maneja la app (IndexedDB).
 * Solo guarda una copia de la página principal para abrir sin internet; siempre intenta la red primero,
 * así nunca queda una versión vieja.
 */
const SHELL_CACHE = 'el-cabo-shell-v1';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || req.mode !== 'navigate') return; // todo lo demás va directo a la red
  if (new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put('/', copy));
        }
        return res;
      })
      .catch(() => caches.match('/').then((r) => r || Response.error())),
  );
});
