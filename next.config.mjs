import withPWAInit from "next-pwa";

const withPWA = withPWAInit({
  dest: "public",
  register: false,
  skipWaiting: true,
  clientsClaim: true,
  cleanupOutdatedCaches: true,
  disable: process.env.NODE_ENV === "development",
  fallbacks: { document: "/offline" },
  // Do not use next-pwa's default rules: they cache same-origin /api responses.
  // Keep only navigations and public/static assets in runtime caches.
  runtimeCaching: [
    {
      urlPattern: ({ url, request }) =>
        url.origin === self.origin && request.mode === "navigate" && !url.pathname.startsWith("/api/"),
      handler: "NetworkFirst",
      options: {
        cacheName: "app-pages",
        networkTimeoutSeconds: 3,
        expiration: { maxEntries: 32, maxAgeSeconds: 24 * 60 * 60 },
      },
    },
    {
      urlPattern: ({ url, request }) =>
        url.origin === self.origin &&
        ["script", "style", "font", "image"].includes(request.destination) &&
        (url.pathname.startsWith("/_next/static/") ||
          url.pathname.startsWith("/icons/") ||
          url.pathname.startsWith("/screenshots/") ||
          url.pathname === "/icon.svg" ||
          url.pathname.startsWith("/manifest.")),
      handler: "StaleWhileRevalidate",
      options: {
        cacheName: "public-static-assets",
        expiration: { maxEntries: 80, maxAgeSeconds: 7 * 24 * 60 * 60 },
      },
    },
  ],
  buildExcludes: [/app-build-manifest\.json$/],
});

const backendUrl = process.env.BACKEND_URL || "http://localhost:4000";

const nextConfig = {
  output: "standalone",
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${backendUrl}/api/:path*` }
    ];
  }
};

export default withPWA(nextConfig);
