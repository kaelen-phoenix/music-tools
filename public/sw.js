// Service worker: guarda la app para que abra sin conexión.
// Cambiá VERSION cuando subas cambios para que los celulares se actualicen.
const VERSION = 'tiempo-v14';
const FILES = [
  './', 'index.html', 'style.css', 'app.js', 'beat-tracker.js', 'downbeat.js', 'onset-processor.js', 'mic-support.js', 'sources.js',
  'chladni.html', 'chladni.js', 'chladni-core.js', 'chladni-identify.js', 'chladni-audio.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// red primero (para recibir actualizaciones), caché si no hay conexión
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })),
  );
});
