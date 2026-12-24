// Service worker: guarda la app completa para abrirla sin conexión. No guarda datos:
// el árbol vive en IndexedDB y las respuestas de Supabase pasan directo.
// __FILES__ y __VERSION__ los completa vite.config.ts al construir.

const CACHE = 'geneatree-__VERSION__';
const FILES = __FILES__;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

// La versión nueva espera a que se cierre la ventana o se pulse «Actualizar» (que recarga):
// así no se mezclan archivos de dos versiones.
self.addEventListener('message', (event) => {
  if (event.data === 'activar') void self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('geneatree-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  const path = event.request.mode === 'navigate' && !FILES.includes(url.pathname) ? '/' : url.pathname;
  event.respondWith(
    caches
      .open(CACHE)
      .then((c) => c.match(path))
      .then((hit) => hit ?? fetch(event.request)),
  );
});
