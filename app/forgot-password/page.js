"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Sprout, ArrowLeft } from "lucide-react";
import LanguageSelect from "@/components/LanguageSelect";
import { translations } from "@/lib/i18n";
import { LocalizedText } from "@/app/components/LanguageTools";
import { API_BASE } from "@/lib/api";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [lang, setLang] = useState("en");
  const t = translations[lang] || translations.en;
  useEffect(() => {
    const saved = localStorage.getItem("agrisense_language") || "en";
    if (translations[saved]) setLang(saved);
    document.documentElement.lang = translations[saved] ? saved : "en";
  }, []);

  async function submit(e) {
    e.preventDefault(); setError(""); setMessage(""); setBusy(true);
    try {
      const response = await fetch(`${API_BASE}/api/auth/forgot-password`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim().toLowerCase() })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Request failed (HTTP ${response.status}).`);
      setMessage(data.message || "If the email is registered, reset instructions will be sent.");
    } catch (err) {
      setError(err.message || "Unable to request a password reset.");
    } finally { setBusy(false); }
  }

  return <main className="register-page">
    <header className="register-header"><Link href="/login" className="brand"><span className="brand-mark"><Sprout size={23}/></span><span><b>AgriSense</b><small>{t.tagline}</small></span></Link><LanguageSelect value={lang} onChange={(next) => { setLang(next); localStorage.setItem("agrisense_language", next); document.documentElement.lang = next; }} label={t.language} /></header>
    <section className="register-card" style={{maxWidth:520}}>
      <div className="register-heading"><span className="eyebrow green-text">{t.passwordRecovery}</span><h1>{t.forgotPassword}</h1><p className="muted">{t.forgotPasswordHint}</p></div>
      <form onSubmit={submit}>
        <label className="field-label">{t.email}<input type="email" value={email} onChange={e=>setEmail(e.target.value)} required placeholder="farmer@example.com" /></label>
        {error && <p className="error-message"><LocalizedText text={error} lang={lang} /></p>}
        {message && <p role="status" style={{color:"var(--green-dark)",marginTop:12}}><LocalizedText text={message} lang={lang} /></p>}
        <button className="primary-button register-submit" type="submit" disabled={busy}>{busy ? t.sending : t.sendResetLink}<span>&rarr;</span></button>
      </form>
      <p className="auth-switch"><Link href="/login"><ArrowLeft size={14} style={{display:"inline",verticalAlign:"middle"}}/> {t.backToLogin}</Link></p>
    </section>
  </main>;
}
