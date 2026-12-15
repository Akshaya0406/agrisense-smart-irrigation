"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Sprout, Eye, EyeOff } from "lucide-react";
import LanguageSelect from "@/components/LanguageSelect";
import { translations } from "@/lib/i18n";
import { LocalizedText } from "@/app/components/LanguageTools";
import { API_BASE } from "@/lib/api";

export default function RegisterPage() {
  const [lang, setLang] = useState("en");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const t = translations[lang] || translations.en;

  useEffect(() => {
    const saved = localStorage.getItem("agrisense_language") || "en";
    if (translations[saved]) {
      setLang(saved);
      setForm((old) => old.preferredLanguage === "en" ? { ...old, preferredLanguage: saved } : old);
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  function changeLanguage(next) {
    const safe = translations[next] ? next : "en";
    setLang(safe);
    localStorage.setItem("agrisense_language", safe);
  }

  const [form, setForm] = useState({
    name: "",
    email: "",
    mobile: "",
    password: "",
    confirm: "",
    preferredLanguage:"en"
  });

  const update = (key, value) => setForm(old => ({ ...old, [key]: value }));

  
async function submit(e) {
  e.preventDefault();
  setError("");

  if (!form.name.trim() || !form.email.trim() || !form.password || !form.confirm) {
    setError(t.required);
    return;
  }

  if (form.password.length < 8 || !/[A-Za-z]/.test(form.password) || !/[0-9]/.test(form.password)) {
    setError(t.passwordRequirements);
    return;
  }

  if (form.password !== form.confirm) {
    setError(t.passwordMismatch);
    return;
  }

  setBusy(true);

  try {
    const response = await fetch(`${API_BASE}/api/auth/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        name: form.name.trim(),
        email: form.email.trim().toLowerCase(),
        mobile: form.mobile.trim(),
        password: form.password,
        preferredLanguage: form.preferredLanguage
      })
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      setError(data.error || t.registrationFailed.replace("{{status}}", response.status));
      return;
    }

    router.push("/login?registered=1");

  } catch (error) {
    console.error("Registration error:", error);
    setError(t.registrationConnectionError);
  } finally {
    setBusy(false);
  }
}


  return (
    <main className="register-page">
      <header className="register-header">
        <Link href="/login" className="brand">
          <span className="brand-mark"><Sprout size={23} /></span>
          <span><b>AgriSense</b><small>{t.tagline}</small></span>
        </Link>
        <Link href="/landing" className="auth-back-link">{t.backToLanding || "← Back to landing page"}</Link>
        <LanguageSelect value={lang} onChange={changeLanguage} label={t.language} />
      </header>

      <section className="register-card">
        <div className="register-heading">
          <span className="eyebrow green-text">{t.registerEyebrow}</span>
          <h1>{t.createAccount}</h1>
          <p className="muted">{t.registerDescription}</p>
        </div>

        <form onSubmit={submit}>
          <div className="form-grid">
            <label className="field-label">
              {t.fullName} *
              <input value={form.name} onChange={e => update("name", e.target.value)} required placeholder={t.namePlaceholder} />
            </label>

            <label className="field-label">
              {t.email} *
              <input type="email" value={form.email} onChange={e => update("email", e.target.value)} required placeholder="farmer@example.com" />
            </label>

            <label className="field-label">
              {t.mobile}
              <input type="tel" value={form.mobile} onChange={e => update("mobile", e.target.value)} placeholder={t.mobilePlaceholder} />
            </label>
            <label className="field-label">
  {t.preferredLanguage} *
  <select
    value={form.preferredLanguage}
    onChange={e => update("preferredLanguage", e.target.value)}
    required
  >
    <option value="en">English</option>
    <option value="hi">हिन्दी (Hindi)</option>
    <option value="kn">ಕನ್ನಡ (Kannada)</option>
  </select>
</label>

            <label className="field-label">
              {t.password} *
              <span className="password-wrap">
                <input
                  type={show ? "text" : "password"}
                  value={form.password}
                  onChange={e => update("password", e.target.value)}
                  required
                  minLength="8"
                  placeholder={t.passwordRulesPlaceholder}
                />
                <button type="button" className="icon-button" aria-label={show ? t.hide : t.show} onClick={() => setShow(!show)}>
                  {show ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </span>
            </label>

            <label className="field-label">
              {t.confirmPassword} *
              <input
                type="password"
                value={form.confirm}
                onChange={e => update("confirm", e.target.value)}
                required
                placeholder={t.confirmPasswordPlaceholder}
              />
            </label>
          </div>

          {error && <p className="error-message"><LocalizedText text={error} lang={lang} /></p>}

          <button className="primary-button register-submit" type="submit" disabled={busy}>
            {busy ? t.creatingAccount : t.register}
            <span>&rarr;</span>
          </button>
        </form>

        <p className="auth-switch">
          {t.haveAccount} <Link href="/login">{t.login}</Link>
        </p>
      </section>
    </main>
  );
}
