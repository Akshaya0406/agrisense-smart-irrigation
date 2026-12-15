"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ResponsiveContainer, ComposedChart, Area, Line, CartesianGrid, XAxis, YAxis, Tooltip, Legend } from "recharts";
import { Leaf, Droplets, Thermometer, Sun, Wind, Waves, RefreshCw, Activity, Clock, MapPin, Sprout, Wifi, CloudRain, Table2, Eye } from "lucide-react";
import { api, fmtDateTime, fmtNum } from "@/lib/api";
import { moistureMeta, fieldTone, SOURCE_LABEL, fieldTitle } from "@/lib/status";
import { translations, farmDisplayValue } from "@/lib/i18n";
import { Skeleton, ErrorBox, Empty, Pill, MoistureBar } from "./ui";

const MOISTURE_LABEL = { OPTIMAL: "optimal", HIGH: "sufficient", LOW: "deficit", CRITICAL_LOW: "criticallyLow", WATERLOGGED: "waterlogged" };

const STATUS_ICON = { good: "●", warn: "▲", bad: "■", neutral: "○" };

function RecentReadings({ fieldId, refreshKey, lang }) {
  const t = translations[lang] || translations.en;
  const [s, setS] = useState({ loading: true });
  useEffect(() => {
    let live = true; setS({ loading: true });
    api(`/api/readings?fieldId=${fieldId}`).then((d) => live && setS({ rows: (d.readings || []).slice(0, 6) })).catch((e) => live && setS({ error: e.message }));
    return () => { live = false; };
  }, [fieldId, refreshKey]);
  if (s.loading) return <Skeleton h={90} />;
  if (s.error) return <p className="muted">Recent readings unavailable: {s.error}</p>;
  if (!s.rows.length) return <p className="muted">{t.noReadingsYet}</p>;
  return (
    <div className="w12-overflow ag-mon-history-scroll"><table className="w12-table ag-table-color"><thead><tr>
      <th><Clock size={13} /> {t.time}</th><th><Droplets size={13} /> {t.soilMoisture}</th><th><Thermometer size={13} /> {t.soilTemp} °C</th><th><Sun size={13} /> {t.airTemp} °C</th><th><Wind size={13} /> {t.humidity}</th><th><Waves size={13} /> {t.waterStorage}</th><th><Wifi size={13} /> {t.source}</th></tr></thead>
      <tbody>{s.rows.map((r) => { const t = moistureMeta(r.normalizedStatus).tone; return (
        <tr key={r.id}><td>{fmtDateTime(r.recordedAt)}</td><td><span className={`ag-dot ag-dot-${t}`}>{STATUS_ICON[t]}</span> <b>{fmtNum(r.soilMoisture)}%</b></td><td>{fmtNum(r.soilTemperature)}</td><td>{fmtNum(r.airTemperature)}</td><td>{fmtNum(r.humidity)}</td><td>{fmtNum(r.waterLevel)}</td><td>{SOURCE_LABEL(r.source)}</td></tr>); })}</tbody></table></div>
  );
}

function MonitorField({ f, refreshKey, goto, lang }) {
  const t = translations[lang] || translations.en;
  const r = f.latestReading, tone = fieldTone(f), m = moistureMeta(f.moistureStatus);
  const pts = (f.trend || []).map((p) => ({ label: new Date(p.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), moisture: p.moisture == null ? null : Math.round(p.moisture * 10) / 10, air: p.airTemperature == null ? null : Math.round(p.airTemperature * 10) / 10 }));
  return (
    <section className={`ag-mon-card tone-${tone}`} aria-label={`${t.monitoring} ${fieldTitle(f)}`}>
      <header className="ag-mon-head">
        <div><h3><Leaf size={18} /> {fieldTitle(f)}</h3><p><MapPin size={12} /> {f.farmName} · {farmDisplayValue(f.crop, lang)} · {f.area} {farmDisplayValue(f.areaUnit, lang)} · {f.fieldCode}</p></div>
        <Pill tone={m.tone}>{t[MOISTURE_LABEL[f.moistureStatus]] || m.label}</Pill>
      </header>
      {!r ? (
        <Empty icon={Activity} title={t.noReadingsYet} action={<button className="primary-button" onClick={() => goto("sensorInput")}>{t.enterSensorReading}</button>}>{t.noSensorData}</Empty>
      ) : (
        <>
          <div className="ag-mon-grid">
            <div className="ag-mon-stat s-moist"><Droplets size={20} /><div><small>{t.soilMoisture}</small><b>{fmtNum(r.soilMoisture)}%</b><MoistureBar value={r.soilMoisture} tone={m.tone} /></div></div>
            <div className="ag-mon-stat s-soil"><Thermometer size={20} /><div><small>{t.soilTemperature}</small><b>{fmtNum(r.soilTemperature)}°C</b></div></div>
            <div className="ag-mon-stat s-air"><Sun size={20} /><div><small>{t.airTemperature}</small><b>{fmtNum(r.airTemperature)}°C</b></div></div>
            <div className="ag-mon-stat s-hum"><Wind size={20} /><div><small>{t.humidity}</small><b>{fmtNum(r.humidity)}%</b></div></div>
            <div className="ag-mon-stat s-tank"><Waves size={20} /><div><small>{t.waterStorage}</small><b>{fmtNum(r.waterLevel)}%</b></div></div>
            <div className="ag-mon-stat s-rain"><CloudRain size={20} /><div><small>{t.rainfall}</small><b>{r.rainfall == null ? "—" : `${fmtNum(r.rainfall)} mm`}</b></div></div>
          </div>
          <p className="tiny-note"><Clock size={12} /> {t.lastReading} {fmtDateTime(r.recordedAt)} · {SOURCE_LABEL(r.source)} · {t.sensor} {r.sensorId}</p>
        </>
      )}
      <div className="ag-mon-chart">
        <h4><Activity size={15} /> {t.last24Hours}</h4>
        {pts.length < 2 ? <p className="muted">{t.trendNeedsTwoReadings}</p> : (
          <ResponsiveContainer width="100%" height={210}><ComposedChart data={pts}><CartesianGrid strokeDasharray="3 3" stroke="#bcd5e6" />
            <XAxis dataKey="label" fontSize={11} minTickGap={24} /><YAxis yAxisId="m" fontSize={11} unit="%" domain={[0, 100]} /><YAxis yAxisId="t" orientation="right" fontSize={11} unit="°" />
            <Tooltip /><Legend />
            <Area yAxisId="m" type="monotone" dataKey="moisture" name="Soil moisture %" stroke="#169b9b" fill="#169b9b33" strokeWidth={2} connectNulls />
            <Line yAxisId="t" type="monotone" dataKey="air" name="Air °C" stroke="#d64541" strokeWidth={2} dot={false} connectNulls /></ComposedChart></ResponsiveContainer>)}
      </div>
      <details className="ag-details ag-mon-history"><summary><Table2 size={14} /> {t.historyLog}</summary><RecentReadings fieldId={f.fieldId} refreshKey={refreshKey} lang={lang} /></details>
    </section>
  );
}

export function Monitoring({ goto, refreshKey, lang = "en" }) {
  const t = translations[lang] || translations.en;
  const [s, setS] = useState({ loading: true });
  const alive = useRef(true);
  const load = useCallback(async () => {
    setS((p) => ({ ...p, loading: true, error: null }));
    try { const d = await api("/api/dashboard"); if (alive.current) setS({ data: d }); } catch (e) { if (alive.current) setS({ error: e.message }); }
  }, []);
  useEffect(() => { alive.current = true; load(); return () => { alive.current = false; }; }, [load, refreshKey]);
  const fields = s.data?.fields || [];
  return (
    <div className="ag-page ag-mon-bg">
      <div className="ag-mon-hero"><div><h2><Eye size={22} /> {t.monitoring}</h2><p>{t.monitoringDescription}</p></div>
        <button className="ag-hero-btn" onClick={load}><RefreshCw size={15} className={s.loading ? "ag-spin" : ""} /> {t.refreshData}</button></div>
      {s.error && <ErrorBox message={s.error} onRetry={load} />}
      {s.loading && !s.data ? <Skeleton h={300} /> : s.data && (fields.length === 0 ? (
        <Empty icon={Sprout} title={t.noRegisteredFields} action={<button className="primary-button" onClick={() => goto("farmRegistration")}>{t.registerFieldAction}</button>}>{t.noFieldsRegistered}</Empty>
      ) : (
        <>
          <div className="ag-mon-glance w12-overflow"><table className="w12-table ag-table-color"><thead><tr><th><Leaf size={13} /> {t.field}</th><th><Sprout size={13} /> {t.cropLabel}</th><th><Droplets size={13} /> {t.soilMoisture}</th><th><Thermometer size={13} /> {t.soilTemp} °C</th><th><Sun size={13} /> {t.airTemp} °C</th><th><Clock size={13} /> {t.lastReading}</th><th>{t.status}</th></tr></thead>
            <tbody>{fields.map((f) => { const m = moistureMeta(f.moistureStatus); const r = f.latestReading; return (
              <tr key={f.fieldId}><td><b>{fieldTitle(f)}</b><br /><small className="muted">{f.fieldCode}</small></td><td>{farmDisplayValue(f.crop, lang)}</td><td>{r ? <b>{fmtNum(r.soilMoisture)}%</b> : "—"}</td><td>{r ? fmtNum(r.soilTemperature) : "—"}</td><td>{r ? fmtNum(r.airTemperature) : "—"}</td><td>{r ? fmtDateTime(r.recordedAt) : t.noReading}</td><td><Pill tone={m.tone}>{t[MOISTURE_LABEL[f.moistureStatus]] || m.label}</Pill></td></tr>); })}</tbody></table></div>
          <div className="ag-mon-list">{fields.map((f) => <MonitorField key={f.fieldId} f={f} refreshKey={refreshKey} goto={goto} lang={lang} />)}</div>
        </>
      ))}
    </div>
  );
}
