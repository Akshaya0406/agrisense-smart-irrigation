"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Sprout, MapPin, Ruler, Droplets, Gauge, KeyRound, Pencil, Trash2, Power, Copy, Save, Wifi, FlaskConical, Leaf, Search, LocateFixed, Hash, Tag, Waves, ClipboardEdit, Radio, CheckCircle2, Clock, Thermometer, CloudRain, X, Sun, Zap } from "lucide-react";
import { api, fmtDateTime, API_BASE } from "@/lib/api";
import { translations, farmDisplayValue } from "@/lib/i18n";
import { Notice, Spinner, Empty, SectionHead, Pill, FieldChips } from "./ui";
import { LocalizedText, LocalizedContent } from "./LanguageTools";

const EMPTY = { farmName: "", location: "", latitude: "", longitude: "", fieldName: "", nickname: "", area: "", areaUnit: "acre", crop: "", soilType: "", growthStage: "",
  irrigationMethod: "", pumpFlowRate: "", pumpFlowUnit: "L/min", plantingDate: "", sensorId: "", riceManagementStrategy: "", riceTriggerDepthCm: "", riceTargetDepthCm: "",
  soilMoistureAlertLow: "", soilMoistureAlertHigh: "" };
const UNIT_LABEL = { acre: "Acres", gunta: "Guntas", hectare: "Hectares" };
const UNIT_M2 = { acre: 4046.8564224, gunta: 101.17141056, hectare: 10000 };
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function useOptions() {
  const [o, setO] = useState(null);
  useEffect(() => { api("/api/farms/options").then(setO).catch(() => setO({ crops: [], soils: [], stages: [], methods: [], riceStrategies: [], flowUnits: ["L/min", "L/h", "m3/h"], areaUnits: ["acre", "gunta", "hectare"] })); }, []);
  return o;
}

function Field({ label, hint, children, className = "" }) {
  return <label className={`field-label ${className}`}><LocalizedContent>{label}</LocalizedContent>{children}{hint && <small className="muted"><LocalizedText text={hint} /></small>}</label>;
}
function FormSection({ icon: Icon, title, hint, tone, children }) {
  const titleId = useId();
  return <section className={`ag-fsec ag-fsec-${tone}`} role="group" aria-labelledby={titleId}>
    <div className="ag-fsec-heading"><span><Icon size={16} /></span><h3 id={titleId}><LocalizedContent>{title}</LocalizedContent></h3></div>
    {hint && <p className="muted ag-fsec-hint"><LocalizedText text={hint} /></p>}
    <div className="ag-fsec-body">{children}</div>
  </section>;
}

function LocationPicker({ f, set, setF, t }) {
  const [results, setResults] = useState([]);
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(null);
  const hasGps = f.latitude !== "" && f.longitude !== "";

  async function search() {
    const q = f.location.trim();
    if (q.length < 2) { setNote({ type: "warn", text: "Type your village, town or district first." }); return; }
    setBusy("search"); setNote(null); setResults([]);
    try {
      const r = await api(`/api/farms/geocode?q=${encodeURIComponent(q)}`);
      setResults(r.places || []);
      if (!r.available) setNote({ type: "warn", text: r.reason });
      else if (!r.places?.length) setNote({ type: "warn", text: "No place found. Try a nearby town, or use your current location." });
    } catch (e) { setNote({ type: "warn", text: e.message }); } finally { setBusy(null); }
  }
  function pick(p) { setF((x) => ({ ...x, location: p.label, latitude: String(p.latitude), longitude: String(p.longitude) })); setResults([]); setNote({ type: "success", text: `Location set to ${p.label}.` }); }
  function here() {
    if (typeof navigator === "undefined" || !navigator.geolocation) { setNote({ type: "warn", text: "This device cannot share its location. Search for your village instead." }); return; }
    setBusy("gps"); setNote(null);
    navigator.geolocation.getCurrentPosition(async (pos) => {
      const lat = Number(pos.coords.latitude.toFixed(6)), lon = Number(pos.coords.longitude.toFixed(6));
      let label = null;
      try { label = (await api(`/api/farms/reverse?lat=${lat}&lon=${lon}`)).label; } catch { /* the coordinates are enough */ }
      setF((x) => ({ ...x, latitude: String(lat), longitude: String(lon), location: label || x.location || `GPS ${lat}, ${lon}` }));
      setNote({ type: "success", text: `Current location captured${label ? `: ${label}` : ""}. Accuracy about ${Math.round(pos.coords.accuracy)} m.` }); setBusy(null);
    }, (err) => { setNote({ type: "warn", text: err.code === 1 ? "Location permission is blocked. Allow location in your browser, or search for your village." : "Could not get your location. Search for your village instead." }); setBusy(null); },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
  }
  return (
    <div className="ag-loc">
      <Field label="Village / town / district" hint="Type a place, then press Search, or use your current location." className="ag-full">
        <div className="ag-inline">
          <input value={f.location} onChange={set("location")} required maxLength={200} placeholder="e.g. Shamshabad, Hyderabad" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); search(); } }} />
          <button type="button" className="secondary-button" onClick={search} disabled={!!busy}><Search size={15} /> {busy === "search" ? "Searching…" : t.search}</button>
        </div>
      </Field>
      <button type="button" className="ag-gps-btn" onClick={here} disabled={!!busy}><LocateFixed size={17} /> {busy === "gps" ? "Finding you…" : t.useCurrentLocation}</button>
      {results.length > 0 && <ul className="ag-results" role="listbox" aria-label="Matching places">{results.map((p) => <li key={`${p.latitude},${p.longitude}`}><button type="button" onClick={() => pick(p)}><MapPin size={14} /> <b>{p.name}</b><span>{[p.state, p.country].filter(Boolean).join(", ")}</span></button></li>)}</ul>}
      {note && <Notice type={note.type}>{note.text}</Notice>}
      {hasGps ? (
        <div className="ag-gps-chip"><CheckCircle2 size={15} /> GPS saved: {Number(f.latitude).toFixed(4)}, {Number(f.longitude).toFixed(4)}
          <button type="button" className="text-button" onClick={() => setF((x) => ({ ...x, latitude: "", longitude: "" }))} aria-label="Clear GPS"><X size={13} /> Clear</button></div>
      ) : <p className="tiny-note">No GPS yet. Weather needs it; we will try to find it from the place name when you save.</p>}
      <details className="ag-details"><summary>{t.enterCoordinates}</summary>
        <div className="ag-two"><Field label={t.latitude}><input type="number" step="any" min="-90" max="90" value={f.latitude} onChange={set("latitude")} /></Field>
          <Field label={t.longitude}><input type="number" step="any" min="-180" max="180" value={f.longitude} onChange={set("longitude")} /></Field></div></details>
    </div>
  );
}

function FieldForm({ initial, mode, options, onSubmit, onCancel, busy, fieldCode, lang }) {
  const t = translations[lang] || translations.en;
  const [f, setF] = useState(initial);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));
  const edit = mode === "edit";
  const area = Number(f.area), m2 = Number.isFinite(area) && area > 0 ? area * (UNIT_M2[f.areaUnit] || 0) : 0;
  return (
    <form className="ag-form2" onSubmit={(e) => { e.preventDefault(); onSubmit(f); }}>
      <FormSection icon={Tag} title={t.fieldDetails} tone="green">
        <Field label={t.fieldIdLabel} hint="Created automatically. It cannot be changed."><div className="ag-readonly"><Hash size={15} /><input value={fieldCode || t.assignedOnSave} readOnly aria-readonly="true" tabIndex={-1} /></div></Field>
        <Field label={t.nicknameOptional} hint={t.nicknameHint}><input value={f.nickname} onChange={set("nickname")} maxLength={120} placeholder="Optional" /></Field>
        <Field label={t.farmName}><input value={f.farmName} onChange={set("farmName")} required maxLength={120} placeholder="e.g. Reddy Farm" /></Field>
        <Field label={t.fieldNameLabel}><input value={f.fieldName} onChange={set("fieldName")} required maxLength={120} placeholder="e.g. North plot" /></Field>
      </FormSection>

      <FormSection icon={MapPin} title={t.fieldLocationTitle} tone="blue" hint={t.fieldWeatherHint}>
        <LocationPicker f={f} set={set} setF={setF} t={t} />
      </FormSection>

      <FormSection icon={Ruler} title={t.fieldSizeTitle} tone="amber">
        <div className="ag-area">
          <Field label={t.fieldAreaLabel}><input type="number" step="any" min="0.01" value={f.area} onChange={set("area")} required inputMode="decimal" placeholder="e.g. 2.5" /></Field>
          <div className="ag-units" role="radiogroup" aria-label={t.landArea}>{options.areaUnits.map((u) => <button type="button" role="radio" aria-checked={f.areaUnit === u} key={u} className={f.areaUnit === u ? "on" : ""} onClick={() => setF((p) => ({ ...p, areaUnit: u }))}>{farmDisplayValue(u, lang)}</button>)}</div>
        </div>
        <p className="ag-area-note">{m2 ? <>You entered <b>{area} {farmDisplayValue(f.areaUnit, lang)}</b> ≈ {Math.round(m2).toLocaleString("en-IN")} m² ({(m2 / UNIT_M2.acre).toFixed(2)} {farmDisplayValue("acre", lang)}, {(m2 / UNIT_M2.gunta).toFixed(1)} {farmDisplayValue("gunta", lang)})</> : <>Choose Acres, Guntas or Hectares, then type the area. 1 acre = 40 guntas.</>}</p>
      </FormSection>

      <FormSection icon={Leaf} title={t.cropAndSoil} tone="lime">
        <Field label={t.cropLabel}><select value={f.crop} onChange={set("crop")} required><option value="">{t.chooseCrop}</option>{options.crops.map((c) => <option key={c} value={c}>{farmDisplayValue(c, lang)}</option>)}</select></Field>
        <Field label={t.growthStage}><select value={f.growthStage} onChange={set("growthStage")} required><option value="">{t.chooseStage}</option>{options.stages.map((s) => <option key={s.value} value={s.value}>{farmDisplayValue(s.value, lang) || s.label}</option>)}</select></Field>
        <Field label={t.soilType}><select value={f.soilType} onChange={set("soilType")} required><option value="">{t.chooseSoil}</option>{options.soils.map((s) => <option key={s.value} value={s.value}>{farmDisplayValue(s.value, lang) || s.label}</option>)}</select></Field>
        <Field label={t.plantingDateOptional}><input type="date" max={new Date().toISOString().slice(0, 10)} value={f.plantingDate} onChange={set("plantingDate")} /></Field>
      </FormSection>

      <FormSection icon={Waves} title={t.waterAndPump} tone="teal" hint={t.pumpFlowHelp}>
        <Field label={t.irrigationMethod}><select value={f.irrigationMethod} onChange={set("irrigationMethod")} required><option value="">{t.irrigationMethod}</option>{options.methods.map((s) => <option key={s.value} value={s.value}>{farmDisplayValue(s.value, lang) || s.label}</option>)}</select></Field>
        <div className="ag-area"><Field label={t.pumpFlowRate}><input type="number" step="any" min="0" value={f.pumpFlowRate} onChange={set("pumpFlowRate")} inputMode="decimal" placeholder="e.g. 300" /></Field>
          <Field label="Unit"><select value={f.pumpFlowUnit} onChange={set("pumpFlowUnit")}>{options.flowUnits.map((u) => <option key={u}>{u}</option>)}</select></Field></div>
      </FormSection>

      <FormSection icon={Gauge} title={t.moistureAlertThresholds} tone="lime" hint="Optional per-field alert limits. Leave both blank to use the crop and soil defaults.">
        <div className="ag-two">
          <Field label={t.alertAtOrBelow}><input type="number" step="0.1" min="0" max="100" value={f.soilMoistureAlertLow} onChange={set("soilMoistureAlertLow")} inputMode="decimal" placeholder="Optional" /></Field>
          <Field label={t.alertAtOrAbove}><input type="number" step="0.1" min="0" max="100" value={f.soilMoistureAlertHigh} onChange={set("soilMoistureAlertHigh")} inputMode="decimal" placeholder="Optional" /></Field>
        </div>
        <p className="tiny-note">Set both values, with the low limit below the high limit. These limits change alerts only, not irrigation recommendations.</p>
      </FormSection>

      {f.crop === "rice" && (
        <FormSection icon={Waves} title="Rice water management" tone="teal" hint="Use the locally approved strategy and field targets. AgriSense will not guess these values.">
          <Field label="Rice irrigation strategy">
            <select value={f.riceManagementStrategy} onChange={set("riceManagementStrategy")}>
              <option value="">Choose locally used strategy</option>
              {(options.riceStrategies || []).map((s) => <option key={s.value} value={s.value}>{farmDisplayValue(s.value, lang) || s.label}</option>)}
            </select>
          </Field>
          <div className="ag-area">
            <Field label={f.riceManagementStrategy === "alternate_wetting_drying" ? "Irrigate when water table is this far below soil (cm)" : "Minimum standing-water depth before irrigating (cm)"}>
              <input type="number" step="0.1" min="0" max="100" value={f.riceTriggerDepthCm} onChange={set("riceTriggerDepthCm")} />
            </Field>
            <Field label={f.riceManagementStrategy === "alternate_wetting_drying" ? "Standing-water depth after refill (cm)" : "Standing-water target after refill (cm)"}>
              <input type="number" step="0.1" min="0" max="100" value={f.riceTargetDepthCm} onChange={set("riceTargetDepthCm")} />
            </Field>
          </div>
          <p className="tiny-note">{f.riceManagementStrategy === "alternate_wetting_drying"
            ? "For AWD, the water-table reading is measured down from the soil surface; the refill target is standing water above the surface."
            : "For continuous flooding, the field-water reading and both configured depths are standing water above the soil surface."}</p>
        </FormSection>
      )}

      <FormSection icon={Radio} title={t.soilSensor} tone="violet">
        <Field label={t.sensor} hint={t.sensorIdHint}><input value={f.sensorId} onChange={set("sensorId")} required maxLength={64} placeholder="e.g. SOIL-001" /></Field>
      </FormSection>

      <div className="ag-form-actions">
        <button className="primary-button ag-big" disabled={busy} type="submit"><Save size={17} /> {busy ? t.loading : edit ? t.saveChanges : t.registerFarmAndField}</button>
        {onCancel && <button type="button" className="secondary-button" onClick={onCancel}>{t.cancel}</button>}
      </div>
    </form>
  );
}

const toForm = (x) => ({ farmName: x.farmName ?? "", location: x.location ?? "", latitude: x.latitude ?? "", longitude: x.longitude ?? "", fieldName: x.fieldName ?? "", nickname: x.nickname ?? "", area: x.area ?? "",
  areaUnit: x.areaUnit ?? "acre", crop: x.crop ?? "", soilType: x.soilType ?? "", growthStage: x.growthStage ?? "", irrigationMethod: x.irrigationMethod ?? "",
  pumpFlowRate: x.pumpFlowRate ?? "", pumpFlowUnit: x.pumpFlowUnit ?? "L/min", plantingDate: x.plantingDate ? String(x.plantingDate).slice(0, 10) : "", sensorId: x.sensorId ?? "",
  riceManagementStrategy: x.riceManagementStrategy ?? "", riceTriggerDepthCm: x.riceTriggerDepthCm ?? "", riceTargetDepthCm: x.riceTargetDepthCm ?? "",
  soilMoistureAlertLow: x.soilMoistureAlertLow ?? "", soilMoistureAlertHigh: x.soilMoistureAlertHigh ?? "" });

export function KeyBox({ k, onClose }) {
  const [copied, setCopied] = useState(false);
  return (
    <Notice type="warn">
      <b>Sensor connection key (shown only once)</b>
      <div className="ag-key" style={{ wordBreak: "break-all" }}>{k.sensorIngestKey}</div>
      <p className="muted">Give this key and your sensor ID to the person who installs your sensor. If you lose it, create a new key.</p>
      <div className="w12-actions">
        <button className="secondary-button" onClick={async () => { try { await navigator.clipboard.writeText(k.sensorIngestKey); setCopied(true); } catch { /* clipboard blocked */ } }}><Copy size={14} /> {copied ? "Copied" : "Copy key"}</button>
        <button className="text-button" onClick={onClose}>I have saved it</button>
      </div>
    </Notice>
  );
}

export function FarmRegistration({ farms, onChanged, lang }) {
  const t = translations[lang] || translations.en;
  const options = useOptions();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [key, setKey] = useState(null);
  const [editing, setEditing] = useState(null);
  if (!options) return <Spinner />;

  const run = async (fn, ok) => {
    setBusy(true); setMsg(null);
    try { const r = await fn(); setMsg({ type: "success", text: ok(r) }); await onChanged?.(r); window.scrollTo({ top: 0, behavior: "smooth" }); }
    catch (e) { setMsg({ type: "warn", text: e.message, details: e.details }); window.scrollTo({ top: 0, behavior: "smooth" }); }
    finally { setBusy(false); }
  };

  return (
    <div className="ag-page ag-reg-bg">
      <div className="ag-reg-hero"><span className="ag-reg-ic"><Sprout size={26} /></span><div><h2>{t.registerFieldTitle}</h2><p>{t.registerFieldIntro}</p></div></div>
      {msg && <Notice type={msg.type}>{msg.text}{msg.details?.length > 1 && <ul>{msg.details.map((d) => <li key={d}>{d}</li>)}</ul>}</Notice>}
      {key && <KeyBox k={key} onClose={() => setKey(null)} />}

      <div className="panel-card ag-reg-card">
        <h3 className="card-heading"><Leaf size={16} /> {t.addNewFieldHeading}</h3>
        <FieldForm key={farms.length} mode="new" options={options} busy={busy} initial={EMPTY} lang={lang}
          onSubmit={(f) => run(() => api("/api/farms", { method: "POST", body: f }), (r) => { setKey(r); return `${r.message} Field ID ${r.farm?.fieldCode || ""}. ${r.geocodeNote || ""}`; })} />
      </div>

      <h3 className="card-heading"><Droplets size={16} /> {t.yourRegisteredFields} ({farms.length})</h3>
      {farms.length === 0 && <Empty icon={Sprout} title={t.noFieldsRegisteredTitle}>{t.registerFirstFieldHelp}</Empty>}
      <div className="ag-grid-2">
        {farms.map((x) => (
          <div className="panel-card ag-field-card" key={x.fieldId}>
            {editing === x.fieldId ? (
              <FieldForm mode="edit" options={options} busy={busy} initial={toForm(x)} fieldCode={x.fieldCode} lang={lang} onCancel={() => setEditing(null)}
                onSubmit={(f) => run(() => api(`/api/farms/fields/${x.fieldId}`, { method: "PUT", body: f }), (r) => { setEditing(null); return r.message; })} />
            ) : (
              <>
                <div className="ag-row-between"><h4><Leaf size={15} /> {x.nickname ? `${x.nickname}` : x.fieldName}</h4><Pill tone={x.sensorStatus === "active" ? "good" : "neutral"} icon={Power}>{x.sensorStatus === "active" ? t.active : t.disabled}</Pill></div>
                <p className="muted"><Hash size={13} /> {x.fieldCode || "—"}{x.nickname ? ` · ${x.fieldName}` : ""}</p>
                <p className="muted"><MapPin size={13} /> {x.farmName} · {x.location}{x.latitude != null ? ` (${Number(x.latitude).toFixed(3)}, ${Number(x.longitude).toFixed(3)})` : ""}</p>
                <ul className="ag-facts">
                  <li><Ruler size={14} /> {x.area} {farmDisplayValue(x.areaUnit, lang)}</li><li><Leaf size={14} /> {farmDisplayValue(x.crop, lang)} · {farmDisplayValue(x.growthStage, lang) || "stage?"}</li>
                  <li><Droplets size={14} /> {farmDisplayValue(x.soilType, lang) || "soil?"} · {farmDisplayValue(x.irrigationMethod, lang) || "method?"}</li>
                  <li><Gauge size={14} /> Pump: {x.pumpFlowRate ? `${x.pumpFlowRate} ${x.pumpFlowUnit}` : "not set"}</li><li><Wifi size={14} /> Sensor {x.sensorId}</li>
                </ul>
                {x.profileMissing?.length > 0 && <Notice type="warn">Missing: {x.profileMissing.join(", ")}. Press Edit to complete.</Notice>}
                <div className="w12-actions">
                  <button className="secondary-button" onClick={() => setEditing(x.fieldId)}><Pencil size={14} /> Edit</button>
                  <button className="secondary-button" disabled={busy} onClick={() => run(() => api(`/api/farms/fields/${x.fieldId}`, { method: "PUT", body: { sensorStatus: x.sensorStatus === "active" ? "inactive" : "active" } }), () => t.sensorStatusUpdated)}><Power size={14} /> {x.sensorStatus === "active" ? t.deactivateSensor : t.activateSensor}</button>
                  <button className="text-button ag-danger" disabled={busy} onClick={() => confirm(`Delete field "${x.fieldName}"? Its sensor readings and schedules will be deleted too. This cannot be undone.`) && run(() => api(`/api/farms/${x.fieldId}`, { method: "DELETE" }), () => "Field deleted.")}><Trash2 size={14} /> Delete</button>
                </div>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- Sensor data input */
const READING_EMPTY = { soilMoisture: "", soilTemperature: "", airTemperature: "", tempUnit: "C", humidity: "", waterLevel: "", fieldWaterDepthCm: "", rainfall: "", rainUnit: "mm", timestamp: "" };

function SaveResult({ res }) {
  if (!res) return null;
  if (!res.ok) return <Notice type="warn"><b>{res.e.message}</b>{res.e.details?.length > 0 && <ul>{res.e.details.map((d) => <li key={d}>{d}</li>)}</ul>}</Notice>;
  const sched = res.r.schedule;
  return (
    <Notice type="success">
      <b>{res.r.message}</b> Soil moisture {res.r.reading.soilMoisture}%{res.r.normalizationSummary?.status ? ` (${res.r.normalizationSummary.status.replace("_", " ").toLowerCase()})` : ""}, saved {fmtDateTime(res.r.reading.recordedAt)}.
      {sched && <p><b>Irrigation advice:</b> {sched.statusLabel}. {sched.needsIrrigation ? `About ${sched.volumeLitres.toLocaleString("en-IN")} litres. Open Irrigation Schedule to confirm.` : "No water needed now."}</p>}
      {res.r.scheduleError && <p>{res.r.scheduleError}</p>}
    </Notice>
  );
}

function ManualEntry({ farms, field, fieldId, onSaved, t }) {
  const [v, setV] = useState(READING_EMPTY);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState(null);
  const set = (k) => (e) => setV((p) => ({ ...p, [k]: e.target.value }));
  async function submit(e) {
    e.preventDefault(); setBusy(true); setRes(null);
    const body = { fieldId, sensorId: field.sensorId, tempUnit: v.tempUnit, rainUnit: v.rainUnit };
    for (const k of ["soilMoisture", "soilTemperature", "airTemperature", "humidity", "waterLevel", "fieldWaterDepthCm", "rainfall"]) if (v[k] !== "") body[k] = Number(v[k]);
    if (v.timestamp) body.timestamp = new Date(v.timestamp).toISOString();
    try { const r = await api("/api/readings", { method: "POST", body }); setRes({ ok: true, r }); setV(READING_EMPTY); onSaved?.(r); }
    catch (er) { setRes({ ok: false, e: er }); } finally { setBusy(false); }
  }
  return (
    <>
      <div className="panel-card ag-manual">
        <p className="muted">Type what your sensor or probe shows. Numbers that are not possible are rejected, never changed.</p>
        <form className="ag-form2 ag-read-grid" onSubmit={submit}>
          <Field label={t.sensor}><div className="ag-readonly"><Radio size={15} /><input value={field?.sensorId || ""} readOnly /></div></Field>
          <Field label={`${t.soilMoisture} (%)`} hint="0 to 100"><div className="ag-with-ic s-moist"><Droplets size={16} /><input type="number" step="0.1" min="0" max="100" required value={v.soilMoisture} onChange={set("soilMoisture")} inputMode="decimal" /></div></Field>
          <Field label={t.soilTemperature}><div className="ag-with-ic s-soil"><Thermometer size={16} /><input type="number" step="0.1" value={v.soilTemperature} onChange={set("soilTemperature")} inputMode="decimal" /></div></Field>
          <Field label={t.airTemperature}><div className="ag-with-ic s-air"><Sun size={16} /><input type="number" step="0.1" value={v.airTemperature} onChange={set("airTemperature")} inputMode="decimal" /></div></Field>
          <Field label={t.temperatureUnit}><select value={v.tempUnit} onChange={set("tempUnit")}><option value="C">°C</option><option value="F">°F</option></select></Field>
          <Field label={`${t.humidity} (%)`}><input type="number" step="0.1" min="0" max="100" value={v.humidity} onChange={set("humidity")} inputMode="decimal" /></Field>
          <Field label={t.waterTankLevel}><input type="number" step="0.1" min="0" max="100" value={v.waterLevel} onChange={set("waterLevel")} inputMode="decimal" /></Field>
          {field.crop === "rice" && <Field
            label={field.riceManagementStrategy === "continuous_flooding" ? "Standing-water depth above soil (cm)" : "Water-table depth below soil (cm)"}
            hint={field.riceManagementStrategy ? "Enter the field measurement that matches the selected rice strategy." : "Select and save a local rice strategy before recording this measurement."}>
            <input type="number" step="0.1" min="0" max="100" value={v.fieldWaterDepthCm} onChange={set("fieldWaterDepthCm")} inputMode="decimal" disabled={!field.riceManagementStrategy} />
          </Field>}
          <Field label={t.rainfallLabel}><div className="ag-with-ic s-rain"><CloudRain size={16} /><input type="number" step="0.1" min="0" value={v.rainfall} onChange={set("rainfall")} inputMode="decimal" /></div></Field>
          <Field label={t.rainfallUnit}><select value={v.rainUnit} onChange={set("rainUnit")}><option value="mm">mm</option><option value="in">inch</option></select></Field>
          <Field label={t.readingTimeOptional} hint="Leave empty for now."><input type="datetime-local" value={v.timestamp} onChange={set("timestamp")} /></Field>
          <div className="ag-form-actions ag-full"><button className="primary-button ag-big" disabled={busy || !fieldId} type="submit"><Save size={17} /> {busy ? t.loading : t.saveReadingUpdateAdvice}</button></div>
        </form>
      </div>
      <SaveResult res={res} />
    </>
  );
}

function SensorConnection({ field, fieldId, onSaved, t }) {
  const [st, setSt] = useState(null);
  const [key, setKey] = useState(null);
  const [busy, setBusy] = useState(null);
  const [res, setRes] = useState(null);
  const [err, setErr] = useState(null);
  const base = API_BASE || window.location.origin;
  const alive = useRef(true);
  const load = () => api(`/api/sensors/status?fieldId=${fieldId}`).then((d) => alive.current && setSt(d)).catch((e) => alive.current && setErr(e.message));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { alive.current = true; setSt(null); setKey(null); setRes(null); setErr(null); load(); return () => { alive.current = false; }; }, [fieldId]);

  async function newKey() {
    if (!confirm("Create a new connection key? A key you made earlier will stop working.")) return;
    setBusy("key"); setErr(null);
    try { setKey(await api(`/api/farms/fields/${fieldId}/sensor-key`, { method: "POST" })); load(); } catch (e) { setErr(e.message); } finally { setBusy(null); }
  }
  async function test(scenario) {
    setBusy(scenario); setRes(null); setErr(null);
    try { const r = await api("/api/sensors/simulate", { method: "POST", body: { fieldId, scenario } }); setRes({ ok: true, r }); onSaved?.(r); load(); }
    catch (e) { setRes({ ok: false, e }); } finally { setBusy(null); }
  }
  const state = st?.state;
  return (
    <>
      <div className={`ag-conn ag-conn-${state || "wait"}`} role="status">
        <span className="ag-conn-ic">{state === "connected" ? <Zap size={22} /> : <Radio size={22} />}</span>
        <div>
          <b>{state === "connected" ? "Your sensor is connected" : state === "silent" ? "Your sensor has gone quiet" : "Waiting for your sensor"}</b>
          <p>{state === "connected" ? `Last signal ${fmtDateTime(st.lastDeviceReadingAt)}. ${st.deviceReadings} reading${st.deviceReadings === 1 ? "" : "s"} received from the sensor.`
            : state === "silent" ? `The last signal was ${fmtDateTime(st.lastDeviceReadingAt)}. Check the sensor power and network.`
              : "No reading has come from the physical sensor yet. You can still test everything below without any hardware."}</p>
        </div>
      </div>
      {err && <Notice type="warn">{err}</Notice>}

      <div className="panel-card ag-steps">
        <h3 className="card-heading"><Wifi size={16} /> {t.iotConnection}</h3>
        <ol>
          <li><b>Your sensor ID</b><div className="ag-copyline"><code>{field.sensorId}</code><button className="secondary-button" onClick={() => navigator.clipboard?.writeText(field.sensorId)}><Copy size={13} /> Copy</button></div>
            <small className="muted">Already linked to <b>{field.fieldName}</b>, so readings always go to the right field.</small></li>
          <li><b>Connection key</b><p className="muted">The key proves a reading really comes from your sensor. Give it, with the sensor ID, to the person who sets up your sensor.</p>
            <button className="secondary-button" onClick={newKey} disabled={!!busy}><KeyRound size={14} /> {busy === "key" ? "Creating…" : st?.hasKey ? "Create a new key" : "Create connection key"}</button></li>
        </ol>
        {key && <KeyBox k={key} onClose={() => setKey(null)} />}
        <details className="ag-details"><summary>Details for your sensor installer</summary>
          <dl className="ag-dl"><dt>Server address</dt><dd><code>{base}/api/sensors/ingest</code></dd><dt>Sensor ID</dt><dd><code>{field.sensorId}</code></dd><dt>Key header</dt><dd><code>X-Sensor-Key</code></dd></dl>
          <p className="tiny-note">Ask your sensor supplier to send readings to this address together with the key.</p></details>
      </div>

      <div className="panel-card ag-test">
        <h3 className="card-heading"><FlaskConical size={16} /> Try it without a sensor</h3>
        <p className="muted">Send a pretend reading to see the whole system work. Test readings are saved to this field and clearly marked as “Test reading”.</p>
        <div className="ag-test-btns">
          <button className="secondary-button" disabled={!!busy} onClick={() => test("normal")}><Droplets size={15} /> {busy === "normal" ? "Sending…" : "Normal reading"}</button>
          <button className="secondary-button" disabled={!!busy} onClick={() => test("dry")}><Sun size={15} /> {busy === "dry" ? "Sending…" : "Dry soil"}</button>
          <button className="secondary-button" disabled={!!busy} onClick={() => test("wet")}><CloudRain size={15} /> {busy === "wet" ? "Sending…" : "After rain"}</button>
        </div>
      </div>
      <SaveResult res={res} />
    </>
  );
}

export function SensorInput({ farms, selectedFieldId, onSaved, lang }) {
  const t = translations[lang] || translations.en;
  const [fieldId, setFieldId] = useState(selectedFieldId || farms[0]?.fieldId || "");
  const [tab, setTab] = useState("manual");
  useEffect(() => { if (selectedFieldId) setFieldId(selectedFieldId); }, [selectedFieldId]);
  useEffect(() => { if (!farms.some((f) => f.fieldId === fieldId)) setFieldId(farms[0]?.fieldId || ""); }, [farms, fieldId]);
  const field = farms.find((f) => f.fieldId === fieldId);

  if (!farms.length) return <div className="ag-page"><SectionHead icon={Droplets} title={t.sensorDataTitle} /><Empty icon={Sprout} title={t.noFieldsForSensor}>{t.sensorReadingsNeedField}</Empty></div>;
  return (
    <div className="ag-page ag-sensor-bg">
      <div className="ag-sensor-hero"><span className="ag-reg-ic"><Droplets size={24} /></span><div><h2>{t.sensorDataTitle}</h2><p>{t.sensorDataIntro}</p></div></div>
      <FieldChips farms={farms} value={fieldId} onChange={setFieldId} label={t.selectField} />
      <div className="ag-tabs" role="tablist" aria-label="How to add sensor data">
        <button role="tab" aria-selected={tab === "manual"} className={tab === "manual" ? "on" : ""} onClick={() => setTab("manual")}><ClipboardEdit size={16} /> {t.manualEntry}</button>
        <button role="tab" aria-selected={tab === "iot"} className={tab === "iot" ? "on" : ""} onClick={() => setTab("iot")}><Radio size={16} /> {t.iotConnection}</button>
      </div>
      {field && (tab === "manual" ? <ManualEntry farms={farms} field={field} fieldId={fieldId} onSaved={onSaved} t={t} /> : <SensorConnection key={fieldId} field={field} fieldId={fieldId} onSaved={onSaved} t={t} />)}
    </div>
  );
}
