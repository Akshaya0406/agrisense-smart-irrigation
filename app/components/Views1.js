"use client";
import { useCallback, useEffect, useState } from "react";
import { Droplets, Thermometer, Wind, CloudRain, CalendarDays, CloudSun, Cloud, Sun, Umbrella, Satellite, RefreshCw, Info } from "lucide-react";
import { api, fmtDateTime, fmtNum } from "@/lib/api";
import { translations } from "@/lib/i18n";
import { Empty, ErrorBox, Notice, SectionHead, Skeleton, FieldChips } from "./ui";
import { LanguageTools } from "./LanguageTools";
import { LocalizedText } from "./LanguageTools";

function useLoad(fn, deps) {
  const [s, setS] = useState({ loading: true, data: null, error: null });
  const load = useCallback(async () => {
    setS((p) => ({ ...p, loading: true, error: null }));
    try { setS({ loading: false, data: await fn(), error: null }); }
    catch (e) { if (e.name !== "AbortError") setS({ loading: false, data: null, error: e.message }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { load(); }, [load]);
  return { ...s, reload: load };
}

/* ---------------- Weather forecast (separate page, after Schedule) ---------------- */
const wIcon = (c) => (/rain|drizzle|thunder/i.test(c || "") ? CloudRain : /cloud/i.test(c || "") ? Cloud : /clear|sun/i.test(c || "") ? Sun : CloudSun);

export function Weather({ field, farms = [], setFieldId, goto, refreshKey, lang = "en" }) {
  const t = translations[lang] || translations.en;
  const locale = { en: "en-IN", hi: "hi-IN", kn: "kn-IN" }[lang] || "en-IN";
  const w = useLoad(() => api(`/api/weather?fieldId=${field.fieldId}`), [field.fieldId, refreshKey]);
  const x = w.data?.weather;
  return (
    <div className="ag-page ag-weather-bg">
      <SectionHead icon={CloudSun} title={`${t.weatherForecast} · ${field.fieldName}`} hint={t.farmLocation}>
        <button className="secondary-button" onClick={w.reload}><RefreshCw size={14} /> {t.refresh}</button></SectionHead>
      <FieldChips farms={farms} value={field.fieldId} onChange={setFieldId} label={t.selectField} />
      {w.loading ? <Skeleton h={260} /> : w.error ? <ErrorBox message={w.error} onRetry={w.reload} /> : !x?.available ? (
        <Empty icon={Satellite} title={t.weatherUnavailable} action={<button className="secondary-button" onClick={() => goto("farmRegistration")}>{t.checkFarmLocation}</button>}>
          {x?.reason && <><span>{x.reason}</span><LanguageTools text={x.reason} lang={lang} /></>} {t.weatherRainNote}</Empty>
      ) : (
        <>
          <Notice type="success"><Satellite size={14} /> <b>{t.liveWeatherData}</b> {x.provider}, {fmtDateTime(x.fetchedAt)}{x.cached ? " (cached for up to 10 minutes)" : ""}. {t.location}: {x.place || w.data.field.location} ({fmtNum(x.coordinates.lat, 3)}, {fmtNum(x.coordinates.lon, 3)}).</Notice>
          <div className="weather-hero-card ag-weather-hero">
            <div className="weather-temp-main"><b>{fmtNum(x.current.temp, 0)}°C</b><span><LocalizedText text={x.current.description || x.current.condition} lang={lang} />
              </span><LanguageTools text={x.current.description || x.current.condition || ""} lang={lang} /></div>
            <div className="weather-meta-tags">
              <span><Thermometer size={14} /> {t.feelsLike} {fmtNum(x.current.feelsLike, 0)}°C</span><span><Wind size={14} /> {t.humidityLabel} {fmtNum(x.current.humidity, 0)}%</span>
              <span><Wind size={14} /> {t.wind} {fmtNum(x.current.windSpeed)} m/s</span><span><Umbrella size={14} /> {t.rainProbability} {fmtNum(x.current.rainProbabilityNext3h, 0)}%</span>
              <span><CloudRain size={14} /> {t.rainLastHour} {fmtNum(x.current.rainLastHourMm)} mm</span></div>
          </div>
          <h3 className="card-heading"><CalendarDays size={16} /> {t.nextDays}</h3>
          <div className="weather-forecast-strip ag-forecast">
            {x.forecast.map((d) => { const I = wIcon(d.condition); return (
              <div className="forecast-day-cell ag-day" key={d.date}><b>{new Date(`${d.date}T12:00:00`).toLocaleDateString(locale, { weekday: "short" })}</b><small>{d.date.slice(5)}</small><I size={26} />
                <span>{fmtNum(d.tempMax, 0)}° / {fmtNum(d.tempMin, 0)}°</span><span><LocalizedText text={d.condition} lang={lang} /></span><span className="ag-rain"><Umbrella size={12} /> {d.rainProbability}%</span>
                {d.condition && <LanguageTools text={d.condition} lang={lang} />}
                <span className="ag-rain"><Droplets size={12} /> {d.rainAmount} mm</span>{d.partial && <small className="muted">{t.partialDay}</small>}</div>); })}
          </div>
          <div className="panel-card"><p className="muted"><Info size={14} /> {t.weatherRainNote}</p></div>
        </>
      )}
    </div>
  );
}
