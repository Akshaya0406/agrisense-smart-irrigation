
"use client";
import { useEffect, useState } from "react";
import { translations } from "@/lib/i18n";
import LanguageSelect from "@/components/LanguageSelect";

export default function OfflinePage() {
  const [lang, setLang] = useState("en");
  useEffect(() => {
    const saved = localStorage.getItem("agrisense_language") || "en";
    if (translations[saved]) setLang(saved);
    document.documentElement.lang = translations[saved] ? saved : "en";
  }, []);
  const t = translations[lang] || translations.en;
  return (
    <main style={{
      minHeight: "100vh",
      display: "grid",
      placeItems: "center",
      padding: 24,
      boxSizing: "border-box",
      color: "#173b26",
      background: "#f4f8f4",
      fontFamily: "system-ui, sans-serif"
    }}>
      <section style={{
        width: "min(100%, 440px)",
        padding: 28,
        borderRadius: 20,
        background: "#fff",
        boxShadow: "0 12px 32px #123b1e18"
      }}>
        <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
          <LanguageSelect value={lang} onChange={(next) => { setLang(next); localStorage.setItem("agrisense_language", next); document.documentElement.lang = next; }} label={t.language} />
        </div>
        <h1 style={{ color: "#14532d", fontSize: "1.5rem" }}>
          {t.offlineTitle}
        </h1>
        <p style={{ lineHeight: 1.6, color: "#526357" }}>
          {t.offlineDescription}
        </p>
        <a href="/landing" style={{
          display: "inline-block",
          marginTop: 8,
          padding: "12px 18px",
          borderRadius: 10,
          color: "#fff",
          background: "#166534",
          fontWeight: 700,
          textDecoration: "none"
        }}>
          {t.tryAgain}
        </a>
      </section>
    </main>
  );
}
