/* Mr. Market: shows notifications and opens the right page when one is tapped.
   It does not store any files, so new releases load as before. The message is sent by notify/ in the data repo. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("push", e => {
  let n = {};
  try { n = e.data.json().notification || {}; } catch (err) {}
  e.waitUntil(self.registration.showNotification(n.title || "Mr. Market", {
    body: n.body || "", icon: "icons/icon-192.png", badge: "icons/badge-96.png", data: { url: n.navigate || self.registration.scope }
  }));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = new URL(e.notification.data.url, self.registration.scope);
  if (!url.href.startsWith(self.registration.scope)) return;
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).find(c => c.url.startsWith(self.registration.scope));
    if (!open) return self.clients.openWindow(url.href);
    open.postMessage({ open: url.hash || "#/" });
    return open.focus();
  })());
});
