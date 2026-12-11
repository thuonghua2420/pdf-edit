const CACHE_VERSION = "3f53703bd4";
const APP_CACHE = `support-pdf-app-${CACHE_VERSION}`;
const RUNTIME_CACHE = `support-pdf-runtime-${CACHE_VERSION}`;

const PRECACHE_ASSETS = [
  "/",
  "/assets/index-BCUrWhlx.css",
  "/assets/index-DId-kFZ8.js",
  "/assets/pdf.worker.min-yatZIOMy.mjs",
  "/icons/apple-touch-icon.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-192.png",
  "/icons/icon-maskable-512.png",
  "/icons/icon.svg",
  "/index.html",
  "/manifest.webmanifest"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(APP_CACHE).then((cache) =>
      Promise.allSettled(
        PRECACHE_ASSETS.map((url) =>
          cache.add(new Request(url, { cache: "reload" })).catch(() => undefined),
        ),
      ),
    ),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("support-pdf-") && key !== APP_CACHE && key !== RUNTIME_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

async function cacheFirst(request, cacheName) {
  const cached = await caches.match(request);
  if (cached) {
    return cached;
  }
  const response = await fetch(request);
  if (response && response.ok) {
    const cache = await caches.open(cacheName);
    cache.put(request, response.clone()).catch(() => undefined);
  }
  return response;
}

async function networkFirst(request, cacheName, fallbackUrl) {
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      const cache = await caches.open(cacheName);
      cache.put(request, response.clone()).catch(() => undefined);
    }
    return response;
  } catch {
    const cached = await caches.match(request);
    if (cached) {
      return cached;
    }
    if (fallbackUrl) {
      const fallback = await caches.match(fallbackUrl);
      if (fallback) {
        return fallback;
      }
    }
    throw new Error("Offline");
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  // Không chặn các đường dẫn nội bộ của Vite dev server
  if (
    url.pathname.startsWith("/@")
    || url.pathname.startsWith("/src/")
    || url.pathname.startsWith("/node_modules/")
  ) {
    return;
  }

  // Điều hướng trang chính: ưu tiên mạng để nhận bản mới, offline thì dùng cache
  if (request.mode === "navigate") {
    event.respondWith(
      networkFirst(request, APP_CACHE, "/index.html").catch(() => caches.match("/")),
    );
    return;
  }

  // Font & danh sách font từ máy chủ: lưu đệm để dùng ngoại tuyến
  if (url.pathname === "/api/font") {
    event.respondWith(cacheFirst(request, RUNTIME_CACHE));
    return;
  }
  if (url.pathname === "/api/fonts") {
    event.respondWith(
      networkFirst(request, RUNTIME_CACHE).catch(
        () => new Response(JSON.stringify({ fonts: [] }), { headers: { "Content-Type": "application/json" } }),
      ),
    );
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    return;
  }

  // Tài nguyên tĩnh (JS, CSS, PDF worker, icon, manifest)
  if (
    url.pathname.startsWith("/assets/")
    || url.pathname.startsWith("/icons/")
    || url.pathname === "/manifest.webmanifest"
  ) {
    event.respondWith(cacheFirst(request, APP_CACHE));
  }
});
