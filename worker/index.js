self.addEventListener("push", (event) => {
  let payload = {};

  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = {
      body: event.data ? event.data.text() : ""
    };
  }

  const title = payload.title || "AgriSense Alert";

  const options = {
    body: payload.body || "You have a new notification.",
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    tag: payload.data?.alertId || payload.tag || "agrisense-alert",
    timestamp: Number.isFinite(Date.parse(payload.data?.alertAt)) ? Date.parse(payload.data.alertAt) : Date.now(),
    data: {
      ...(payload.data || {}),
      url: payload.url || payload.data?.url || "/dashboard"
    }
  };

  event.waitUntil(
    self.registration.showNotification(title, options)
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const target = new URL(
    event.notification.data?.url || "/dashboard",
    self.location.origin
  );

  if (target.origin !== self.location.origin) return;

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true
      });

      for (const client of windows) {
        if ("navigate" in client) {
          await client.navigate(target.href);
        }
        await client.focus();
        return;
      }

      await self.clients.openWindow(target.href);
    })()
  );
});
