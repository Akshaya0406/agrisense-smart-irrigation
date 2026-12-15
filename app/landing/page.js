"use client";
import { useEffect, useState } from "react";
import Image from "next/image";
import "./landing.css";
import LanguageSelect from "@/components/LanguageSelect";
import { translations } from "@/lib/i18n";


const features = [
  {
    number: "01",
    title: "landingFeatureSoil",
    description: "landingFeatureSoilDescription",
    image: "https://images.unsplash.com/photo-1500382017468-9049fed747ef?w=900&q=85",
  },
  {
    number: "02",
    title: "landingFeatureIrrigation",
    description: "landingFeatureIrrigationDescription",
    image: "https://images.unsplash.com/photo-1499529112087-3cb3b73cec95?w=900&q=85",
  },
  {
    number: "03",
    title: "landingFeatureAI",
    description: "landingFeatureAIDescription",
    image: "https://images.unsplash.com/photo-1464226184884-fa280b87c399?w=900&q=85",
  },
];

export default function LandingPage() {
  const [lang, setLang] = useState("en");
  useEffect(() => {
    const saved = localStorage.getItem("agrisense_language") || "en";
    if (translations[saved]) setLang(saved);
    document.documentElement.lang = saved;
  }, []);
  const t = translations[lang] || translations.en;
  return (
    <main className="agri-page">
      <header className="agri-header">
        <a href="/landing" className="agri-brand">
          <svg className="brand-icon" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label={t.appName}>
  <path d="M32 54V30" stroke="#a9cf91" strokeWidth="4" strokeLinecap="round"/>
  <path d="M32 31C19 31 12 23 12 12C25 12 32 19 32 31Z" stroke="#a9cf91" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"/>
  <path d="M32 25C32 13 40 7 53 7C53 20 45 27 32 25Z" stroke="#a9cf91" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"/>
  <path d="M19 54H45" stroke="#a9cf91" strokeWidth="4" strokeLinecap="round"/>
</svg>
          <span>
            <strong>AgriSense</strong>
            <small>{t.landingBrandLabel}</small>
          </span>
        </a>

        <nav className="agri-nav">
          <a href="#home">{t.landingHome}</a>
          <a href="#features">{t.landingFeatures}</a>
          <a href="#how-it-works">{t.landingHow}</a>
          <a href="#technology">{t.landingTechnology}</a>
          <a href="#about">{t.landingAbout}</a>
        </nav>

        <div className="header-actions">
          <LanguageSelect value={lang} onChange={(next) => { setLang(next); localStorage.setItem("agrisense_language", next); document.documentElement.lang = next; }} label={t.language} />
          <a className="login-link" href="/login">{t.landingLogin}</a>
          <a className="register-button" href="/register">{t.landingRegister} <span>↗</span></a>
        </div>
      </header>

      <section className="agri-hero" id="home">
        <div className="hero-overlay"></div>
        <div className="hero-content">
          <span className="hero-tag">✦ &nbsp; {t.landingHeroEyebrow}</span>
          <h1>
            {t.landingHeroTitle}
            <br />
            <span>{t.landingGrow}</span>
          </h1>
          <p>
            {t.landingHeroDescription}
          </p>
          <div className="hero-actions">
            <a href="/register" className="hero-primary">
              {t.landingGetStarted} <span>→</span>
            </a>
            <a href="#features" className="hero-secondary">
              {t.landingExplore}
            </a>
          </div>
          <div className="hero-note">
            <span className="live-dot"></span>
            {t.landingHeroNote}
          </div>
        </div>
        <div className="hero-bottom">
          <span>{t.landingNature}</span>
          <span>{t.landingScroll} ↓</span>
        </div>
      </section>

      <section className="intro-section" id="about">
        <span className="section-eyebrow">{t.landingWelcome}</span>
        <h2>
          {t.landingIntroTitle}
          <span>{t.landingIntroAccent}</span>
        </h2>
        <p>
          {t.landingIntroDescription}
        </p>
      </section>

      <section className="features-section" id="features">
        <div className="section-heading">
          <div>
            <span className="section-eyebrow">{t.landingOffer}</span>
            <h2>{t.landingSmart}</h2>
          </div>
          <p>{t.landingWays}</p>
        </div>

        <div className="feature-grid">
          {features.map((feature) => (
            <article className="feature-card" key={feature.number}>
              <div className="feature-image">
                <Image src={feature.image} alt={t[feature.title]} fill sizes="(max-width: 600px) 100vw, 33vw" unoptimized />
                <span className="feature-number">{feature.number}</span>
              </div>
              <div className="feature-info">
                <h3>{t[feature.title]}</h3>
                <p>{t[feature.description]}</p>
                <a href="/register">{t.landingDiscover} ↗</a>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="how-section" id="how-it-works">
        <div className="how-content">
          <span className="section-eyebrow">{t.landingSimple}</span>
          <h2>{t.landingFarmData}</h2>
          <p>
            {t.landingHowDescription}
          </p>
          <a href="/register" className="how-button">
            {t.landingJourney} →
          </a>
        </div>
        <div className="how-decoration">
          <span>🌱</span>
          <strong>{t.landingDecoration}</strong>
        </div>
      </section>

      <section className="technology-section" id="technology">
        <span className="section-eyebrow">{t.landingIntelligence}</span>
        <h2>{t.landingAgriAI}</h2>
        <p>
          {t.landingTechDescription}
        </p>
        <a href="/register" className="technology-button">
          {t.landingExplore} →
        </a>
      </section>

      <footer className="agri-footer">
        <a href="/landing" className="footer-brand">
  <svg className="brand-icon" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label={t.appName}>
    <path d="M32 54V30" stroke="#a9cf91" strokeWidth="4" strokeLinecap="round"/>
    <path d="M32 31C19 31 12 23 12 12C25 12 32 19 32 31Z" stroke="#a9cf91" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"/>
    <path d="M32 25C32 13 40 7 53 7C53 20 45 27 32 25Z" stroke="#a9cf91" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"/>
    <path d="M19 54H45" stroke="#a9cf91" strokeWidth="4" strokeLinecap="round"/>
  </svg>
  AgriSense
</a>
        <p>{t.landingTagline}</p>
        <div>
          <a href="/login">{t.landingLogin}</a>
          <a href="/register">{t.landingRegister}</a>
        </div>
        <small>© {new Date().getFullYear()} AgriSense. {t.landingCopyright}</small>
      </footer>
    </main>
  );
}

