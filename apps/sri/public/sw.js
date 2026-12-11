// Minimal service worker: makes the app installable. It deliberately caches NOTHING, so prices, candles and news
// are never served from an old copy. (Model files are cached by the browser's own Cache Storage via Transformers.js.)
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});

// Tapping a notification brings the app to the front (or opens it).
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) { if ("focus" in c) return c.focus(); }
    if (self.clients.openWindow) return self.clients.openWindow("/");
  })());
});
