/* Push-only worker. Its /push/ scope avoids conflicting with the PWA worker at /. */
self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    try { payload = { body: event.data?.text() || "" }; } catch { payload = {}; }
  }

  const data = payload && typeof payload.data === "object" && payload.data ? payload.data : {};
  const title = typeof payload.title === "string" && payload.title.trim() ? payload.title : "AgriSense Alert";
  const options = {
    body: typeof payload.body === "string" && payload.body.trim() ? payload.body : "You have a new notification.",
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    tag: String(data.alertId || payload.tag || data.deliveryId || `agrisense-${Date.now()}`),
    data: { ...data, url: payload.url || data.url || "/dashboard" }
  };
  event.waitUntil((async () => {
    const receipt = async (outcome, reason = "") => {
      if (!data.deliveryId) return;
      try {
        const subscription = await self.registration.pushManager.getSubscription();
        if (!subscription?.endpoint) return;
        const url = new URL("/api/alerts/notifications/push/ack", self.location.origin);
        const options = {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ deliveryId: data.deliveryId, endpoint: subscription.endpoint, outcome, reason })
        };
        let lastError;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            const response = await fetch(url, options);
            if (response.ok) return;
            lastError = new Error(`Push receipt returned HTTP ${response.status}.`);
            if (response.status < 500 && response.status !== 429) break;
          } catch (error) {
            lastError = error;
          }
          if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
        }
        throw lastError || new Error("Push receipt could not be confirmed.");
      } catch (error) {
        console.warn("AgriSense push receipt was not confirmed:", error?.message || error);
      }
    };
    try {
      await self.registration.showNotification(title, options);
      // This confirms the browser created the notification; it cannot prove that a person saw it.
      await receipt("displayed");
    } catch (error) {
      await receipt("failed", error?.message || "showNotification failed");
      throw error;
    }
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  let target;
  try { target = new URL(event.notification.data?.url || "/dashboard", self.location.origin); }
  catch { target = new URL("/dashboard", self.location.origin); }
  if (target.origin !== self.location.origin) target = new URL("/dashboard", self.location.origin);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if ("navigate" in client) await client.navigate(target.href);
      await client.focus();
      return;
    }
    await self.clients.openWindow(target.href);
  })());
});
