"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import LanguageSelect from "@/components/LanguageSelect";
import { translations } from "@/lib/i18n";
import { LocalizedText } from "@/app/components/LanguageTools";
import { API_BASE } from "@/lib/api";

export default function ResetPasswordPage() {
  const router = useRouter();
  const [token, setToken] = useState("");
  useEffect(() => { setToken(new URLSearchParams(window.location.search).get("token") || ""); }, []);
  const [password,setPassword] = useState(""); const [confirm,setConfirm] = useState("");
  const [error,setError] = useState(""); const [busy,setBusy] = useState(false);
  const [lang,setLang] = useState("en");
  const t = translations[lang] || translations.en;
  useEffect(() => {
    const saved = localStorage.getItem("agrisense_language") || "en";
    if (translations[saved]) setLang(saved);
    document.documentElement.lang = translations[saved] ? saved : "en";
  }, []);
  async function submit(e) {
    e.preventDefault(); setError("");
    if (password.length < 8) return setError(t.passwordMinLength);
    if (password !== confirm) return setError(t.passwordMismatch);
    setBusy(true);
    try {
      const response=await fetch(`${API_BASE}/api/auth/reset-password`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token,password})});
      const data=await response.json().catch(()=>({}));
      if(!response.ok) throw new Error(data.error || "Password reset failed.");
      router.replace("/login?passwordReset=1");
    } catch(err) { setError(err.message || "Unable to reset password."); }
    finally { setBusy(false); }
  }
  return <main className="register-page"><header className="register-header"><Link href="/login" className="brand"><b>AgriSense</b></Link><LanguageSelect value={lang} onChange={(next) => { setLang(next); localStorage.setItem("agrisense_language", next); document.documentElement.lang = next; }} label={t.language} /></header><section className="register-card" style={{maxWidth:520,margin:"8vh auto"}}>
    <div className="register-heading"><span className="eyebrow green-text">{t.secureRecovery}</span><h1>{t.setNewPassword}</h1><p className="muted">{t.choosePasswordHint}</p></div>
    {!token ? <p className="error-message">{t.invalidResetLink}</p> : <form onSubmit={submit}>
      <label className="field-label">{t.newPassword}<input type="password" value={password} onChange={e=>setPassword(e.target.value)} minLength={8} required /></label>
      <label className="field-label">{t.confirmNewPassword}<input type="password" value={confirm} onChange={e=>setConfirm(e.target.value)} minLength={8} required /></label>
      {error && <p className="error-message"><LocalizedText text={error} lang={lang} /></p>}
      <button className="primary-button register-submit" disabled={busy}>{busy ? t.updating : t.updatePassword}<span>&rarr;</span></button>
    </form>}
    <p className="auth-switch"><Link href="/login">{t.backToLogin}</Link></p>
  </section></main>;
}
