"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Droplets, Thermometer, Sun, Wind, Waves, Leaf, MapPin, Sprout, RefreshCw, Bell, AlertTriangle, CheckCircle2, Clock, CalendarDays, ArrowRight, Activity, Timer, Gauge, Wifi, Ruler } from "lucide-react";
import { api, fmtDateTime, fmtNum, minutesToText } from "@/lib/api";
import { moistureMeta, fieldTone, TONE_COLOR, FARMER_STATUS, SOURCE_LABEL, fieldTitle } from "@/lib/status";
import { translations, farmDisplayValue } from "@/lib/i18n";
import { Skeleton, ErrorBox, Empty, Pill, Spark, MoistureBar } from "./ui";
import { LanguageTools, LocalizedText } from "./LanguageTools";

const TONE_PILL = { good: "good", warn: "warn", bad: "bad", neutral: "neutral", info: "info" };
const TONE_WORD = { good: "healthy", warn: "attention", bad: "criticallyLow", neutral: "awaitingReadings" };
const MOISTURE_LABEL = { OPTIMAL: "optimal", HIGH: "sufficient", LOW: "deficit", CRITICAL_LOW: "criticallyLow", WATERLOGGED: "waterlogged" };

function Tile({ icon: Icon, label, value, unit, color }) {
  return (
    <div className="ag-tile-metric" style={{ "--c": color }}>
      <span className="ag-tile-ic"><Icon size={16} /></span>
      <div><small>{label}</small><b>{value}<i>{value !== "—" ? unit : ""}</i></b></div>
    </div>
  );
}

export function FieldCard({ f, goto, lang = "en" }) {
  const t = translations[lang] || translations.en;
  const r = f.latestReading, tone = fieldTone(f), m = moistureMeta(f.moistureStatus), sc = f.schedule;
  const fs = sc ? FARMER_STATUS[sc.farmerStatus] : null;
  const stale = f.freshness?.state === "stale";
  const adviceText = sc
    ? `Irrigation advice for ${fieldTitle(f)}. Crop: ${f.crop}. ${sc.statusLabel}. ${sc.needsIrrigation ? `${fmtNum(sc.volumeLitres, 0)} litres of water; pump time ${minutesToText(sc.durationMinutes) || "not available"}.` : "No irrigation is recommended from the latest saved reading."} ${sc.reasons?.join(" ") || ""}`
    : `Irrigation advice for ${fieldTitle(f)} is not available yet.`;
  return (
    <article className={`ag-field-card2 tone-${tone}`} aria-label={`${t.field} ${fieldTitle(f)}`}>
      <header className="ag-fc-head">
        <div className="ag-fc-title">
          <span className="ag-fc-icon"><Leaf size={20} /></span>
          <div><h3>{fieldTitle(f)}</h3>
            <p><MapPin size={12} /> {f.farmName} · {f.location}</p></div>
        </div>
        <Pill tone={TONE_PILL[tone]} icon={tone === "bad" ? AlertTriangle : tone === "good" ? CheckCircle2 : Activity}>{t[TONE_WORD[tone]]}</Pill>
      </header>

      <div className="ag-fc-facts">
        <span><Sprout size={13} /> <b>{farmDisplayValue(f.crop, lang)}</b>{f.growthStage ? ` · ${farmDisplayValue(f.growthStage, lang)}` : ""}</span>
        <span><Ruler size={13} /> {f.area} {farmDisplayValue(f.areaUnit, lang)}</span>
        <span title="Field ID"><Gauge size={13} /> {f.fieldCode || "—"}</span>
      </div>

      {!r ? (
        <div className="ag-fc-empty"><Activity size={22} /><div><b>{t.noReadingsYet}</b><p>{t.sensor} {f.sensorId}: {t.awaitingReadings}.</p></div>
          <button className="primary-button" onClick={() => goto("sensorInput")}>{t.enterSensorReading}</button></div>
      ) : (
        <>
          <div className="ag-fc-moisture">
            <div className="ag-row-between"><span className="ag-fc-big"><Droplets size={18} /> {fmtNum(r.soilMoisture)}<i>%</i></span><Pill tone={TONE_PILL[m.tone]}>{t[MOISTURE_LABEL[f.moistureStatus]] || m.label}</Pill></div>
            <MoistureBar value={r.soilMoisture} tone={m.tone} />
            <Spark data={f.trend} color={TONE_COLOR[m.tone] || TONE_COLOR.good} />
          </div>
          <div className="ag-fc-tiles">
            <Tile icon={Thermometer} label={t.soilTemp} value={fmtNum(r.soilTemperature)} unit="°C" color="#e07b39" />
            <Tile icon={Sun} label={t.airTemp} value={fmtNum(r.airTemperature)} unit="°C" color="#d64541" />
            <Tile icon={Wind} label={t.humidity} value={fmtNum(r.humidity)} unit="%" color="#3b82c4" />
            <Tile icon={Waves} label={t.waterStorage} value={fmtNum(r.waterLevel)} unit="%" color="#169b9b" />
          </div>
          <p className={`ag-fc-time ${stale ? "is-stale" : ""}`}><Clock size={12} /> {fmtDateTime(r.recordedAt)} · {SOURCE_LABEL(r.source)} · {r.sensorId}{stale ? " · old data" : ""}</p>
        </>
      )}

      <section className="ag-fc-irrig" aria-label={t.recommendation}>
        <h4><CalendarDays size={14} /> {t.recommendation}</h4>
        {!sc ? <p className="muted">{t.noAdviceYet}</p> : (
          <>
            <div className="ag-row-between"><Pill tone={sc.needsIrrigation ? (sc.action === "irrigate" ? "bad" : "warn") : "good"} icon={sc.needsIrrigation ? Droplets : CheckCircle2}>{sc.statusLabel}</Pill>
              {!sc.isCurrent && <Pill tone="warn">{t.newerReadingAdvice}</Pill>}</div>
            {sc.needsIrrigation && <p className="ag-fc-do"><b>{fmtNum(sc.volumeLitres, 0)} {t.litres}</b>{sc.durationMinutes ? <> · {t.pumpAbout} <b>{minutesToText(sc.durationMinutes)}</b></> : null}{sc.startAt ? <> · {t.fromTime} {fmtDateTime(sc.startAt)}</> : null}</p>}
            {sc.needsIrrigation && fs && <p className="ag-fc-confirm"><Pill tone={fs.tone}>{fs.label}</Pill></p>}
            {f.crop === "rice" && f.calculationStatus === "needs_info" && f.calculationMissing?.length > 0 && (
              <p className="ag-fc-prediction"><LocalizedText text={`Safe rice advice needs: ${f.calculationMissing.join("; ")}. No irrigation amount or schedule is approved until this is provided.`} lang={lang} /></p>
            )}
          </>
        )}
        {f.waterPrediction?.status === "estimated" && (
          <div className="ag-fc-prediction">
            <b>Possible irrigation need around {fmtDateTime(f.waterPrediction.predictedAt)}</b>
            <span>Estimated date range: {f.waterPrediction.earliestDate} to {f.waterPrediction.latestDate} · {f.waterPrediction.confidence} confidence.</span>
            <span><LocalizedText text={f.waterPrediction.reason} lang={lang} /></span>
            {f.waterPrediction.historicalTrend?.sufficient
              ? <span><LocalizedText text={`Recent sensor trend: about ${fmtNum(f.waterPrediction.historicalTrend.dryingRatePctPerDay, 2)} moisture points lost per day; crop-water estimate: ${fmtNum(f.waterPrediction.cropWaterBalance?.estimatedDaysUntilTrigger)} days.`} lang={lang} /></span>
              : <span><LocalizedText text={f.waterPrediction.historicalTrend?.limitation || "Historical drying trend is unavailable."} lang={lang} /></span>}
          </div>
        )}
        {f.weather?.available && f.weather.current && (
          <p className="ag-fc-weather">
            <LocalizedText text={`Weather: ${f.weather.current.condition || "conditions not reported"}${f.weather.current.temperature != null ? `, ${fmtNum(f.weather.current.temperature)}°C` : ""}`} lang={lang} />
            {f.weather.current.windSpeed != null ? `, wind ${fmtNum(f.weather.current.windSpeed)} m/s` : ""}
            {f.weather.forecast?.[0] ? ` · next forecast day: ${f.weather.forecast[0].rainAmount} mm rain, ${f.weather.forecast[0].rainProbability}% chance${f.weather.forecast[0].windSpeed != null ? `, wind ${f.weather.forecast[0].windSpeed} m/s` : ""}` : ""}
          </p>
        )}
        <LocalizedText text={adviceText} lang={lang} as="p" className="ag-language-translation" />
        <LanguageTools text={adviceText} lang={lang} />
        <button className="secondary-button" onClick={() => goto("schedule")}>{sc?.needsIrrigation && sc.farmerStatus === "recommended" ? t.reviewAndConfirm : t.schedule} <ArrowRight size={14} /></button>
      </section>

      {f.alerts.filter((a) => a.type === "danger" || a.type === "warning").length > 0 && (
        <ul className="ag-fc-alerts">{f.alerts.filter((a) => a.type === "danger" || a.type === "warning").slice(0, 2).map((a) => (
          <li key={a.id} className={`ag-${a.type}`}><AlertTriangle size={14} /><span><b><LocalizedText text={a.title} lang={lang} /></b></span></li>))}</ul>)}
      <footer className="ag-fc-foot"><Wifi size={12} /> {t.sensor} {f.sensorId} · {f.sensorStatus} · {f.readingCount} {t.recordedReadings}</footer>
    </article>
  );
}

export function Dashboard({ goto, refreshKey, lang = "en" }) {
  const t = translations[lang] || translations.en;
  const [s, setS] = useState({ loading: true });
  const alive = useRef(true);
  const load = useCallback(async (quiet) => {
    if (!quiet) setS((p) => ({ ...p, loading: true, error: null }));
    try { const d = await api("/api/dashboard"); if (alive.current) setS({ data: d }); }
    catch (e) { if (alive.current) setS((p) => ({ ...p, loading: false, error: e.message })); }
  }, []);
  useEffect(() => { alive.current = true; load(false); const id = setInterval(() => load(true), 60000); return () => { alive.current = false; clearInterval(id); }; }, [load, refreshKey]);

  const d = s.data;
  return (
    <div className="ag-page ag-dash">
      <div className="ag-dash-hero">
        <div><h1>{t.fieldOverview}</h1><p>{t.realTimeDescription}</p></div>
        <button className="ag-hero-btn" onClick={() => load(false)}><RefreshCw size={15} className={s.loading ? "ag-spin" : ""} /> {t.refresh}</button>
      </div>
      {s.error && <ErrorBox message={s.error} onRetry={() => load(false)} />}
      {s.loading && !d ? <div className="ag-dash-grid"><Skeleton h={320} /><Skeleton h={320} /></div> : d && (
        <>
          <div className="ag-summary">
            {[[Sprout, t.registeredFields, d.summary.fields, "#2f9e5b"], [Droplets, t.needWater, d.summary.needWater, "#d64541"], [Bell, t.alerts, d.summary.alerts, "#e0a21b"], [Activity, t.recordedReadings, d.summary.readings, "#3b82c4"]].map(([I, l, v, c]) => (
              <div className="ag-sum" key={l} style={{ "--c": c }}><span><I size={20} /></span><div><b>{v}</b><small>{l}</small></div></div>))}
          </div>
          {d.fields.length === 0 ? (
            <Empty icon={Sprout} title={t.noFieldsRegistered} action={<button className="primary-button" onClick={() => goto("farmRegistration")}>{t.registerFieldAction}</button>}>
              {t.noFields}</Empty>
          ) : <div className="ag-dash-grid">{d.fields.map((f) => <FieldCard key={f.fieldId} f={f} goto={goto} lang={lang} />)}</div>}
        </>
      )}
    </div>
  );
}
