"use client";

import { useEffect, useRef, useState } from "react";
import { Children, cloneElement, isValidElement } from "react";
import { Languages, Volume2, VolumeX } from "lucide-react";
import { api } from "@/lib/api";
import { translations } from "@/lib/i18n";

const LOCALE = { en: "en-IN", hi: "hi-IN", kn: "kn-IN" };
const translationCache = new Map();
const pendingTranslations = new Map();

async function requestTranslation(text, language) {
  if (!text?.trim() || language === "en") return text?.trim() || "";
  const key = `${language}\u0000${text.trim()}`;
  if (translationCache.has(key)) return translationCache.get(key);
  if (pendingTranslations.has(key)) return pendingTranslations.get(key);
  const pending = api("/api/irrigation/assistant/translate", {
    method: "POST", body: { text: text.trim(), sourceLanguage: "en", language }
  }).then((result) => {
    if (!result?.text?.trim()) throw new Error("Translation was empty.");
    translationCache.set(key, result.text.trim());
    return result.text.trim();
  }).finally(() => pendingTranslations.delete(key));
  pendingTranslations.set(key, pending);
  return pending;
}

/** On-demand Sarvam translation and speech for dynamic farm advice and alerts. */
export function LanguageTools({ text, lang = "en", translateOnLoad = false }) {
  const t = translations[lang] || translations.en;
  const [translated, setTranslated] = useState("");
  const [busy, setBusy] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [message, setMessage] = useState("");
  const audioRef = useRef(null);
  const urlRef = useRef(null);

  useEffect(() => () => {
    audioRef.current?.pause();
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    if (typeof window !== "undefined" && window.speechSynthesis) window.speechSynthesis.cancel();
  }, []);

  useEffect(() => {
    setTranslated("");
    setMessage("");
    if (!translateOnLoad || lang === "en" || !text?.trim()) return undefined;
    let current = true;
    const key = `${lang}\u0000${text.trim()}`;
    if (translationCache.has(key)) {
      setTranslated(translationCache.get(key));
      return undefined;
    }
    requestTranslation(text, lang).then((result) => {
      if (current) setTranslated(result);
    }).catch((error) => {
      if (current) setMessage(error.status === 503 ? t.sarvamUnavailable : t.translationUnavailable);
    });
    return () => { current = false; };
  }, [text, lang, translateOnLoad, t.sarvamUnavailable, t.translationUnavailable]);

  async function translateText() {
    if (!text?.trim()) return;
    if (lang === "en") return text.trim();
    return requestTranslation(text, lang);
  }

  async function translate() {
    setBusy(true);
    setMessage("");
    try { setTranslated(await translateText()); }
    catch (error) { setMessage(error.status === 503 ? t.sarvamUnavailable : (error.message || t.translationUnavailable)); }
    finally { setBusy(false); }
  }

  async function speak() {
    let content = translated || text;
    let contentLanguage = translated || lang === "en" ? lang : "en";
    setBusy(true);
    setMessage("");
    try {
      if (!translated && lang !== "en") {
        try {
          content = await translateText();
          contentLanguage = lang;
          setTranslated(content);
        } catch (translationError) {
          content = text;
          contentLanguage = "en";
          setMessage(translationError.status === 503 ? t.sarvamUnavailable : (translationError.message || t.translationUnavailable));
        }
      }
      const generated = await api("/api/irrigation/assistant/text-to-speech", {
        method: "POST", body: { text: content, language: contentLanguage }
      });
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      const bytes = Uint8Array.from(atob(generated.audio), (char) => char.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: generated.contentType || "audio/wav" }));
      urlRef.current = url;
      const audio = new Audio(url);
      audioRef.current = audio;
      audio.onended = stop;
      audio.onerror = () => { setSpeaking(false); setMessage(t.voiceFailed); };
      await audio.play();
      setSpeaking(true);
    } catch (error) {
      // Keep an accessible native voice fallback when Sarvam credentials are unavailable.
      if (typeof window !== "undefined" && window.speechSynthesis && content) {
        const utterance = new SpeechSynthesisUtterance(content);
        utterance.lang = LOCALE[contentLanguage] || LOCALE.en;
        utterance.onend = () => setSpeaking(false);
        utterance.onerror = () => { setSpeaking(false); setMessage(error.message || t.voiceFailed); };
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(utterance);
        setSpeaking(true);
      } else setMessage(error.message || t.voiceUnavailable);
    } finally {
      setBusy(false);
    }
  }

  function stop() {
    audioRef.current?.pause();
    audioRef.current = null;
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    if (typeof window !== "undefined" && window.speechSynthesis) window.speechSynthesis.cancel();
    setSpeaking(false);
  }

  return (
    <div className="ag-language-tools">
      <div className="ag-language-tool-actions">
        {lang !== "en" && <button type="button" className="text-button" onClick={translate} disabled={busy}>
          <Languages size={14} /> {busy ? t.translating : t.translateAlert}
        </button>}
        <button type="button" className="text-button" onClick={speaking ? stop : speak} disabled={busy}>
          {speaking ? <VolumeX size={14} /> : <Volume2 size={14} />} {speaking ? t.stopSpeaking : t.readAloud}
        </button>
      </div>
      {lang !== "en" && (translated || translateOnLoad) && <p className="ag-language-translation" lang={LOCALE[lang]}>{translated || text}</p>}
      {message && <small role="status">{message}</small>}
    </div>
  );
}

/** Displays backend or generated English text in the selected app language. */
export function LocalizedText({ text, lang, as = "span", className, ...props }) {
  const [preferred, setPreferred] = useState(lang || "en");
  const [display, setDisplay] = useState(String(text ?? ""));
  useEffect(() => {
    const sync = () => {
      const saved = localStorage.getItem("agrisense_language");
      setPreferred(lang || (saved === "hi" || saved === "kn" ? saved : "en"));
    };
    sync();
    window.addEventListener("agrisense:language-changed", sync);
    return () => window.removeEventListener("agrisense:language-changed", sync);
  }, [lang]);
  useEffect(() => {
    let active = true;
    const source = String(text ?? "");
    setDisplay(source);
    if (preferred === "en" || !source.trim()) return () => { active = false; };
    const staticKey = Object.keys(translations.en).find((key) => translations.en[key] === source);
    if (staticKey && translations[preferred]?.[staticKey]) {
      setDisplay(translations[preferred][staticKey]);
      return () => { active = false; };
    }
    if (Object.values(translations[preferred] || {}).includes(source)) return () => { active = false; };
    requestTranslation(source, preferred).then((result) => {
      if (active) setDisplay(result);
    }).catch(() => { /* Keep the backend text visible when translation is unavailable. */ });
    return () => { active = false; };
  }, [text, preferred]);
  const Tag = as;
  return <Tag className={className} lang={LOCALE[preferred] || LOCALE.en} {...props}>{display}</Tag>;
}

/** Recursively localizes plain copy inside shared status and empty-state components. */
export function LocalizedContent({ children, lang }) {
  return Children.map(children, (child, index) => {
    if (typeof child === "string" && child.trim()) return <LocalizedText key={index} text={child} lang={lang} />;
    if (isValidElement(child) && child.props.children != null) {
      return cloneElement(child, { key: child.key ?? index, children: <LocalizedContent lang={lang}>{child.props.children}</LocalizedContent> });
    }
    return child;
  });
}
