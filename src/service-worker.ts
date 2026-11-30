import { clientsClaim } from "workbox-core";
import { ExpirationPlugin } from "workbox-expiration";
import {
  createHandlerBoundToURL,
  precacheAndRoute,
  type PrecacheEntry,
} from "workbox-precaching";
import { registerRoute } from "workbox-routing";
import { StaleWhileRevalidate } from "workbox-strategies";

declare const self: ServiceWorkerGlobalScope & {
  readonly __WB_MANIFEST: Array<PrecacheEntry | string>;
};

clientsClaim();
precacheAndRoute(self.__WB_MANIFEST);

// A replacement requires every open client to understand workspace generations.
self.addEventListener("message", (event) => {
  if (event.data !== "todopwa:check-restore-clients:v1") return;
  const reply = event.ports[0];
  if (!reply) return;
  event.waitUntil((async () => {
    try {
      const clients = (await self.clients.matchAll({ type: "window", includeUncontrolled: true }))
        .filter((client) => client.url.startsWith(self.registration.scope));
      const verified = await Promise.all(clients.map((client) => new Promise<boolean>((resolve) => {
        const channel = new MessageChannel();
        const finish = (value: boolean) => { clearTimeout(timer); channel.port1.close(); resolve(value); };
        const timer = setTimeout(() => finish(false), 1500);
        channel.port1.onmessage = (response) => finish(response.data === "todopwa:restore-client:v1");
        try { client.postMessage("todopwa:restore-client-version:v1", [channel.port2]); }
        catch { finish(false); }
      })));
      reply.postMessage(verified.every(Boolean));
    } catch {
      reply.postMessage(false);
    }
  })());
});

const appShellUrl = new URL("index.html", self.registration.scope).pathname;
const fileExtensionRegexp = new RegExp("/[^/?]+\\.[^/]+$");

registerRoute(
  ({ request, url }) => {
    if (request.mode !== "navigate") {
      return false;
    }

    if (url.pathname.startsWith("/_")) {
      return false;
    }

    if (url.pathname.match(fileExtensionRegexp)) {
      return false;
    }

    return true;
  },
  createHandlerBoundToURL(appShellUrl)
);

registerRoute(
  ({ url }) =>
    url.origin === self.location.origin && url.pathname.endsWith(".png"),
  new StaleWhileRevalidate({
    cacheName: "images",
    plugins: [new ExpirationPlugin({ maxEntries: 50 })],
  })
);
