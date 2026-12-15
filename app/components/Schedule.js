"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarDays, CheckCheck, CheckCircle2, Clock, CloudRain, Droplets, History as HistoryIcon, Leaf, MapPin, RefreshCw, Ruler, ShieldCheck, SkipForward, Sprout, Timer } from "lucide-react";
import { api, fmtDateTime, fmtNum, minutesToText } from "@/lib/api";
import { FARMER_STATUS, fieldTitle } from "@/lib/status";
import { Skeleton, ErrorBox, Empty, Notice, Pill, FieldChips } from "./ui";
import { translations, farmDisplayValue } from "@/lib/i18n";
import { LanguageTools, LocalizedText } from "./LanguageTools";

const ACTION_TONE = { irrigate: "bad", plan: "warn", defer: "info", wait: "good", blocked: "neutral" };
const STATUS_KEY = { recommended: "pendingConfirmation", scheduled: "scheduledByYou", skipped: "skippedByYou", farmer_confirmed_done: "doneReported" };

function formatSlot(date) {
  return date ? new Date(date).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "Not available";
}

function localInputDate(date = new Date()) {
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

function ScheduleCard({ field, goto, refreshKey, tick, onChanged, lang }) {
  const t = translations[lang] || translations.en;
  const [s, setS] = useState({ loading: true });
  const [hist, setHist] = useState(null);
  const [histError, setHistError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState(null);
  const [selectedStart, setSelectedStart] = useState("");
  const [customDate, setCustomDate] = useState(localInputDate());
  const [customTime, setCustomTime] = useState("");
const [timeEvaluation, setTimeEvaluation] = useState(null);
const [evaluatingTime, setEvaluatingTime] = useState(false);
const [evaluatedStartAt, setEvaluatedStartAt] = useState("");
  const alive = useRef(true);

  const load = useCallback(async (refresh = true) => {
    try { const d = await api(`/api/irrigation/latest?fieldId=${field.fieldId}${refresh ? "" : "&refresh=0"}`); if (alive.current) setS({ data: d }); }
    catch (e) { if (alive.current) setS((p) => ({ ...p, loading: false, error: e.message })); }
  }, [field.fieldId]);
  const loadHist = useCallback(async () => {
    try { const d = await api(`/api/irrigation/history?fieldId=${field.fieldId}&limit=10`); if (alive.current) { setHist(d.schedules); setHistError(null); } }
    catch (e) { if (alive.current) { setHistError(e.message); setHist([]); } }
  }, [field.fieldId]);
  useEffect(() => { alive.current = true; setS({ loading: true }); load(true); return () => { alive.current = false; }; }, [load, refreshKey]);
  // "Update all" recalculates every field from its newest saved reading.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (tick > 0) update(); }, [tick]);

  async function update() {
    setBusy("update"); setMsg(null);
    try { await api("/api/irrigation/recommend", { method: "POST", body: { fieldId: field.fieldId } }); await load(false); if (hist) await loadHist(); onChanged?.(); setMsg({ type: "success", text: "Advice updated from your latest saved reading." }); }
    catch (e) { setMsg({ type: "warn", text: e.message }); } finally { setBusy(null); }
  }
  async function mark(id, status, startAt) {
    setBusy(status); setMsg(null);
    try { const r = await api(`/api/irrigation/schedules/${id}/status`, { method: "PATCH", body: { status, ...(startAt ? { startAt } : {}) } }); await load(false); if (hist) await loadHist(); setMsg({ type: "success", text: r.meaning }); onChanged?.(); }
    catch (e) { setMsg({ type: "warn", text: e.message }); if (e.code === "SUPERSEDED") await load(false); } finally { setBusy(null); }
  }

  async function startPumpSimulationNow() {
    setBusy("start-pump");
    setMsg(null);
    try {
      const r = await api("/api/virtual-iot/pump/start-scheduled", {
        method: "POST",
        body: { scheduleId: sc.id }
      });
      await load(false);
      setMsg({ type: "success", text: r.message || "Pump simulation started." });
      onChanged?.();
    } catch (e) {
      setMsg({ type: "warn", text: e.message });
      await load(false);
    } finally {
      setBusy(null);
    }
  }
  async function stopPumpSimulation() {
    setBusy("stop-pump");
    setMsg(null);
    try {
      const r = await api("/api/virtual-iot/pump/stop", {
        method: "POST",
        body: { fieldId: field.fieldId }
      });
      await load(false);
      setMsg({ type: "success", text: r.message || "Pump simulation stopped." });
    } catch (e) {
      setMsg({ type: "warn", text: e.message });
    } finally {
      setBusy(null);
    }
  }

  const d = s.data, sc = d?.schedule;
  const simulationNeedsPolling = sc?.farmerStatus === "scheduled" &&
    !["completed", "failed", "cancelled", "stopped_early"].includes(sc?.simulationStatus);
  useEffect(() => {
    if (!simulationNeedsPolling) return;
    const timer = setInterval(() => load(false), 5000);
    return () => clearInterval(timer);
  }, [simulationNeedsPolling, load]);

  const fs = sc ? FARMER_STATUS[sc.farmerStatus] : null;
  const farmerStatusText = sc ? (t[STATUS_KEY[sc.farmerStatus]] || fs?.label) : "";
  const speechText = sc
    ? `Irrigation schedule for ${fieldTitle(field)}. ${sc.statusLabel}. ${sc.needsIrrigation ? `${sc.volumeLitres} litres of water, with a pump runtime of ${minutesToText(sc.durationMinutes) || "not available"}.` : "No irrigation is recommended from the latest saved reading."} ${sc.scheduleOptimization?.message || ""} ${sc.reasons?.join(" ") || ""}`
    : "Irrigation advice is not available yet.";
  const slots = sc?.scheduleOptimization?.slots || [];
  const flowLpm = Number(sc?.pump?.flowLpm);
  const durationMinutes = Number(sc?.durationMinutes);
  const maxRuntimeHours = Number(sc?.maxRuntimeHours) || 12;
  const safetyReviewRequired = Boolean(sc?.needsIrrigation && (
    sc?.status === "review_required" ||
    sc?.pump?.status !== "ok" || !Number.isFinite(flowLpm) || flowLpm <= 0 ||
    sc?.durationMinutes == null || !Number.isFinite(durationMinutes) || durationMinutes <= 0 || durationMinutes > maxRuntimeHours * 60 ||
    sc?.scheduleOptimization?.status !== "optimized"
  ));
  useEffect(() => {
    if (sc?.scheduleOptimization?.recommendedSlot?.startAt) setSelectedStart(sc.scheduleOptimization.recommendedSlot.startAt);
    else setSelectedStart("");
  }, [sc?.id, sc?.revision, sc?.scheduleOptimization?.recommendedSlot?.startAt]);

  async function checkSelectedTime() {
  if (!sc?.id || !chosenStartAt) return;

  setEvaluatingTime(true);
  setTimeEvaluation(null);
  setEvaluatedStartAt("");

  try {
    const r = await api(`/api/irrigation/schedules/${sc.id}/evaluate-time`, {
      method: "POST",
      body: { startAt: chosenStartAt }
    });

    setTimeEvaluation(r);
    if (r.suitable) setEvaluatedStartAt(chosenStartAt);
  } catch (e) {
    setTimeEvaluation({ suitable: false, reason: e.message });
  } finally {
    setEvaluatingTime(false);
  }
}
const customStart = customDate && customTime ? new Date(`${customDate}T${customTime}`) : null;
  const chosenStartAt = selectedStart === "custom"
    ? (customStart && Number.isFinite(customStart.getTime()) ? customStart.toISOString() : "")
    : selectedStart;
  const canSchedule = Boolean(
  sc?.needsIrrigation &&
  !safetyReviewRequired &&
  d?.isCurrent &&
  chosenStartAt &&
  sc.farmerStatus !== "scheduled" &&
  timeEvaluation?.suitable === true &&
  evaluatedStartAt === chosenStartAt
);

  return (
    <article className={`ag-sched-card ${sc?.needsIrrigation ? (sc.action === "irrigate" ? "need-now" : "need-plan") : "no-need"}`} aria-label={`${t.recommendation} ${fieldTitle(field)}`}>
      <header className="ag-sched-head">
        <div><h3><Leaf size={18} /> {fieldTitle(field)}</h3>
          <p><MapPin size={12} /> {field.farmName} | <Sprout size={12} /> {farmDisplayValue(field.crop, lang)} | <Ruler size={12} /> {field.area} {farmDisplayValue(field.areaUnit, lang)}</p></div>
        <button className="primary-button" onClick={update} disabled={!!busy}><RefreshCw size={15} className={busy === "update" ? "ag-spin" : ""} /> {busy === "update" ? t.loading : t.updateAdvice}</button>
      </header>
      {msg && <Notice type={msg.type}>{msg.text}</Notice>}
      {s.loading && !d ? <Skeleton h={200} /> : s.error && !d ? <ErrorBox message={s.error} onRetry={() => load(true)} /> : !sc ? (
        <Empty icon={CalendarDays} title={t.noAdviceYet} action={<button className="primary-button" onClick={() => goto("sensorInput")}>{t.enterSensorReading}</button>}>{t.noReading}</Empty>
      ) : (
        <>
          {d.refreshError && <Notice type="warn">{d.refreshError}</Notice>}
          {!d.isCurrent && <Notice type="warn">A newer reading is available. Update the advice before scheduling.</Notice>}
          <div className="ag-sched-banner">
            <Pill tone={ACTION_TONE[sc.action]} icon={sc.needsIrrigation ? Droplets : CheckCircle2}>{sc.statusLabel}</Pill>
            <span className="tiny-note">{t.lastChecked} {fmtDateTime(sc.createdAt)}</span>
            <LocalizedText text={speechText} lang={lang} as="p" className="ag-language-translation" />
            <LanguageTools text={speechText} lang={lang} />
          </div>

          <div className="ag-sfacts">
            <div className="ag-sfact" style={{ "--c": "#169b9b" }}><span><Droplets size={18} /></span><div><small>{t.waterNeeded}</small><b>{sc.needsIrrigation ? `${fmtNum(sc.volumeLitres, 0)} litres` : t.noIrrigation}</b></div></div>
            <div className="ag-sfact" style={{ "--c": "#e0a21b" }}><span><Timer size={18} /></span><div><small>{t.estimatedPumpTime}</small><b>{sc.needsIrrigation ? minutesToText(sc.durationMinutes) || t.noReading : t.noIrrigation}</b></div></div>
            <div className="ag-sfact" style={{ "--c": "#7a5bb5" }}><span><Droplets size={18} /></span><div><small>{t.latestMoisture}</small><b>{sc.soil?.thetaPct == null ? t.noReading : `${fmtNum(sc.soil.thetaPct, 1)}%`}</b></div></div>
            <div className="ag-sfact" style={{ "--c": "#3b82c4" }}><span><Clock size={18} /></span><div><small>{t.sensorReading}</small><b>{fmtDateTime(sc.readingRecordedAt)}</b></div></div>
          </div>

          {sc.needsIrrigation && (
            <section className="ag-sched-breakdown" aria-label="Suggested irrigation times">
              <h3><CalendarDays size={17} /> {t.suggestedTimes}</h3>
              {slots.length ? (
                <div className="ag-slot-list">
                  {slots.slice(0, 4).map((slot) => (
                    <label className="ag-slot-option" key={slot.startAt}>
                      <input type="radio" name={`slot-${sc.id}`} value={slot.startAt} checked={selectedStart === slot.startAt} onChange={() => setSelectedStart(slot.startAt)} disabled={sc.farmerStatus === "scheduled"} />
                      <span><b>{slot.rank === 1 ? t.recommended : t.alternativeSlot} · {formatSlot(slot.startAt)}</b>
                        <small>{t.endsAbout} {new Date(slot.endAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} · {minutesToText(slot.durationMinutes)} · {fmtNum(slot.waterLitres, 0)} L</small>
                        <small><LocalizedText text={slot.reason} lang={lang} /></small>
                        <small><CloudRain size={13} /> <LocalizedText text={slot.weatherSummary} lang={lang} /></small>
                      </span>
                    </label>
                  ))}
                  {sc.farmerStatus !== "scheduled" && (
                    <div className="ag-custom-slot">
                      <label className="ag-slot-option">
                        <input type="radio" name={`slot-${sc.id}`} value="custom" checked={selectedStart === "custom"} onChange={() => setSelectedStart("custom")} />
                        <span><b>{t.chooseDateTime}</b><small>{t.chooseTimeHint}</small></span>
                      </label>
                      <div className="w12-actions">
  <button
    className="secondary-button"
    disabled={!chosenStartAt || !!busy || evaluatingTime}
    onClick={checkSelectedTime}
  >
    {evaluatingTime ? t.checkingTime : t.checkSelectedTime}
  </button>
</div>

{timeEvaluation && (
  <Notice type={timeEvaluation.suitable ? "info" : "warn"}>
    {timeEvaluation.message || timeEvaluation.reason}
    {timeEvaluation.weatherNote && ` ${timeEvaluation.weatherNote}`}
    {timeEvaluation.alternative?.startAt &&
      ` Suggested alternative: ${new Date(timeEvaluation.alternative.startAt).toLocaleString()}`}
  </Notice>
)}
{selectedStart === "custom" && <div className="ag-custom-fields">
                        <label>{t.dateLabel}<input type="date" min={localInputDate()} value={customDate} onChange={(e) => setCustomDate(e.target.value)} /></label>
                        <label>{t.startTimeLabel}<input type="time" value={customTime} onChange={(e) => setCustomTime(e.target.value)} /></label>
                      </div>}
                    </div>
                  )}
                  {sc.scheduleOptimization?.waterAvailability === "not_reported" && <p className="tiny-note">{t.waterAvailabilityWarning}</p>}
                </div>
              ) : (
  <>
    <Notice type="warn">{sc.scheduleOptimization?.message || "No suitable time slot is available. Check the pump configuration and existing plans."}</Notice>
    {sc.farmerStatus !== "scheduled" && (
      <div className="ag-custom-slot">
        <label className="ag-slot-option">
          <input
            type="radio"
            name={`slot-${sc.id}`}
            value="custom"
            checked={selectedStart === "custom"}
            onChange={() => setSelectedStart("custom")}
          />
          <span>
            <b>{t.chooseDateTime}</b>
            <small>{t.chooseTimeHint}</small>
          </span>
        </label>

        {selectedStart === "custom" && (
          <>
            <div className="ag-custom-fields">
              <label>
                Date
                <input type="date" min={localInputDate()} value={customDate} onChange={(e) => setCustomDate(e.target.value)} />
              </label>
              <label>
                Start time
                <input type="time" value={customTime} onChange={(e) => setCustomTime(e.target.value)} />
              </label>
            </div>

            <div className="w12-actions">
              <button
                className="secondary-button"
                disabled={!chosenStartAt || !!busy || evaluatingTime}
                onClick={checkSelectedTime}
              >
                {evaluatingTime ? t.checkingTime : t.checkSelectedTime}
              </button>
            </div>

            {timeEvaluation && (
              <Notice type={timeEvaluation.suitable ? "info" : "warn"}>
                {timeEvaluation.message || timeEvaluation.reason}
                {timeEvaluation.weatherNote && ` ${timeEvaluation.weatherNote}`}
                {timeEvaluation.alternative?.startAt &&
                  ` Suggested alternative: ${new Date(timeEvaluation.alternative.startAt).toLocaleString()}`}
              </Notice>
            )}
          </>
        )}
      </div>
    )}
  </>
)}
            </section>
          )}

          {(sc.reasons || []).slice(0, 2).map((reason) => <p className="muted" key={reason}><LocalizedText text={reason} lang={lang} /></p>)}
          {(sc.warnings || []).filter((warning) => /pump|fresh|rice|water storage|safety/i.test(warning)).map((warning) => <Notice key={warning} type="warn"><LocalizedText text={warning} lang={lang} /></Notice>)}
          {sc.riceWaterManagement && <Notice type="info">{t.riceWaterIncomplete} {sc.missing?.join(", ") || t.fieldInfoNeeded}</Notice>}
          {sc.status === "needs_info" && <Notice type="info">{t.fieldInfoNeeded} {sc.missing?.join(", ")}.</Notice>}
          {(sc.status === "stale_data" || sc.status === "invalid_data") && <div className="w12-actions"><button className="secondary-button" onClick={() => goto("sensorInput")}>{t.enterFreshReading}</button></div>}

          {sc.needsIrrigation && (
            <div className="ag-confirm" role="group" aria-label="Your irrigation plan">
              <div className="ag-row-between"><b><ShieldCheck size={15} /> {t.yourIrrigationPlan}</b><Pill tone={fs.tone}>{farmerStatusText}</Pill></div>
              {sc.farmerStatus === "farmer_confirmed_done" ? <p className="muted">{t.irrigationCompletedOn} {fmtDateTime(sc.confirmedAt)}.</p> : sc.farmerStatus === "scheduled" ? (
                <>
                  <p>{t.youChoseStart} <b>{formatSlot(sc.selectedStartAt || sc.startAt)}</b>.</p>
                  {sc.simulationStatus === "not_started" && (
      <>
        <Notice type="info">{t.simulationScheduled}</Notice>
        <div className="w12-actions">
          <button className="primary-button" disabled={!!busy} onClick={startPumpSimulationNow}>
            {busy === "start-pump" ? t.startingPump : t.startPumpNow}
          </button>
        </div>
      </>
    )}
                  {sc.simulationStatus === "running" && (
                    <>
                      <Notice type="info">{t.simulationRunning}</Notice>
                      <div className="w12-actions">
                        <button className="secondary-button" disabled={!!busy} onClick={stopPumpSimulation}>{t.stopPump}</button>
                      </div>
                    </>
                  )}
                  {sc.simulationStatus === "completed" && (
                    <>
                      <Notice type="info">{t.simulationComplete}</Notice>
                      <div className="w12-actions">
                        <button className="primary-button" disabled={!!busy} onClick={() => mark(sc.id, "farmer_confirmed_done")}><CheckCheck size={15} /> {t.confirmIrrigated}</button>
                      </div>
                    </>
                  )}
                  {sc.simulationStatus === "stopped_early" && (
                    <>
                      <Notice type="warn">{t.simulationStoppedEarly}</Notice>
                      <div className="w12-actions">
                        <button className="primary-button" disabled={!!busy} onClick={() => mark(sc.id, "farmer_confirmed_done")}><CheckCheck size={15} /> {t.confirmIrrigated}</button>
                      </div>
                    </>
                  )}
                  {sc.simulationStatus === "failed" && <Notice type="warn">{sc.simulationError || t.pumpSimulationFailed}</Notice>}
                  {["not_started", "failed"].includes(sc.simulationStatus || "not_started") && (
                    <div className="w12-actions">
                      <button className="secondary-button" disabled={!!busy} onClick={() => mark(sc.id, "skipped")}><SkipForward size={15} /> {t.cancelPlan}</button>
                    </div>
                  )}
                </>
              ) : (
                <>
                  {safetyReviewRequired ? <Notice type="warn">{sc.scheduleOptimization?.message || `Plan needs review. Verify the measured pump flow and field configuration. Maximum pump runtime is ${maxRuntimeHours} hours.`}</Notice> : (
                    <div className="w12-actions">
                      <button className="primary-button" disabled={!canSchedule || !!busy} onClick={() => mark(sc.id, "scheduled", chosenStartAt)}><CheckCircle2 size={15} /> {t.confirmIrrigationTime}</button>
                      <button className="secondary-button" disabled={!!busy} onClick={() => mark(sc.id, "skipped")}><SkipForward size={15} /> {t.skipForNow}</button>
                    </div>
                  )}
                </>
              )}
              {sc.farmerStatus !== "farmer_confirmed_done" && <p className="tiny-note">{t.simulationSafetyDisclaimer}</p>}
            </div>
          )}
        </>
      )}
      <details className="ag-details" onToggle={(e) => { if (e.target.open && hist === null) loadHist(); }}><summary><HistoryIcon size={14} /> {t.earlierAdvice}</summary>
        {hist === null ? <Skeleton h={60} /> : histError ? <ErrorBox message={histError} onRetry={loadHist} /> : hist.length === 0 ? <p className="muted">{t.noEarlierAdvice}</p> : (
          <div className="w12-overflow"><table className="w12-table ag-table-color"><thead><tr><th>{t.calculated}</th><th>{t.adviceLabel}</th><th>{t.waterLabel}</th><th>{t.pumpTimeLabel}</th><th>{t.farmerResponse}</th></tr></thead>
            <tbody>{hist.filter((h) => h.id !== sc?.id).map((h) => <tr key={h.id}><td>{fmtDateTime(h.createdAt)}</td><td><LocalizedText text={h.statusLabel || t.noReading} lang={lang} /></td><td>{h.needsIrrigation && h.volumeLitres != null ? `${fmtNum(h.volumeLitres, 0)} L` : t.noIrrigation}</td><td>{h.durationMinutes != null ? minutesToText(h.durationMinutes) : t.noIrrigation}</td><td>{t[STATUS_KEY[h.farmerStatus]] || t.noReading}</td></tr>)}</tbody></table>
            {hist.filter((h) => h.id !== sc?.id).length === 0 && <p className="muted">{t.noEarlierAdvice}</p>}
          </div>)}
      </details>
    </article>
  );
}

export function Schedule({ farms = [], field, setFieldId, lang = "en", goto, refreshKey, onChanged }) {
  const [tick, setTick] = useState(0);
  const t = translations[lang] || translations.en;
  const selectedField = farms.find((item) => item.fieldId === field?.fieldId) || farms[0] || null;
  return (
    <div className="ag-page ag-sched-bg">
      <div className="ag-sched-hero"><div><h1><CalendarDays size={22} /> {t.todaySchedule}</h1><p>{t.scheduleDescription} {t.noAutoPump}</p></div>
        <button className="ag-hero-btn" onClick={() => setTick((value) => value + 1)} disabled={!selectedField}><RefreshCw size={15} /> {t.updateAdvice}</button></div>
      {farms.length === 0 ? <Empty icon={Sprout} title={t.noFieldsYet} action={<button className="primary-button" onClick={() => goto("farmRegistration")}>{t.registerFieldAction}</button>}>{t.noFieldsForSchedule}</Empty> : (
        <>
          <div className="ag-sched-field-select"><span>{t.selectField}</span><FieldChips farms={farms} value={selectedField?.fieldId || ""} onChange={setFieldId} always label={t.selectField} /></div>
          {selectedField && <div className="ag-sched-list"><ScheduleCard key={selectedField.fieldId} field={selectedField} goto={goto} refreshKey={refreshKey} tick={tick} onChanged={onChanged} lang={lang} /></div>}
        </>)}
    </div>
  );
}






