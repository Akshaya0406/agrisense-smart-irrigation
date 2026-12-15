"use client";

import { useEffect } from "react";
import { translations } from "@/lib/i18n";

export default function PWARegister() {
  useEffect(() => {
    const syncLanguage = () => {
      const saved = localStorage.getItem("agrisense_language") || "en";
      const language = translations[saved] ? saved : "en";
      document.documentElement.lang = language;
      document.title = `${translations[language].appName} | ${translations[language].tagline}`;
      const manifest = document.querySelector('link[rel="manifest"]');
      if (manifest) manifest.href = language === "en" ? "/manifest.webmanifest" : `/manifest.${language}.webmanifest`;
    };
    syncLanguage();
    window.addEventListener("agrisense:language-changed", syncLanguage);
    if (!("serviceWorker" in navigator)) return () => window.removeEventListener("agrisense:language-changed", syncLanguage);

    // A production worker can remain installed while using `next dev`; remove it
    // there so cached production chunks cannot be mixed with the dev bundle.
    if (process.env.NODE_ENV !== "production") {
      // Preserve the separate /push/ worker and its browser subscription.
      navigator.serviceWorker.getRegistration("/")
        .then((registration) => registration?.unregister())
        .catch((error) => console.warn("AgriSense development service worker cleanup failed:", error));
      return () => window.removeEventListener("agrisense:language-changed", syncLanguage);
    }

    const hadController = Boolean(navigator.serviceWorker.controller);
    let refreshing = false;
    const onControllerChange = () => {
      if (hadController && !refreshing) {
        refreshing = true;
        window.location.reload();
      }
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then((registration) => registration.update())
      .catch((error) => console.warn("AgriSense service worker registration/update failed:", error));

    return () => {
      window.removeEventListener("agrisense:language-changed", syncLanguage);
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
    };
  }, []);

  return null;
}