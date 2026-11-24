/// <reference lib="webworker" />
// Service worker: makes the app installable and quick to start from the home screen.
// Screens and static files are cached; data (/api) is never cached, so everything shown is always live.
const sw = self as unknown as ServiceWorkerGlobalScope;
const VERSION: string = "__BUILD_VERSION__";
const DEV: boolean = ("__DEV__" as string) === "true";
const CACHE = `ngfm-shell-${VERSION}`;
const SHELL = ["/", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png"];

sw.addEventListener("install", (event) => {
  event.waitUntil((DEV ? Promise.resolve() : caches.open(CACHE).then((c) => c.addAll(SHELL))).then(() => sw.skipWaiting()));
});

sw.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("ngfm-shell-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => sw.clients.claim()),
  );
});

sw.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  // In development Vite serves fresh modules; live data and the event stream are never cached.
  if (DEV || req.method !== "GET" || url.origin !== sw.location.origin || url.pathname.startsWith("/api/")) return;
  if (req.mode === "navigate") {
    // Screens: network first (always the latest), falling back to the cached shell when offline.
    event.respondWith(
      fetch(req).then((res) => {
        const copy = res.clone();
        void caches.open(CACHE).then((c) => c.put("/", copy));
        return res;
      }).catch(async () => (await caches.match("/")) ?? Response.error()),
    );
    return;
  }
  // Hashed build assets and icons: cache first.
  event.respondWith(
    caches.match(req).then((hit) => hit ?? fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        void caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return res;
    })),
  );
});
