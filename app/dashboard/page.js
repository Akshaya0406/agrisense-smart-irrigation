"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Sprout, LayoutDashboard, Leaf, CalendarDays, CloudSun, Activity, Bell, UserRound, LogOut, Menu, X, Cpu, Bot, Droplets
} from "lucide-react";
import LanguageSelect from "@/components/LanguageSelect";
import { translations } from "@/lib/i18n";
import { api, getToken, getUser, clearSession } from "@/lib/api";
import { FarmRegistration, SensorInput } from "@/app/components/FarmSensorModule";
import { Dashboard } from "@/app/components/Dashboard";
import { Monitoring } from "@/app/components/Monitoring";
import { Schedule } from "@/app/components/Schedule";
import { Weather } from "@/app/components/Views1";
import { History, Alerts, Assistant, Profile } from "@/app/components/Views2";
import { Spinner, Empty, ErrorBox } from "@/app/components/ui";

// [key, fallback label, icon, accent colour, needs a registered field]
// Weather Forecast sits immediately AFTER Irrigation Schedule.
const NAV = [
  ["dashboard", "Dashboard", LayoutDashboard, "#2f9e5b", true],
  ["monitoring", "Field Monitoring", Leaf, "#4a9b8e", true],
  ["schedule", "Irrigation Schedule", CalendarDays, "#e0a21b", true],
  ["weather", "Weather Forecast", CloudSun, "#627d98", true],
  ["history", "Sensor History", Activity, "#84a98c", true],
  ["alerts", "Alerts", Bell, "#c85a48", false],
  ["farmRegistration", "Farm Registration", Sprout, "#2f9e5b", false],
  ["sensorInput", "Sensor Input", Droplets, "#4a9b8e", false],
  ["assistant", "Farming Assistant", Bot, "#b08a3e", true],
  ["profile", "My Profile", UserRound, "#6b7c72", false],
];

export default function DashboardPage() {
  const router = useRouter();
  const [lang, setLang] = useState("en");
  const [ready, setReady] = useState(false);
  const [user, setUser] = useState(null);
  const [farms, setFarms] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [fieldId, setFieldId] = useState("");
  const [view, setView] = useState("dashboard");
  const [menu, setMenu] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [alertCount, setAlertCount] = useState(0);
  const t = { ...translations.en, ...(translations[lang] || {}) };

  const loadFarms = useCallback(async () => {
    setLoadError(null);
    try {
      const d = await api("/api/farms");
      setFarms(d.farms);
      const requestedFieldId = new URLSearchParams(window.location.search).get("fieldId");
      setFieldId((cur) => (requestedFieldId && d.farms.some((f) => f.fieldId === requestedFieldId) ? requestedFieldId : d.farms.some((f) => f.fieldId === cur) ? cur : (sessionStorage.getItem("agrisense_field") && d.farms.some((f) => f.fieldId === sessionStorage.getItem("agrisense_field")) ? sessionStorage.getItem("agrisense_field") : d.farms[0]?.fieldId || "")));
    } catch (e) { setLoadError(e.message); }
  }, []);

  // Session check: a token must exist AND the server must accept it (signature, expiry, account status).
  useEffect(() => {
    const saved = localStorage.getItem("agrisense_language");
    if (saved && translations[saved]) setLang(saved);
    if (!getToken()) { router.replace("/login"); return; }
    api("/api/auth/me").then((r) => { setUser(r.user); setReady(true); loadFarms(); }).catch(() => { /* api() already redirects on 401 */ });
  }, [router, loadFarms]);

  useEffect(() => { if (fieldId) sessionStorage.setItem("agrisense_field", fieldId); }, [fieldId]);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("view") === "alerts") setView("alerts");
  }, []);
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  useEffect(() => {
    if (!ready) return;
    api("/api/alerts").then((d) => {
      const items = Array.isArray(d?.alerts) ? d.alerts : [];
      const key = `agrisense_read_alerts_${getUser()?.id || "farmer"}`;
      let read = [];
      try { read = JSON.parse(localStorage.getItem(key) || "[]"); } catch { /* show alerts as unread if storage is unavailable */ }
      setAlertCount(items.filter((item, index) => !read.includes(String(item.id || item._id || index))).length);
    }).catch(() => {});
  }, [ready, refreshKey]);
  useEffect(() => {
    const updateUnread = (event) => setAlertCount(Number(event.detail?.unreadCount) || 0);
    window.addEventListener("agrisense:alerts-read", updateUnread);
    return () => window.removeEventListener("agrisense:alerts-read", updateUnread);
  }, []);

  const field = farms?.find((f) => f.fieldId === fieldId) || null;
  const goto = (k) => { setView(k); setMenu(false); window.scrollTo({ top: 0 }); };
  const changed = () => { setRefreshKey((k) => k + 1); };
  const logout = async () => { try { await api("/api/auth/logout", { method: "POST" }); } catch { /* token is removed locally either way */ } clearSession(); router.replace("/login"); };
  const changeLang = (l) => { const s = translations[l] ? l : "en"; setLang(s); localStorage.setItem("agrisense_language", s); };

  if (!ready) return <div className="loading-screen"><Spinner label={t.loadingApp} /></div>;
  const navKeys = { dashboard: "dashboard", monitoring: "monitoring", schedule: "schedule", weather: "weather", history: "history", alerts: "alerts", farmRegistration: "farmRegistration", sensorInput: "sensorInput", assistant: "assistantTitle", profile: "profile" };
  const label = (k, fb) => t[navKeys[k]] || fb;

  function body() {
    if (loadError) return <ErrorBox message={loadError} onRetry={loadFarms} />;
    if (!farms) return <Spinner label={t.loading} />;
    if (view === "farmRegistration") return <FarmRegistration farms={farms} lang={lang} onChanged={async () => { await loadFarms(); changed(); }} />;
    if (view === "sensorInput") return <SensorInput farms={farms} selectedFieldId={fieldId} lang={lang} onSaved={(r) => { changed(); if (r?.reading?.fieldId) setFieldId(r.reading.fieldId); }} />;
    if (view === "profile") return <Profile lang={lang} user={user} onUser={(u) => { setUser(u); const s = localStorage.getItem("agrisense_user") ? localStorage : sessionStorage; s.setItem("agrisense_user", JSON.stringify(u)); }} onLogout={logout} />;
    if (view === "alerts") return <Alerts goto={goto} refreshKey={refreshKey} lang={lang} initialAlertId={new URLSearchParams(window.location.search).get("alertId")} />;
    const props = { field, farms, goto, refreshKey, onChanged: changed, setFieldId, lang };
    // These screens show EVERY registered field at once, so they need no field selection.
    if (view === "monitoring") return <Monitoring goto={goto} refreshKey={refreshKey} lang={lang} />;
    if (view === "schedule") return <Schedule field={field} farms={farms} setFieldId={setFieldId} lang={lang} goto={goto} refreshKey={refreshKey} onChanged={changed} />;
    if (view === "assistant") return <Assistant farms={farms} field={field} lang={lang} />;
    if (view === "dashboard") return <Dashboard goto={goto} refreshKey={refreshKey} lang={lang} />;
    if (!field) return (
      <Empty icon={Sprout} title={t.noFieldsRegistered} action={<button className="primary-button" onClick={() => goto("farmRegistration")}>{t.registerFieldAction}</button>}>
        {t.noFields}</Empty>);
    const k = `${view}-${field.fieldId}`;
    switch (view) {
      case "weather": return <Weather key={k} {...props} />;
      case "history": return <History key={k} {...props} />;
      default: return <Dashboard goto={goto} refreshKey={refreshKey} />;
    }
  }

  return (
    <div className="dashboard-shell">
      {menu && <div className="mobile-scrim" onClick={() => setMenu(false)} />}
      <aside className={`sidebar ${menu ? "sidebar-open" : ""}`} aria-label={t.mainNavigation}>
        <div className="sidebar-brand"><span className="brand-mark"><Sprout size={24} /></span><span><b>AgriSense</b><small>{t.tagline}</small></span>
          <button className="icon-button close-menu" onClick={() => setMenu(false)} aria-label={t.closeMenu}><X size={18} /></button></div>
        <nav>
          {NAV.map(([k, fb, Icon, color]) => (
            <button key={k} className={`nav-item ${view === k ? "active" : ""}`} onClick={() => goto(k)} aria-current={view === k ? "page" : undefined}>
              <span className="ag-nav-icon" style={{ color, background: `${color}1c` }}><Icon size={17} /></span><span>{label(k, fb)}</span>
              {k === "alerts" && alertCount > 0 && <span className="nav-count">{alertCount}</span>}
            </button>))}
        </nav>
        <div className="sidebar-bottom"><button className="nav-item logout-item" onClick={logout}><span className="ag-nav-icon"><LogOut size={17} /></span><span>{t.logout || "Log out"}</span></button></div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button className="menu-toggle icon-button" onClick={() => setMenu(true)} aria-label={t.openMenu}><Menu size={20} /></button>
            <span className="breadcrumb">AgriSense</span>
          </div>
          <div className="topbar-actions">
            <LanguageSelect value={lang} onChange={changeLang} label={t.language} />
            <button className="notification-button icon-button" onClick={() => goto("alerts")} aria-label={`${t.alerts}: ${alertCount}`}><Bell size={19} />{alertCount > 0 && <span className="nav-count">{alertCount}</span>}</button>
            <button className="user-chip" onClick={() => goto("profile")}><span className="avatar">{(user?.name || "F")[0].toUpperCase()}</span><span>{user?.name}</span></button>
          </div>
        </header>
        <main className="content">{body()}</main>
      </div>
    </div>
  );
}


