"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ResponsiveContainer, AreaChart, Area, LineChart, Line, BarChart, Bar, CartesianGrid, XAxis, YAxis, Tooltip, Legend } from "recharts";
import {
  Activity, Download, RefreshCw, Droplets, Thermometer, Wind, Bell, AlertTriangle, CheckCircle2, Info, BrainCircuit, Database, Play, FileText, Send,
  UserRound, Save, LogOut, Cpu, FlaskConical, Bot, TrendingUp, Leaf, Clock, ShieldAlert, Mic, MicOff,
  Bug, Layers, Sprout, Gauge, CloudSun, Sparkles, Wheat, Copy, RotateCcw, Volume2, Mail, Smartphone
} from "lucide-react";
import { api, downloadFile, fmtDateTime, fmtNum, clearSession, getUser } from "@/lib/api";
import { translations } from "@/lib/i18n";
import { LanguageTools, LocalizedText } from "./LanguageTools";
import { Spinner, ErrorBox, Empty, Notice, Pill, SectionHead, Skeleton, FieldChips } from "./ui";

const C = { moisture: "#3f8f70", soil: "#52796f", air: "#84a98c", hum: "#354f52", bar: "#84a98c" };
const SOURCE_KEY = (s) => (String(s).startsWith("manual") ? "sourceManual" : String(s).startsWith("simulated") ? "sourceTest" : "sourceIot");

/* ---------------- Sensor history ---------------- */
const PERIODS = [["24h", "last24Hours"], ["7d", "last7Days"], ["30d", "last30Days"]];

function buildWeeklyWaterUsage(activity, lang) {
  const locales = { en: "en-IN", hi: "hi-IN", kn: "kn-IN" };
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today);
    date.setDate(today.getDate() - 6 + index);
    return {
      date,
      key: `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`,
      label: date.toLocaleDateString(locales[lang] || locales.en, { weekday: "short", day: "numeric" }),
      reportedLitres: 0,
      plannedLitres: 0
    };
  });
  const byKey = new Map(days.map((day) => [day.key, day]));
  for (const item of activity || []) {
    const date = new Date(item.plannedStartAt || item.createdAt);
    const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
    const day = byKey.get(key);
    const litres = Number(item.volumeLitres);
    if (!day || !Number.isFinite(litres) || litres <= 0) continue;
    if (item.farmerStatus === "farmer_confirmed_done") day.reportedLitres += litres;
    else if (item.farmerStatus === "scheduled") day.plannedLitres += litres;
  }
  return days;
}

export function History({ field, farms = [], setFieldId, goto, refreshKey, lang = "en" }) {
  const [period, setPeriod] = useState("7d");
  const [state, setState] = useState({ loading: true });
  const [dl, setDl] = useState(false);
  const seq = useRef(0);
  const t = translations[lang] || translations.en;
  const locale = { en: "en-IN", hi: "hi-IN", kn: "kn-IN" }[lang] || "en-IN";

  const load = useCallback(async () => {
    const my = ++seq.current;                       // ignore out-of-date answers when the field/period changes quickly
    setState({ loading: true });
    try { const d = await api(`/api/readings/history?fieldId=${field.fieldId}&period=${period}&limit=100`); if (my === seq.current) setState({ data: d }); }
    catch (e) { if (my === seq.current) setState({ error: e.message }); }
  }, [field.fieldId, period]);
  useEffect(() => { load(); }, [load, refreshKey]);

  const d = state.data;
  const hourly = d?.bucket === "hourly";
  const pts = (d?.points || []).map((p) => ({ ...p, label: hourly ? new Date(p.bucket).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) : new Date(p.bucket).toLocaleDateString(locale, { day: "2-digit", month: "short" }) }));
  const weeklyWaterUsage = useMemo(() => buildWeeklyWaterUsage(d?.irrigationActivity, lang), [d?.irrigationActivity, lang]);

  return (
    <div className="ag-page ag-history-bg">
      <FieldChips farms={farms} value={field.fieldId} onChange={setFieldId} label={t.selectField} />
      <SectionHead icon={Activity} title={`${t.sensorTelemetryHistory} · ${field.fieldName}`} hint={t.historyDescription}>
        <button className="secondary-button" onClick={load}><RefreshCw size={14} /> {t.refresh}</button>
        <button className="secondary-button" disabled={dl || !d?.stats?.totalReadings} onClick={async () => { setDl(true); try { await downloadFile(`/api/readings/history/csv?fieldId=${field.fieldId}&period=${period}`, "agrisense-history.csv"); } catch (e) { alert(e.message); } finally { setDl(false); } }}><Download size={14} /> {t.downloadCsv}</button>
        <button className="secondary-button" disabled={dl || !d?.stats?.totalReadings} onClick={async () => { setDl(true); try { await downloadFile(`/api/readings/history/pdf?fieldId=${field.fieldId}&period=${period}`, "agrisense-field-report.pdf"); } catch (e) { alert(e.message); } finally { setDl(false); } }}><FileText size={14} /> {t.downloadPdf}</button>
      </SectionHead>
      <div className="period-buttons" role="tablist">{PERIODS.map(([k, key]) => <button key={k} role="tab" aria-selected={period === k} className={`period-btn ${period === k ? "active" : ""}`} onClick={() => setPeriod(k)}>{t[key]}</button>)}</div>

      {state.loading ? <Skeleton h={280} /> : state.error ? <ErrorBox message={state.error} onRetry={load} /> : !d.stats.totalReadings && !d.irrigationActivity.length ? (
        <Empty icon={Activity} title={`${t.noHistory} (${t[PERIODS.find((p) => p[0] === period)[1]]})`} action={<button className="primary-button" onClick={() => goto("sensorInput")}>{t.enterSensorReading}</button>}>
          Nothing has been saved for sensor {d.field.sensorId} in this period. Charts are only drawn from real readings.</Empty>
      ) : (
        <>
          <div className="history-stats-grid ag-stats">
            {[[t.recordedReadings, d.stats.totalReadings], [t.averageSoilMoisture, fmtNum(d.stats.avgMoisture, 1, "%")], [t.minMaxMoisture, `${fmtNum(d.stats.minMoisture)} / ${fmtNum(d.stats.maxMoisture)}%`],
              [t.soilTempStatus, fmtNum(d.stats.avgSoilTemp, 1, "°C")], [t.airTempStatus, fmtNum(d.stats.avgAirTemp, 1, "°C")], [t.relativeHumidity, fmtNum(d.stats.avgHumidity, 1, "%")],
              [t.rainfall, d.stats.totalRainfall == null ? "—" : `${d.stats.totalRainfall} mm`], [t.irrigationAdvice, d.irrigationActivity.length]]
              .map(([k, v]) => <div className="history-stat-cell" key={k}><span className="muted">{k}</span><b>{v}</b></div>)}
          </div>
          <div className="charts-grid">
            <div className="panel-card chart-card"><h3 className="card-heading"><Droplets size={16} /> {t.moistureChart}</h3>
              <ResponsiveContainer width="100%" height={230}><AreaChart data={pts}><CartesianGrid strokeDasharray="3 3" stroke="#dbe4de" /><XAxis dataKey="label" fontSize={11} minTickGap={24} /><YAxis fontSize={11} unit="%" domain={[0, 100]} /><Tooltip />
                <Area type="monotone" dataKey="soilMoisture" name={`${t.soilMoisture} %`} stroke={C.moisture} fill={`${C.moisture}33`} strokeWidth={2} connectNulls /></AreaChart></ResponsiveContainer></div>
            <div className="panel-card chart-card"><h3 className="card-heading"><Thermometer size={16} /> {t.temperatureChart} · {t.humidityChart}</h3>
              <ResponsiveContainer width="100%" height={230}><LineChart data={pts}><CartesianGrid strokeDasharray="3 3" stroke="#dbe4de" /><XAxis dataKey="label" fontSize={11} minTickGap={24} /><YAxis fontSize={11} /><Tooltip /><Legend />
                <Line type="monotone" dataKey="soilTemperature" name={`${t.soilTemperatureShort} °C`} stroke={C.soil} dot={false} strokeWidth={2} connectNulls /><Line type="monotone" dataKey="airTemperature" name={`${t.airTemperatureShort} °C`} stroke={C.air} dot={false} strokeWidth={2} connectNulls />
                <Line type="monotone" dataKey="humidity" name={`${t.humidityShort} %`} stroke={C.hum} dot={false} strokeWidth={2} connectNulls /></LineChart></ResponsiveContainer></div>
          </div>
          {period === "7d" && <div className="panel-card chart-card">
            <h3 className="card-heading"><Droplets size={16} /> {t.weeklyWaterUsage}</h3>
            <p className="tiny-note">{t.waterUsageNote}</p>
            <div role="img" aria-label={t.weeklyWaterUsage}>
              <ResponsiveContainer width="100%" height={230}>
                <BarChart data={weeklyWaterUsage} margin={{ top: 8, right: 12, left: 4, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#dbe4de" />
                  <XAxis dataKey="label" fontSize={11} />
                  <YAxis fontSize={11} unit=" L" />
                  <Tooltip formatter={(value) => [`${Number(value).toLocaleString(locale)} L`, ""]} />
                  <Legend />
                  <Bar dataKey="reportedLitres" name={t.farmerReportedWater} fill="#166534" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="plannedLitres" name={t.plannedWater} fill="#e0a21b" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>}
          {d.irrigationActivity.length > 0 && (
            <div className="panel-card"><h3 className="card-heading"><Droplets size={16} /> {t.irrigationAdvice}</h3>
              <ul className="ag-reasons">{d.irrigationActivity.map((a) => { const statusKey = { farmer_confirmed_done: "reportedDone", scheduled: "scheduledByYou", skipped: "skippedByYou", recommended: "pendingConfirmation" }[a.farmerStatus]; return <li key={a.id}>{fmtDateTime(a.createdAt)} — {a.needsIrrigation ? `${Number(a.volumeLitres).toLocaleString(locale)} ${t.litresAdvised}` : t.noIrrigation} <span className="muted">({t[statusKey] || t.noReading})</span></li>; })}</ul></div>)}
          <div className="panel-card w12-overflow"><h3 className="card-heading"><Clock size={16} /> {t.historyLog} ({d.paging.limit} {t.records})</h3>
            <table className="w12-table"><thead><tr><th>{t.timestamp}</th><th>{t.sensor}</th><th>{t.moisture} %</th><th>{t.soilTemperatureShort} °C</th><th>{t.airTemperatureShort} °C</th><th>{t.humidityShort} %</th><th>{t.waterLevelShort} %</th><th>{t.rainfall} mm</th><th>{t.source}</th></tr></thead>
              <tbody>{d.history.map((r) => <tr key={r.id}><td>{fmtDateTime(r.recordedAt, { second: "2-digit" })}</td><td>{r.sensorId}</td><td>{fmtNum(r.soilMoisture)}</td><td>{fmtNum(r.soilTemperature)}</td><td>{fmtNum(r.airTemperature)}</td><td>{fmtNum(r.humidity)}</td><td>{fmtNum(r.waterLevel)}</td><td>{fmtNum(r.rainfall)}</td><td>{t[SOURCE_KEY(r.source)]}</td></tr>)}</tbody></table></div>
        </>
      )}
    </div>
  );
}


/* ---------------- Alerts ---------------- */
export function Alerts({ goto, refreshKey, lang = "en", initialAlertId = "" }) {
  const [s, setS] = useState({ loading: true, alerts: [] });
  const [alertFilter, setAlertFilter] = useState("all");
  const [readIds, setReadIds] = useState([]);
  const [readStateReady, setReadStateReady] = useState(false);
  const storageKey = `agrisense_read_alerts_${getUser()?.id || "farmer"}`;
  const [notificationSettings, setNotificationSettings] = useState({
    pushEnabled: false,
    emailEnabled: false,
    smsEnabled: false,
    criticalOnly: false,
    emailAddress: "",
    smsNumber: ""
  });
  const [providers, setProviders] = useState({});
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [notificationBusy, setNotificationBusy] = useState(false);
  const [notificationMsg, setNotificationMsg] = useState(null);
  const [testResults, setTestResults] = useState(null);

  const t = translations[lang] || translations.en;

  const load = useCallback(async () => {
    setS(old => ({ ...old, loading: true, error: null }));
    try {
      const response = await api("/api/alerts");
      const alerts = Array.isArray(response)
        ? response
        : response?.alerts || response?.data || [];

      setS({ loading: false, alerts });
    } catch (error) {
      setS({ loading: false, alerts: [], error: error.message });
    }
  }, []);

  const loadNotificationSettings = useCallback(async () => {
    try {
      const response = await api("/api/alerts/notifications");
      let browserEndpoint = null;
      if ("serviceWorker" in navigator && "PushManager" in window) {
        try {
          const registration = await navigator.serviceWorker.getRegistration("/push/");
          browserEndpoint = (await registration?.pushManager?.getSubscription())?.endpoint || null;
        } catch { /* The card remains disabled until this browser has a live subscription. */ }
      }
      const savedEndpoints = response?.pushSubscriptionEndpoints || [response?.pushSubscriptionEndpoint].filter(Boolean);
      const browserSubscribed = Boolean(response?.pushSubscribed && browserEndpoint && savedEndpoints.includes(browserEndpoint));
      setNotificationSettings({
        pushEnabled: Boolean(response?.preferences?.pushEnabled && browserSubscribed),
        emailEnabled: !!response?.preferences?.emailEnabled,
        smsEnabled: !!response?.preferences?.smsEnabled,
        criticalOnly: !!response?.preferences?.criticalOnly,
        emailAddress: response?.contacts?.emailAddress || "",
        smsNumber: response?.contacts?.smsNumber || ""
      });
      setProviders(response?.providers || {});
      setPushSubscribed(browserSubscribed);
    } catch (error) {
      setNotificationMsg({
        type: "error",
        text: translations.en.notificationSettingsLoadFailed
      });
    }
  }, []);

  const waitForPushReceipt = useCallback(async (deliveryId) => {
    if (!deliveryId) return null;
    const deadline = Date.now() + 5000;
    let latest = null;
    while (Date.now() < deadline) {
      try {
        const response = await api("/api/alerts/notifications/delivery-log?limit=30");
        const rows = Array.isArray(response?.deliveries) ? response.deliveries : [];
        latest = rows.find((row) => row.id === deliveryId) || latest;
        if (latest && !["processing", "push_service_accepted"].includes(String(latest.status).toLowerCase())) return latest;
      } catch {
        // Keep the provider-accepted state visible if the log is temporarily unreachable.
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    return latest;
  }, []);

  useEffect(() => {
    load();
    loadNotificationSettings();
  }, [load, loadNotificationSettings, refreshKey]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      loadNotificationSettings();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [loadNotificationSettings]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.getRegistration("/push/")
      .then((registration) => registration?.update())
      .catch(() => null);
  }, []);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "[]");
      setReadIds(Array.isArray(saved) ? saved : []);
    } catch { setReadIds([]); }
    setReadStateReady(true);
  }, [storageKey]);

  useEffect(() => {
    if (readStateReady) {
      try { localStorage.setItem(storageKey, JSON.stringify(readIds)); } catch { /* alerts remain usable when storage is unavailable */ }
    }
  }, [readIds, readStateReady, storageKey]);

  useEffect(() => {
    if (!initialAlertId || s.loading) return;
    setAlertFilter("all");
    const timer = setTimeout(() => document.getElementById(`ag-alert-${encodeURIComponent(initialAlertId)}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 80);
    return () => clearTimeout(timer);
  }, [initialAlertId, s.loading, s.alerts]);

  const announceUnreadCount = (ids) => {
    const read = new Set(ids);
    const unreadCount = alerts.filter((item, index) => !read.has(String(item.id || item._id || index))).length;
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("agrisense:alerts-read", { detail: { unreadCount } }));
  };
  const markRead = (id) => {
    const next = readIds.includes(id) ? readIds : [...readIds, id];
    setReadIds(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* reading state remains in memory */ }
    announceUnreadCount(next);
  };
  const markAllRead = () => {
    const next = [...new Set([...readIds, ...alerts.map((item, index) => String(item.id || item._id || index))])];
    setReadIds(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* reading state remains in memory */ }
    announceUnreadCount(next);
  };

  const saveNotificationSettings = async () => {
    setNotificationBusy(true);
    setNotificationMsg(null);
    try {
      await api("/api/alerts/notifications", {
        method: "PUT",
        body: {
          emailEnabled: notificationSettings.emailEnabled, emailAddress: notificationSettings.emailAddress,
          smsEnabled: notificationSettings.smsEnabled, smsNumber: notificationSettings.smsNumber,
          criticalOnly: notificationSettings.criticalOnly
        }
      });
      await loadNotificationSettings();
      setNotificationMsg({
        type: "success",
        text: t.notificationPreferencesSaved
      });
    } catch (error) {
      setNotificationMsg({
        type: "error",
        text: error.status === 409 ? t.providerNotConfigured : error.status === 400 ? t.notificationContactRequired : t.notificationSettingsSaveFailed
      });
    } finally {
      setNotificationBusy(false);
    }
  };

  const enableBrowserPush = async () => {
    setNotificationBusy(true);
    setNotificationMsg(null);

    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window) || !window.isSecureContext) {
        throw new Error(t.browserPushUnsupported);
      }

      if (Notification.permission === "denied") throw new Error(t.browserPushDenied || t.browserPushPermission);
      const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
      if (permission !== "granted") throw new Error(t.browserPushPermission);

      const registration = await navigator.serviceWorker.register("/push/sw.js", { scope: "/push/", updateViaCache: "none" });
      await registration.update().catch(() => null);
      {
        const worker = registration.installing || registration.waiting;
        if (worker && worker.state !== "activated") await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Service worker activation timed out. Reload the page and try again.")), 15000);
          const check = () => {
            if (worker.state === "activated") { clearTimeout(timer); resolve(); }
            else if (worker.state === "redundant") { clearTimeout(timer); reject(new Error("The push service worker could not activate.")); }
          };
          worker.addEventListener("statechange", check);
          check();
        });
      }

      const keyResponse = await api(
        "/api/alerts/notifications/push/public-key"
      );
      const publicKey = keyResponse?.publicKey || keyResponse?.key;

      if (!publicKey || !keyResponse?.configured) {
        throw new Error(t.pushAwaitingConfig);
      }

      const encodedKey = publicKey.replace(/-/g, "+").replace(/_/g, "/");
      const applicationServerKey = Uint8Array.from(
        atob(encodedKey + "=".repeat((4 - encodedKey.length % 4) % 4)),
        character => character.charCodeAt(0)
      );
      if (applicationServerKey.byteLength !== 65 || applicationServerKey[0] !== 4) {
        throw new Error("The server returned an invalid VAPID public key.");
      }

      if (!registration.pushManager) throw new Error(t.browserPushUnsupported);
      let subscription = await registration.pushManager.getSubscription();
      const previousServerKey = subscription?.options?.applicationServerKey;
      if (subscription && previousServerKey) {
        const previousBytes = new Uint8Array(previousServerKey);
        const sameKey = previousBytes.length === applicationServerKey.length && previousBytes.every((byte, index) => byte === applicationServerKey[index]);
        if (!sameKey) {
          await subscription.unsubscribe();
          subscription = null;
        }
      }

      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey
        });
      }

      const saved = await api("/api/alerts/notifications/push/subscribe", {
        method: "POST",
        body: { subscription: subscription.toJSON() }
      });
      if (!saved?.subscribed || saved.endpoint !== subscription.endpoint) throw new Error("The server did not confirm saving this browser subscription.");

      // Reload real status from the backend (browser + backend subscription both confirmed).
      await loadNotificationSettings();

      setNotificationMsg({
        type: "success",
        text: t.browserPushEnabled
      });
    } catch (error) {
      setNotificationMsg({
        type: "error",
        text: error.message || t.browserPushPermission
      });
    } finally {
      setNotificationBusy(false);
    }
  };

  const disableBrowserPush = async () => {
    setNotificationBusy(true);
    setNotificationMsg(null);
    try {
      const registration = await navigator.serviceWorker.getRegistration("/push/").catch(() => null);
      const subscription = await registration?.pushManager?.getSubscription().catch(() => null);
      await api("/api/alerts/notifications/push/unsubscribe", {
        method: "POST",
        body: { all: true, ...(subscription?.endpoint ? { endpoint: subscription.endpoint } : {}) }
      });
      if (subscription) await subscription.unsubscribe().catch(() => false);
      await loadNotificationSettings();
      setNotificationMsg({ type: "success", text: t.browserPushDisabled });
    } catch (error) {
      setNotificationMsg({ type: "error", text: error.message || t.browserPushDisableFailed });
    } finally {
      setNotificationBusy(false);
    }
  };

  const testNotifications = async () => {
    setNotificationBusy(true);
    setNotificationMsg(null);
    setTestResults(null);
    const result = { email: "Not Configured", sms: "Not Configured", push: "Not Configured" };
    const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(notificationSettings.emailAddress || "");
    const smsValid = /^\+[1-9]\d{7,14}$/.test(notificationSettings.smsNumber || "");
    if (providers?.push && !pushSubscribed) result.push = "Not Subscribed";
    const channels = [
      { key: "email", enabled: notificationSettings.emailEnabled && providers?.email && emailValid },
      { key: "sms", enabled: notificationSettings.smsEnabled && providers?.sms && smsValid },
      { key: "push", enabled: notificationSettings.pushEnabled && providers?.push && pushSubscribed }
    ];
    try {
      await Promise.all(channels.filter((channel) => channel.enabled).map(async ({ key }) => {
        try {
          const response = await api("/api/alerts/notifications/test", {
            method: "POST",
            body: { channel: key, language: lang }
          });
          let sent = (response?.results || []).find((item) => item.channel === key);
          if (!sent) throw new Error("Test request returned no channel result.");
          if (key === "push" && sent.status === "push_service_accepted" && sent.deliveryId) {
            const receipt = await waitForPushReceipt(sent.deliveryId);
            if (receipt) sent = { ...sent, status: receipt.status };
          }
          const status = String(sent.status || "").toLowerCase();
          if (status === "not_subscribed") result[key] = "Not Subscribed";
          else if (["awaiting_credentials", "missing_contact", "invalid_contact", "not_configured"].includes(status)) result[key] = "Not Configured";
          else if (key === "push") result[key] = status === "delivered" ? "Sent" : "Failed";
          else result[key] = ["accepted_by_provider", "pending_confirmation", "delivered"].includes(status) ? "Sent" : "Failed";
        } catch {
          result[key] = "Failed";
        }
      }));
      setTestResults({ email: result.email, sms: result.sms, push: result.push });
    } finally {
      setNotificationBusy(false);
    }
  };

  const alerts = s.alerts || [];
  const criticalCount = alerts.filter(
    item => ["critical", "danger"].includes(String(item.severity || item.priority || "").toLowerCase()) || item.type === "danger"
  ).length;
  const warningCount = alerts.filter(
    item => item.type !== "danger" && (["warning", "high", "medium"].includes(String(item.severity || item.priority || "").toLowerCase()) || item.type === "warning")
  ).length;
  const highCount = alerts.filter((item) => String(item.severity || item.priority || item.type || "").toLowerCase() === "high").length;
  const informationalCount = alerts.filter((item) => {
    const severity = String(item.severity || item.priority || item.type || "info").toLowerCase();
    return !["critical", "danger", "high", "warning", "medium"].includes(severity) && !["danger", "warning"].includes(String(item.type || "").toLowerCase());
  }).length;
  const unreadCount = alerts.filter((item, index) => !readIds.includes(String(item.id || item._id || index))).length;
  const activeCount = alerts.filter(
    item => !["resolved", "dismissed", "closed"].includes(
      String(item.status || "").toLowerCase()
    )
  ).length;

  const channelCards = [
    {
      key: "pushEnabled",
      title: t.browserPush,
      description: t.browserPushDescription,
      configured: !!providers?.push,
      icon: Bell,
      contactKey: null
    },
    {
      key: "emailEnabled",
      title: t.emailSendgrid,
      description: t.emailDescription,
      configured: !!providers?.email,
      icon: Mail,
      contactKey: "emailAddress",
      contactType: "email",
      contactLabel: t.notificationEmail
    },
    {
      key: "smsEnabled",
      title: t.smsNotifications || "SMS",
      description: t.smsDescription || "Receive field alerts by SMS.",
      configured: !!providers?.sms,
      icon: Smartphone,
      contactKey: "smsNumber",
      contactType: "tel",
      contactLabel: t.smsPhoneNumber || "Mobile number (E.164, e.g. +14155550123)"
    },
  ];

  const filteredAlerts = alerts.filter((item, index) => {
    const id = String(item.id || item._id || index);
    const severity = String(item.severity || item.priority || item.type || "").toLowerCase();
    if (alertFilter === "unread" && readIds.includes(id)) return false;
    if (alertFilter === "critical" && !(["critical", "danger"].includes(severity) || item.type === "danger")) return false;
    if (alertFilter === "high" && severity !== "high") return false;
    if (alertFilter === "warning" && !(["warning", "medium"].includes(severity) || item.type === "warning")) return false;
    if (alertFilter === "info" && (["critical", "danger", "warning", "high", "medium"].includes(severity) || ["danger", "warning"].includes(item.type))) return false;
    return true;
  });
  return (
    <div className="ag-notify-page">
<div className="ag-sensor-hero">
  <span className="ag-reg-ic">
    <Bell size={24} />
  </span>
  <div>
    <h2>{t.realtimeAlerts}</h2>
    <p>{t.alertsDescription}</p>
  </div>
  <button className="btn btn-secondary" onClick={() => { load(); loadNotificationSettings(); }}>
    <RefreshCw size={16} /> {t.refreshAlerts}
  </button>
</div>

      <div className="ag-notify-overview">
        <div className="ag-notify-stat">
          <Activity />
          <span>{t.activeAlerts}</span>
          <strong>{activeCount}</strong>
        </div>
        <div className="ag-notify-stat">
          <ShieldAlert />
          <span>{t.criticalAlerts}</span>
          <strong>{criticalCount}</strong>
        </div>
        <div className="ag-notify-stat">
          <AlertTriangle />
          <span>{t.highAlerts}</span>
          <strong>{highCount}</strong>
        </div>
        <div className="ag-notify-stat">
          <AlertTriangle />
          <span>{t.warningAlerts}</span>
          <strong>{warningCount}</strong>
        </div>
        <div className="ag-notify-stat">
          <Info />
          <span>{t.informationalAlerts}</span>
          <strong>{informationalCount}</strong>
        </div>
        <div className="ag-notify-stat">
          <Bell />
          <span>{t.unreadAlerts}</span>
          <strong>{unreadCount}</strong>
        </div>
      </div>

      <section className="ag-notify-section">
        <SectionHead
          title={t.notificationChannels}
          subtitle={t.notificationChannelsHint}
        />

        <div className="ag-notify-channel-grid">
          {channelCards.map(channel => {
            const Icon = channel.icon;
            const contactMissing = channel.contactKey === "emailAddress"
              ? !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(notificationSettings.emailAddress || "")
              : channel.contactKey === "smsNumber"
                ? !/^\+[1-9]\d{7,14}$/.test(notificationSettings.smsNumber || "")
              : false;
            return (
              <div className="ag-notify-channel" key={channel.key}>
                <div className="ag-notify-channel-top">
                  <div className="ag-notify-channel-icon"><Icon /></div>
                </div>
                <h3>{channel.title}</h3>
                <p>{channel.description}</p>
                {channel.contactKey && <label className="ag-notify-contact">
                  <span>{channel.contactLabel}</span>
                  <input
                    type={channel.contactType}
                    value={notificationSettings[channel.contactKey] || ""}
                    onChange={(event) => setNotificationSettings((old) => ({ ...old, [channel.contactKey]: event.target.value }))}
                    autoComplete={channel.contactKey === "emailAddress" ? "email" : "off"}
                    inputMode={channel.contactKey === "emailAddress" ? "email" : channel.contactKey === "smsNumber" ? "tel" : "text"}
                    maxLength={channel.contactKey === "emailAddress" ? 254 : 100}
                    aria-label={channel.contactLabel}
                  />
                </label>}
                <label className="ag-notify-toggle">
                  <input
                    type="checkbox"
                    checked={channel.key === "pushEnabled" ? pushSubscribed : !!notificationSettings[channel.key]}
                    disabled={notificationBusy || (!channel.configured && !(channel.key === "pushEnabled" && pushSubscribed)) || (Boolean(channel.contactKey) && contactMissing)}
                    onChange={event => {
                      const enabled = event.target.checked;
                      if (channel.key === "pushEnabled" && enabled) {
                        enableBrowserPush();
                      } else if (channel.key === "pushEnabled" && !enabled) {
                        disableBrowserPush();
                      } else {
                        setNotificationSettings(old => ({
                          ...old,
                          [channel.key]: enabled
                        }));
                      }
                    }}
                  />
                  <span>{notificationSettings[channel.key] ? t.enabled : t.disabled}</span>
                </label>
              </div>
            );
          })}
        </div>

        <label className="ag-notify-priority">
          <input
            type="checkbox"
            checked={notificationSettings.criticalOnly}
            onChange={event => setNotificationSettings(old => ({
              ...old,
              criticalOnly: event.target.checked
            }))}
          />
          {t.criticalOnly}
        </label>

        {notificationMsg && (
          <Notice type={notificationMsg.type}>
            {notificationMsg.text}
          </Notice>
        )}

        <div className="ag-notify-actions">
          <button
            className="btn btn-primary"
            onClick={saveNotificationSettings}
            disabled={notificationBusy}
          >
            <Save size={16} /> {t.saveNotificationSettings}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={testNotifications}
            disabled={notificationBusy}
          >
            <Send size={16} /> Test Notification
          </button>
        </div>

        {testResults && (
          <div className="ag-notify-test-results" role="status" aria-live="polite">
            <h3>Test Notification Result</h3>
            {[['email', 'Email'], ['sms', 'SMS'], ['push', 'Web Push']].map(([key, label]) => (
              <div className="ag-notify-test-row" key={key}>
                <span>{label}</span>
                <strong className={`ag-notify-test-status ${testResults[key].toLowerCase().replaceAll(' ', '-')}`}>
                  {testResults[key]}
                </strong>
              </div>
            ))}
          </div>
        )}

      </section>

      <section className="ag-notify-section">
        <SectionHead
          title={t.alertCentre}
          subtitle={t.reviewAlerts}
        />

        <div className="ag-alert-centre-tools" role="group" aria-label={t.alertFilter}>
          {["all", "unread", "critical", "high", "warning", "info"].map((filter) => (
            <button key={filter} type="button" className={alertFilter === filter ? "active" : ""} aria-pressed={alertFilter === filter} onClick={() => setAlertFilter(filter)}>
              {t[{ all: "allAlerts", unread: "unreadAlerts", critical: "criticalFilter", high: "highFilter", warning: "warningFilter", info: "infoFilter" }[filter]]}
            </button>
          ))}
          <button type="button" className="ag-alert-mark-all" onClick={markAllRead} disabled={!alerts.some((item, index) => !readIds.includes(String(item.id || item._id || index)))}>{t.markAllRead}</button>
        </div>

        {s.loading ? (
          <Skeleton />
        ) : s.error ? (
          <ErrorBox message={s.error} onRetry={load} />
        ) : alerts.length === 0 ? (
          <Empty
            title={t.noAlertsAvailable}
            description={t.newAlertsHint}
          />
        ) : (
          filteredAlerts.length === 0 ? <Empty title={t.noAlertsAvailable} description={t.newAlertsHint} /> : <div className="ag-notify-alert-list">
            {filteredAlerts.map((alert, index) => {
              const alertId = String(alert.id || alert._id || index);
              const severity = String(
  alert.severity || alert.priority || "info"
).toLowerCase();

const isCritical = severity === "critical" || alert.type === "danger";
const isHigh = severity === "high";
const isLow = severity === "low";
const isWarning = severity === "warning";

const moistureTone = {
  CRITICAL_LOW: "moisture-low", LOW: "moisture-low",
  WATERLOGGED: "moisture-moderate", UNCLASSIFIED: "moisture-moderate",
  OPTIMAL: "moisture-healthy", HIGH: "moisture-healthy"
}[alert.moistureStatus];
const alertTone = moistureTone || (isCritical ? "critical" : isHigh || isLow || isWarning || severity === "medium" ? "moderate" : "healthy");
const moisture = Number(alert.soilMoisture);
const hasMoisture = Number.isFinite(moisture) && moisture >= 0 && moisture <= 100;

              return (
                <div
                  id={`ag-alert-${encodeURIComponent(alertId)}`}
                  className={`ag-notify-alert ${alertTone} ${readIds.includes(alertId) ? "is-read" : "is-unread"}`}
                  key={alertId}
                >
                  <div className="ag-notify-alert-icon">
                    {isCritical ? <ShieldAlert /> : isHigh || isWarning || isLow ? <AlertTriangle /> : <Info />}
                  </div>
                  <div className="ag-notify-alert-content">
                    {lang === "en" ? <div className="ag-notify-alert-heading">
                      <strong>{alert.title || alert.type || t.fieldAlert}</strong>
                      <span>{t[`severity${severity[0]?.toUpperCase()}${severity.slice(1)}`] || severity}</span>
                    </div> : <div className="ag-notify-alert-heading"><span>{t[`severity${severity[0]?.toUpperCase()}${severity.slice(1)}`] || severity}</span></div>}
                    {lang === "en" ? <p>{alert.message || alert.description || t.newAlertsHint}</p> : null}
                    <small>
                      {alert.fieldName || alert.field?.name || t.field} ·{" "}
                      {alert.createdAt ? fmtDateTime(alert.createdAt) : t.recently}
                    </small>
                    {hasMoisture && <div className={`ag-alert-moisture ${alertTone}`}>
                      <div><span>{t.soilMoisture}</span><b>{fmtNum(moisture)}%</b></div>
                      <div className="ag-alert-moisture-track" role="img" aria-label={`${t.soilMoisture}: ${fmtNum(moisture)}%`}><span style={{ width: `${moisture}%` }} /></div>
                    </div>}
                    <LanguageTools text={`${alert.title || t.fieldAlert}. ${alert.message || alert.description || t.newAlertsHint}`} lang={lang} translateOnLoad={lang !== "en"} />
                    {!readIds.includes(alertId) && <button type="button" className="text-button ag-alert-mark-read" onClick={() => markRead(alertId)}>{t.markRead}</button>}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

/* ---------------- Dataset & model training (technical) ---------------- */
const MODEL_NAME = { random_forest: "Random Forest", gradient_boosting: "Gradient Boosting", lstm: "LSTM (time series)" };
export function ModelTraining() {
  const [info, setInfo] = useState({ loading: true });
  const [ds, setDs] = useState(null);
  const [tr, setTr] = useState(null);
  const [admin, setAdmin] = useState(false);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(null);
  const [includeReal, setIncludeReal] = useState(false);

  const load = useCallback(async () => {
    const [i, d, t, w] = await Promise.allSettled([api("/api/ml/model/info"), api("/api/ml/dataset/status"), api("/api/ml/train/status"), api("/api/ml/whoami")]);
    setInfo(i.status === "fulfilled" ? { data: i.value } : { error: i.reason.message });
    setDs(d.status === "fulfilled" ? d.value : { prepared: false, error: d.reason?.message });
    setTr(t.status === "fulfilled" ? t.value : { available: false, ...(t.reason?.data || {}), message: t.reason?.message });
    setAdmin(w.status === "fulfilled" && w.value.isAdmin);
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (!tr?.running) return; const id = setInterval(load, 3000); return () => clearInterval(id); }, [tr?.running, load]);

  const act = async (name, fn) => { setBusy(name); setMsg(null); try { const r = await fn(); setMsg({ type: "success", text: r?.message || "Done." }); await load(); } catch (e) { setMsg({ type: "warn", text: e.message }); } finally { setBusy(null); } };
  const svcDown = info.error;
  const m = info.data;
  const rows = m?.modelAvailable ? Object.entries(m.results) : [];
  const real = ds?.realReadings;
  const last = tr?.runs?.[0] || tr?.lastRun;

  return (
    <div className="ag-page ag-ml-bg">
      <SectionHead icon={Cpu} title="Model training" hint="Technical area. Farmers do not need this to get irrigation advice."><button className="secondary-button" onClick={load}><RefreshCw size={14} /> Refresh</button></SectionHead>
      {msg && <Notice type={msg.type}>{msg.text}</Notice>}
      {svcDown && <Notice type="warn"><b>Model service not reachable.</b> {svcDown} Irrigation advice still works from the safety calculation; the model check shows as unavailable.</Notice>}
      <Notice type="warn"><FlaskConical size={14} /> The training dataset is <b>synthetic (simulated)</b>. Scores show agreement with the simulation, not real-world accuracy.</Notice>

      <div className="ag-grid-2">
        <div className="panel-card"><h3 className="card-heading"><Database size={16} /> Data</h3>
          {!ds?.prepared ? <p className="muted">Dataset not prepared yet.</p> : (
            <ul className="ag-facts"><li>Simulated dataset <b>{ds.dataset_version}</b>: {ds.rows?.toLocaleString()} rows (train {ds.rows_train?.toLocaleString()} · validation {ds.rows_val?.toLocaleString()} · test {ds.rows_test?.toLocaleString()})</li>
              <li>{ds.split}</li><li>Target: <code>{ds.target}</code> (mm of water)</li></ul>)}
          <div className={`ag-realdata ${real?.found && real.rows_daily ? "has" : ""}`}>
            <b>Your real saved readings</b>
            {real?.found && real.rows_daily ? <p>{real.rows_daily} daily rows from {real.fields} field(s). {real.usable_for_training ? "Enough to include in training." : `Not enough to train on yet (needs ${real.min_rows_for_training}); used only as a consistency check.`}</p>
              : <p className="muted">{real?.note || "None exported yet. Run “npm run export:training” in the backend folder after saving readings."}</p>}
            <p className="tiny-note">Real readings have no measured “right amount of water”, so their labels come from the safety calculation. Test readings are never exported.</p>
          </div>
          <div className="w12-actions">
            <button className="secondary-button" disabled={!admin || busy || tr?.running} title={admin ? "" : "Administrators only"} onClick={() => confirm("Rebuild the simulated dataset? The old files are archived, not deleted.") && act("prep", () => api("/api/ml/dataset/prepare", { method: "POST" }))}><Database size={14} /> {busy === "prep" ? "Preparing…" : "Prepare dataset"}</button>
            <button className="secondary-button" disabled={!ds?.prepared} onClick={() => downloadFile("/api/ml/dataset/download", "agrisense_irrigation_dataset.csv").catch((e) => setMsg({ type: "warn", text: e.message }))}><Download size={14} /> Download CSV</button>
          </div>
        </div>

        <div className="panel-card"><h3 className="card-heading"><Play size={16} /> Training status</h3>
          <p><Pill tone={tr?.stage === "done" ? "good" : tr?.stage === "failed" ? "bad" : tr?.running ? "warn" : "neutral"}>{tr?.stage || (last ? last.status : "unknown")}</Pill> {tr?.message || last?.message}</p>
          <div className="ag-progress" aria-label="Training progress"><div style={{ width: `${tr?.percent ?? last?.percent ?? 0}%` }} /></div>
          <p className="tiny-note">{tr?.percent ?? last?.percent ?? 0}%{tr?.updated_at ? ` · updated ${fmtDateTime(tr.updated_at)}` : ""}</p>
          {(tr?.stage === "failed" || last?.status === "failed") && (
            <Notice type="warn"><b>Training failed.</b> {tr?.error || last?.error}
              {tr?.logTail?.length > 0 && <pre className="ag-log">{tr.logTail.join("\n")}</pre>}<span className="tiny-note">Full details: ml/runs/train.log</span></Notice>)}
          <label className="ag-check"><input type="checkbox" checked={includeReal} onChange={(e) => setIncludeReal(e.target.checked)} /> Also use my real readings (only when there are enough)</label>
          <div className="w12-actions">
            <button className="primary-button" disabled={!admin || !ds?.prepared || busy || tr?.running || !!svcDown} title={!admin ? "Administrators only" : !ds?.prepared ? "Prepare the dataset first" : ""} onClick={() => confirm("Train a new model version? Random Forest, Gradient Boosting and LSTM are trained and compared. Earlier versions are kept.") && act("train", () => api("/api/ml/train", { method: "POST", body: { includeLstm: true, includeReal } }))}><Play size={14} /> {tr?.running ? "Training…" : "Train all models"}</button>
            <button className="secondary-button" disabled={!m?.modelAvailable} onClick={() => downloadFile("/api/ml/report/download", "agrisense_model_evaluation_report.md").catch((e) => setMsg({ type: "warn", text: e.message }))}><FileText size={14} /> Evaluation report</button>
          </div>
          {!admin && <p className="tiny-note">Preparing data and training are limited to the administrator account (ADMIN_EMAILS in backend settings).</p>}
          {tr?.runs?.length > 0 && <details className="ag-details"><summary>Recent training runs ({tr.runs.length})</summary><ul className="ag-reasons">{tr.runs.map((r) => <li key={r.id}>{fmtDateTime(r.startedAt)} · <b>{r.status}</b>{r.modelVersion ? ` · ${r.modelVersion}` : ""}{r.error ? ` · ${r.error}` : ""}</li>)}</ul></details>}
        </div>
      </div>

      <div className="panel-card w12-overflow"><h3 className="card-heading"><BrainCircuit size={16} /> Models and evaluation {m?.modelAvailable && <Pill tone="good">In use: {MODEL_NAME[m.algorithm] || m.algorithm} · {m.version}</Pill>}</h3>
        {!m?.modelAvailable ? <p className="muted">No trained model yet. Prepare the dataset, then press “Train all models”.</p> : (
          <>
            <table className="w12-table ag-table-color"><thead><tr><th>Model</th><th>Status</th><th>Val RMSE</th><th>Test MAE (mm)</th><th>Test RMSE (mm)</th><th>Test R²</th><th>Used for</th></tr></thead>
              <tbody>{rows.map(([k, r]) => r.status === "trained" ? (
                <tr key={k}><td><b>{MODEL_NAME[k] || k}</b>{k === m.bestOverall ? " â˜…" : ""}</td><td>trained</td><td>{r.val.rmse_mm}</td><td>{r.test.mae_mm}</td><td>{r.test.rmse_mm}</td><td>{r.test.r2}</td><td>{k === "lstm" ? `${r.seq_len}-day history (${r.epochs_run} epochs)` : "single reading"}</td></tr>)
                : <tr key={k}><td><b>{MODEL_NAME[k] || k}</b></td><td colSpan={6}>not trained: {r.reason}</td></tr>)}
                <tr><td>Baseline (always the average)</td><td>-</td><td>{m.baseline.val.rmse_mm}</td><td>{m.baseline.test.mae_mm}</td><td>{m.baseline.test.rmse_mm}</td><td>{m.baseline.test.r2}</td><td>reference only</td></tr></tbody></table>
            <p className="tiny-note">★ best on validation. Trained {fmtDateTime(m.trainedAt)} · dataset {m.datasetVersion} · chronological split (no future data used) · MLflow: {m.mlflow?.status}. The model only assists; the safety calculation decides.</p>
            <ul className="ag-reasons">{m.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
            {m.registry?.length > 0 && <details className="ag-details"><summary>Model versions ({m.registry.length})</summary><ul className="ag-reasons">{m.registry.map((r) => <li key={r.version}>{r.version} · {r.algorithm} · LSTM {r.lstm} · {fmtDateTime(r.trained_at)}</li>)}</ul></details>}
          </>)}
      </div>
    </div>
  );
}

/* ---------------- Assistant ---------------- */
const VOICE_LANG = { en: "en-IN", hi: "hi-IN", kn: "kn-IN" };
function SpeechButton({ text, targetLanguage = "en", sourceLanguage = "en", sarvamConfigured = false }) {
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState("");
  const t = translations[targetLanguage] || translations.en;
  const audioRef = useRef(null);
  const audioUrlRef = useRef(null);

  useEffect(() => () => {
    audioRef.current?.pause();
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  }, []);

  function stop() {
    audioRef.current?.pause();
    if (audioRef.current) audioRef.current.currentTime = 0;
    audioRef.current = null;
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    audioUrlRef.current = null;
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    setPlaying(false);
  }

  async function readAloud() {
    setBusy(true);
    setError("");
    try {
      let spokenText = text;
      if (targetLanguage !== sourceLanguage) {
        const translated = await api("/api/irrigation/assistant/translate", {
          method: "POST",
          body: { text, language: targetLanguage, sourceLanguage }
        });
        spokenText = translated.text;
      }
      if (sarvamConfigured) {
        const generated = await api("/api/irrigation/assistant/text-to-speech", {
          method: "POST",
          body: { text: spokenText, language: targetLanguage }
        });
        const bytes = Uint8Array.from(atob(generated.audio), (character) => character.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: generated.contentType || "audio/wav" }));
        audioUrlRef.current = url;
        const audio = new Audio(url);
        audioRef.current = audio;
        audio.onended = stop;
        audio.onerror = () => { setError(t.voiceFailed); stop(); };
        await audio.play();
        setPlaying(true);
      } else {
        if (!("speechSynthesis" in window)) throw new Error(t.voiceUnavailable);
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(spokenText);
        utterance.lang = VOICE_LANG[targetLanguage] || "en-IN";
        utterance.rate = 0.92;
        utterance.onend = () => setPlaying(false);
        utterance.onerror = () => { setError(t.voiceFailed); setPlaying(false); };
        window.speechSynthesis.speak(utterance);
        setPlaying(true);
      }
    } catch (e) {
      setError(e.message || t.voiceFailed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="ag-speech-control">
      <button type="button" className="text-button" onClick={readAloud} disabled={busy || playing} aria-label={t.readAloud}>
        <Volume2 size={14} /> {busy ? t.translating : t.readAloud}
      </button>
      {playing && <button type="button" className="text-button" onClick={stop} aria-label={t.stopSpeaking}>{t.stopSpeaking}</button>}
      {error && <small role="status">{error}</small>}
    </span>
  );
}

const TOPICS = [
  { icon: Droplets, c: "#169b9b", q: "topicSaveIrrigation" },
  { icon: Bug, c: "#d64541", q: "topicControlPests" },
  { icon: Leaf, c: "#2f9e5b", q: "topicYellowLeaves" },
  { icon: Layers, c: "#a06a3a", q: "topicSoilHealth" },
  { icon: Wheat, c: "#52796f", q: "topicApplyFertilizer" },
  { icon: CloudSun, c: "#3b82c4", q: "topicRainIrrigation" }
];
const FIELD_TOPICS = [
  { icon: Gauge, c: "#52796f", q: "fieldWaterNeed" },
  { icon: Droplets, c: "#169b9b", q: "fieldSoilMoisture" },
  { icon: Clock, c: "#e0a21b", q: "fieldIrrigationTime" }
];
const Answer = ({ text }) => <div className="ag-answer">{String(text).split(/\n{1,2}/).filter(Boolean).map((p, i) => (/^\s*[-•*]\s+/.test(p) ? <p key={i} className="ag-bullet">{p.replace(/^\s*[-•*]\s+/, "")}</p> : <p key={i}>{p}</p>))}</div>;

export function Assistant({ field, farms = [], lang = "en" }) {
  const t = translations[lang] || translations.en;
  const [scope, setScope] = useState(field?.fieldId || "");
  useEffect(() => { setScope(field?.fieldId || ""); }, [field?.fieldId]);
  const [msgs, setMsgs] = useState([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  const [listening, setListening] = useState(false);
  const [processingSpeech, setProcessingSpeech] = useState(false);
  const [voiceMessage, setVoiceMessage] = useState("");
  const [sarvamConfigured, setSarvamConfigured] = useState(null);
  const endRef = useRef(null);
  const recRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const streamRef = useRef(null);
  const recordingTimerRef = useRef(null);
  const mountedRef = useRef(true);
  const ctl = useRef(null);
  const sel = farms.find((f) => f.fieldId === scope);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [msgs, busy]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      recRef.current?.stop?.();
      if (mediaRecorderRef.current?.state === "recording") mediaRecorderRef.current.stop();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      clearTimeout(recordingTimerRef.current);
      ctl.current?.abort();
    };
  }, []);
  useEffect(() => {
    let active = true;
    api("/api/irrigation/assistant/sarvam/status")
      .then((status) => { if (active) setSarvamConfigured(status.configured); })
      .catch(() => { if (active) setSarvamConfigured(false); });
    return () => { active = false; };
  }, []);
  async function ask(text) {
    const q = (text ?? input).trim();
    if (!q || busy) return;
    setInput(""); setMsgs((m) => [...m, { role: "user", text: q }]); setBusy(true); setSlow(false);
    const c = new AbortController(); ctl.current = c;
    const slowT = setTimeout(() => setSlow(true), 8000), killT = setTimeout(() => c.abort(), 35000);
    try {
      let question = q;
      if (lang !== "en" && sarvamConfigured) {
        const translatedQuestion = await api("/api/irrigation/assistant/translate", {
          method: "POST",
          body: { text: q, language: "en", sourceLanguage: lang },
          signal: c.signal
        });
        question = translatedQuestion.text;
      }
      const r = await api("/api/irrigation/assistant", { method: "POST", body: { message: question, ...(scope ? { fieldId: scope } : {}) }, signal: c.signal });
      let answer = r.answer;
      let translationError = "";
      if (lang !== "en" && sarvamConfigured) {
        try {
          const translatedAnswer = await api("/api/irrigation/assistant/translate", {
            method: "POST",
            body: { text: r.answer, language: lang, sourceLanguage: "en" },
            signal: c.signal
          });
          answer = translatedAnswer.text;
        } catch (error) {
          translationError = error.message || "Regional-language translation is unavailable.";
        }
      } else if (lang !== "en") {
        translationError = t.sarvamUnavailable;
      }
      setMsgs((m) => [...m, {
        role: "bot",
        text: answer,
        language: lang,
        translationError,
        basis: r.basis,
        field: r.field?.fieldName,
        note: r.note
      }]);
    } catch (e) {
      setMsgs((m) => [...m, { role: "bot", error: true, retry: q, text: e.name === "AbortError" ? t.assistantTimeout : t.assistantFailed }]);
    } finally { clearTimeout(slowT); clearTimeout(killT); setBusy(false); setSlow(false); }
  }
  async function recordWithSarvam() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]
        .find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      const chunks = [];
      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      recorder.onstart = () => { setListening(true); setVoiceMessage(t.listening); };
      recorder.onerror = () => setVoiceMessage(t.voiceStartFailed);
      recorder.onstop = async () => {
        clearTimeout(recordingTimerRef.current);
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        if (!mountedRef.current) return;
        setListening(false);
        const audio = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
        if (!audio.size) { setVoiceMessage(t.voiceNoSpeech); return; }
        setProcessingSpeech(true);
        setVoiceMessage(t.voiceProcessing);
        try {
          const result = await api(`/api/irrigation/assistant/speech-to-text?language=${lang}`, { method: "POST", body: audio });
          if (mountedRef.current) {
            setInput(result.transcript);
            setVoiceMessage(t.voiceHeard);
          }
        } catch (error) {
          if (mountedRef.current) setVoiceMessage(error.message || t.voiceStartFailed);
        } finally {
          if (mountedRef.current) setProcessingSpeech(false);
        }
      };
      recorder.start();
      recordingTimerRef.current = setTimeout(() => {
        if (recorder.state === "recording") recorder.stop();
      }, 25000);
    } catch (error) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      setVoiceMessage(["NotAllowedError", "SecurityError"].includes(error.name) ? t.microphoneBlocked : t.voiceStartFailed);
    }
  }

  function voice() {
    if (listening) {
      if (mediaRecorderRef.current?.state === "recording") mediaRecorderRef.current.stop();
      else recRef.current?.stop();
      return;
    }
    if (processingSpeech) return;
    if (sarvamConfigured && navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined") {
      recordWithSarvam();
      return;
    }
    const SR = typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (!SR) { setVoiceMessage(t.voiceInputUnavailable); return; }
    const rec = new SR(); recRef.current = rec;
    rec.lang = VOICE_LANG[lang] || "en-IN"; rec.interimResults = false; rec.maxAlternatives = 1;
    setVoiceMessage(t.listening);
    rec.onstart = () => setListening(true);
    rec.onresult = (e) => { const transcript = e.results?.[0]?.[0]?.transcript; if (transcript) { setInput(transcript); setVoiceMessage(t.voiceHeard); } };
    rec.onerror = (e) => setVoiceMessage(e.error === "not-allowed" ? t.microphoneBlocked : e.error === "no-speech" ? t.voiceNoSpeech : t.voiceStartFailed);
    rec.onend = () => setListening(false);
    try { rec.start(); } catch { setVoiceMessage(t.voiceStartFailed); }
  }

  return (
    <div className="ag-page ag-chat-bg">
      <div className="ag-chat-hero"><span className="ag-chat-ava"><Sparkles size={24} /></span><div><h1>{t.assistantTitle}</h1><p>{t.assistantHint}</p>{lang !== "en" && sarvamConfigured === false && <small>{t.sarvamUnavailable}</small>}</div></div>
      {farms.length > 0 && <div className="ag-chat-scope"><small>{t.askAbout}</small><FieldChips farms={farms} value={scope} onChange={setScope} allowNone noneLabel={t.generalFarming} label={t.askAbout} /></div>}
      <div className="ag-chat-box" role="log" aria-live="polite" aria-label="Conversation">
        {msgs.length === 0 && (
          <div className="ag-chat-welcome">
            <p className="ag-chat-hi">{sel ? t.assistantFieldWelcome.replace("{{fieldName}}", sel.nickname || sel.fieldName) : t.assistantWelcome}</p>
            <div className="ag-topics">{[...(sel ? FIELD_TOPICS : []), ...TOPICS].map(({ icon: I, c, q }) => (
              <button key={q} className="ag-topic" style={{ "--c": c }} onClick={() => ask(t[q])}><span><I size={18} /></span>{t[q]}</button>))}</div>
          </div>)}
        {msgs.map((m, i) => (
          <div key={i} className={`ag-msg ${m.role} ${m.error ? "err" : ""}`}>
            {m.role === "bot" && <span className="ag-ava"><Bot size={18} /></span>}
            <div className="ag-bubble">
              {m.role === "bot" ? <Answer text={m.text} /> : <p>{m.text}</p>}
              {m.role === "bot" && !m.error && <div className="ag-meta">{m.basis === "your data" ? <Pill tone="good" icon={Leaf}>{t.fromSavedData}{m.field ? ` · ${m.field}` : ""}</Pill> : <Pill tone="info" icon={Info}>{t.generalGuidance}</Pill>}</div>}
              {m.role === "bot" && m.translationError && <p className="tiny-note" role="status"><LocalizedText text={m.translationError} lang={lang} /></p>}
              {m.role === "bot" && !m.error && <SpeechButton text={m.text} targetLanguage={m.language || lang} sourceLanguage={m.translationError ? "en" : (m.language || lang)} sarvamConfigured={Boolean(sarvamConfigured)} />}
              {m.error && m.retry && <button className="secondary-button" onClick={() => ask(m.retry)}><RotateCcw size={14} /> {t.voiceTryAgain}</button>}
            </div>
          </div>))}
        {busy && <div className="ag-msg bot"><span className="ag-ava"><Bot size={18} /></span><div className="ag-bubble ag-typing"><i /><i /><i />{slow && <small> {t.stillWorking}</small>}</div></div>}
        <div ref={endRef} />
      </div>
      {voiceMessage && <p className="tiny-note" role="status">{voiceMessage}</p>}
      <form className="ag-chat-input" onSubmit={(e) => { e.preventDefault(); ask(); }}>
        <button type="button" className={`ag-mic ${listening ? "on" : ""}`} onClick={voice} disabled={processingSpeech} aria-label={listening ? t.stopListening : t.speakQuestion} aria-pressed={listening}>{listening ? <MicOff size={19} /> : <Mic size={19} />}</button>
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder={sel ? t.assistantFieldPlaceholder : t.assistantPlaceholder} maxLength={1000} aria-label={t.assistantPlaceholder} />
        <button className="primary-button" disabled={busy || !input.trim()} type="submit"><Send size={16} /> {translations[lang]?.send || translations.en.send}</button>
      </form>
    </div>
  );
}

/* ---------------- Profile ---------------- */
export function Profile({ user, onUser, onLogout, lang = "en" }) {
  const t = translations[lang] || translations.en;
  const [name, setName] = useState(user.name || "");
  const [phone, setPhone] = useState(user.mobile || "");
  const [msg, setMsg] = useState(null);

  const save = async (e) => {
    e.preventDefault();
    setMsg(null);
    try {
      const r = await api("/api/farms/profile", { method: "PUT", body: { name, phone } });
      onUser({ ...user, name: r.user.name, mobile: r.user.mobile });
      setMsg({ type: "success", text: t.profileUpdated });
    } catch (er) {
      setMsg({ type: "warn", text: er.message });
    }
  };

  return (
    <div className="ag-page">
      <SectionHead icon={UserRound} title={t.farmerProfile} />
      {msg && <Notice type={msg.type}>{msg.text}</Notice>}
      <div className="panel-card">
        <form className="w12-grid ag-form" onSubmit={save}>
          <label className="field-label">{t.farmerFullName}<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} /></label>
          <label className="field-label">{t.phoneMobile}<input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" /></label>
          <label className="field-label">{t.accountEmail}<input value={user.email} readOnly /></label>
          <div className="w12-actions w12-full">
            <button className="primary-button"><Save size={15} /> {t.saveChanges}</button>
            <button type="button" className="secondary-button" onClick={onLogout}><LogOut size={15} /> {t.logout}</button>
          </div>
        </form>
      </div>
    </div>
  );
}



