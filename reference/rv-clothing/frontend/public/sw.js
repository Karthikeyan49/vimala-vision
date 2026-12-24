/*
 * Offline app shell for the shop / stall POS (SRS §7.2, NFR offline).
 *
 * - Page loads: network first, falling back to the last cached index.html, so
 *   /sales/pos still opens when the stall's connection drops.
 * - Hashed build files (/assets/*), icons and the logo: cache first — a build file's name
 *   never changes content; the icons and logo are renewed by raising the cache names.
 * - The API is never cached here. Offline bills live in the POS queue
 *   (localStorage) and reach the server through POST /pos/sync.
 */
const SHELL = "rv-erp-shell-v2";
const ASSETS = "rv-erp-assets-v2";
// Raise both names whenever this list or an icon changes. Every file here must exist: one missing file stops the update.
const PRECACHE = ["/", "/index.html", "/manifest.webmanifest", "/icons/icon-192.png", "/rv-logo.svg", "/rv-logo-white.svg", "/rv-mark.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== ASSETS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api")) return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          // Copied before it is handed over: a page that has been read can no longer be copied, and the old one would stay.
          if (res.ok) { const copy = res.clone(); event.waitUntil(caches.open(SHELL).then((c) => c.put("/index.html", copy))); }
          return res;
        })
        .catch(() => caches.match("/index.html").then((hit) => hit || Response.error())),
    );
    return;
  }

  if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/icons/") || /^\/rv-[a-z-]+\.svg$/.test(url.pathname)) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(ASSETS).then((c) => c.put(req, copy)); }
        return res;
      })),
    );
  }
});
