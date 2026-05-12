/**
 * Service Worker — PWA 缓存层
 * 缓存 shell 资源，TTS 音频动态缓存
 */

const CACHE_NAME = 'musicio-v30';
const SHELL = ['/', '/index.html', '/style.css', '/app.js'];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE_NAME).then(c => c.addAll(SHELL))
  );
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);

  // TTS 音频：缓存优先（已生成的不再请求）
  if (url.pathname.startsWith('/tts/')) {
    e.respondWith(
      caches.match(e.request).then(cached => {
        if (cached) return cached;
        return fetch(e.request).then(res => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(e.request, clone));
          return res;
        });
      })
    );
    return;
  }

  // Shell：缓存优先
  if (SHELL.includes(url.pathname)) {
    e.respondWith(
      caches.match(e.request).then(cached => cached ?? fetch(e.request))
    );
    return;
  }

  // API 请求：网络优先
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
