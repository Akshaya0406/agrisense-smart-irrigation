
"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Sprout, Eye, EyeOff, Droplets } from "lucide-react";
import LanguageSelect from "@/components/LanguageSelect";
import { translations } from "@/lib/i18n";
import { LocalizedText } from "@/app/components/LanguageTools";
import { saveSession, getToken, API_BASE } from "@/lib/api";

export default function LoginPage() {
  const [lang, setLang] = useState("en");
  const [show, setShow] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState("");

  const router = useRouter();
  const t = translations[lang] || translations.en;

  useEffect(() => {
    const saved = localStorage.getItem("agrisense_language") || "en";
    if (translations[saved]) setLang(saved);
    const copy = translations[saved] || translations.en;
    const reason = new URLSearchParams(window.location.search).get("reason");
    if (reason === "expired") setError(copy.sessionExpired);
    else if (reason === "signin") setError(copy.signInRequired);
    else if (getToken()) router.replace("/dashboard");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  function changeLanguage(next) {
    const safe = translations[next] ? next : "en";
    setLang(safe);
    localStorage.setItem("agrisense_language", safe);
  }

  async function submit(e) {
    e.preventDefault();
    setError("");

    try {
      const response = await fetch(`${API_BASE}/api/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          password,
          remember,
        }),
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        setError(data.error || t.invalidLogin);
        return;
      }

      if (!data.token || !data.user) {
        setError(t.invalidServerResponse);
        return;
      }

      saveSession(data.token, data.user, remember);

      router.push("/dashboard");
    } catch (error) {
      console.error("Login error:", error);
      setError(t.serverConnectionError);
    }
  }

  return (
    <main className="auth-layout">
      <section className="auth-visual">
        <div className="auth-visual-inner">
          <div className="brand">
            <span className="brand-mark">
              <Sprout size={25} />
            </span>
            <span>
              <b>AgriSense</b>
              <small>{t.tagline}</small>
            </span>
          </div>

          <div className="visual-copy">
            <span className="eyebrow">{t.heroEyebrow}</span>

            <h1>
              {t.heroTitle}
              <br />
              <em>{t.heroTitleAccent}</em>
            </h1>

            <p>{t.heroDescription}</p>

            <div className="visual-stat">
              <Droplets size={22} />
              <span>
                <b>{t.featureTitle}</b>
                <small>{t.featureDescription}</small>
              </span>
            </div>
<div className="login-quote">
              <p>“{t.loginQuoteOne}”</p>
            
            </div>

            <div className="login-quote">
              <p>“{t.loginQuoteTwo}”</p>
            </div>
          </div>

          <div className="auth-bottom">
            {t.loginFooter}
          </div>
        </div>
      </section>

      <section className="auth-panel">
        <div className="auth-top">
          <Link href="/landing" className="auth-back-link">{t.backToLanding || "← Back to landing page"}</Link>
          <LanguageSelect value={lang} onChange={changeLanguage} label={t.language} />
        </div>

        <form className="auth-form" onSubmit={submit}>
          <div className="mobile-brand">
            <span className="brand-mark">
              <Sprout size={23} />
            </span>
            <b>AgriSense</b>
          </div>

          <span className="eyebrow green-text">{t.farmerAccess}</span>
          <h2>{t.welcome}</h2>
          <p className="muted">{t.loginHint}</p>

          <label className="field-label">
            {t.email}
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="farmer@example.com"
              required
            />
          </label>

          <label className="field-label">
            {t.password}
            <span className="password-wrap">
              <input
                type={show ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t.passwordPlaceholder}
                required
              />

              <button
                type="button"
                className="icon-button"
                onClick={() => setShow(!show)}
                aria-label={show ? t.hide : t.show}
              >
                {show ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </span>
          </label>

          <div className="form-options">
            <label className="check-label">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
              />
              {t.remember}
            </label>

            <button
              type="button"
              className="text-button"
              onClick={() => router.push("/forgot-password")}
            >
              {t.forgot}
            </button>
          </div>

          {error && <p className="error-message"><LocalizedText text={error} lang={lang} /></p>}

          <button className="primary-button" type="submit">
            {t.login}
            <span>&rarr;</span>
          </button>

          <p className="auth-switch">
            {t.noAccount} <Link href="/register">{t.register}</Link>
          </p>
        </form>
      </section>
    </main>
  );
}
