// Makes the admin installable. Deliberately caches nothing: every launch loads the
// deployed version, and no client data is ever stored on the device.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(fetch(event.request).catch(() => new Response(
    "<!doctype html><meta name='viewport' content='width=device-width'><title>Offline</title><h1>You're offline</h1><p>Reconnect, then reopen the app.</p>",
    { headers: { "content-type": "text/html" } },
  )));
});
