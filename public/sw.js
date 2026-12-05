const CACHE_NAME = "notemap-shell-v2";
const APP_SHELL = ["/", "/index.html", "/manifest.webmanifest", "/pwa-icon.svg"];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys
          .filter(key => key.startsWith("notemap-shell-") && key !== CACHE_NAME)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

async function cacheResponse(request, response, cacheKey = request) {
  if (!response || !response.ok) return;
  // Clone synchronously before the browser consumes the response body.
  const responseCopy = response.clone();
  const cacheWrite = caches.open(CACHE_NAME)
    .then(cache => cache.put(cacheKey, responseCopy))
    .catch(error => {
      // A cache write must never turn a successful network response into a failed page load.
      console.warn("[NoteMap SW] Cache write failed:", error);
    });
  return cacheWrite;
}

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);

  // Never intercept API calls: authentication and application data must stay network-only.
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) event.waitUntil(cacheResponse(request, response, "/index.html"));
        return response;
      } catch {
        return (await caches.match("/index.html")) || Response.error();
      }
    })());
    return;
  }

  if (url.pathname.startsWith("/assets/") || APP_SHELL.includes(url.pathname)) {
    event.respondWith((async () => {
      const cached = await caches.match(request);
      if (cached) return cached;

      const response = await fetch(request);
      if (response.ok) event.waitUntil(cacheResponse(request, response));
      return response;
    })());
  }
});
