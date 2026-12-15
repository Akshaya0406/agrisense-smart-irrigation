import { optimizeIrrigationSlots } from "./scheduleOptimizer.js";
import pool from "./db.js";
import { computeRecommendation, readingFreshness, PARAMS } from "./agronomy.js";
import { getWeather, saveWeatherSnapshot } from "./weatherService.js";
import { predictAdvisory } from "./mlClient.js";
import { predictIrrigationTiming } from "./waterPrediction.js";

export const TIMEZONE = () => process.env.APP_TIMEZONE || "Asia/Kolkata";
export const REGENERATE_AFTER_MS = 3 * 3600 * 1000; // an advice older than this is recalculated when opened (weather/time context changes)

export const SCHEDULE_SELECT = `SELECT id, field_id AS "fieldId", created_at AS "createdAt", reading_id AS "readingId", reading_recorded_at AS "readingRecordedAt",
  farmer_status AS "farmerStatus", confirmed_at AS "confirmedAt", status_updated_at AS "statusUpdatedAt",
  simulation_requested_at AS "simulationRequestedAt", simulation_status AS "simulationStatus",
  simulation_started_at AS "simulationStartedAt",
  simulation_stopped_at AS "simulationStoppedAt",
  simulation_error AS "simulationError",
  revision, explanation, result FROM irrigation_schedules`;

/** One output shape for every schedule endpoint. */
export const scheduleOut = (r) => ({
  id: r.id, fieldId: r.fieldId, createdAt: r.createdAt, readingId: r.readingId, readingRecordedAt: r.readingRecordedAt, farmerStatus: r.farmerStatus,
  confirmedAt: r.confirmedAt ?? null, statusUpdatedAt: r.statusUpdatedAt ?? null, revision: r.revision ?? 1, explanation: r.explanation, ...r.result,
  simulationRequestedAt: r.simulationRequestedAt ?? null,
  simulationStatus: r.simulationStatus ?? "not_started",
  simulationStartedAt: r.simulationStartedAt ?? null,
  simulationStoppedAt: r.simulationStoppedAt ?? null,
  simulationError: r.simulationError ?? null
});

export async function latestReading(fieldId) {
  const r = await pool.query(
    `SELECT id, field_id AS "fieldId", sensor_id AS "sensorId", soil_moisture AS "soilMoisture", soil_temperature AS "soilTemperature",
            air_temperature AS "airTemperature", humidity, water_level AS "waterLevel", field_water_depth_cm AS "fieldWaterDepthCm",
            field_water_measurement_type AS "fieldWaterMeasurementType", rainfall, source, recorded_at AS "recordedAt"
     FROM sensor_readings WHERE field_id = $1 ORDER BY recorded_at DESC LIMIT 1`, [fieldId]);
  const x = r.rows[0];
  if (!x) return null;
  for (const k of ["soilMoisture", "soilTemperature", "airTemperature", "humidity", "waterLevel", "fieldWaterDepthCm", "rainfall"]) x[k] = x[k] === null || x[k] === undefined ? null : Number(x[k]);
  return x;
}

export async function waterHistory(fieldId, now = new Date()) {
  const since = new Date(now.getTime() - 90 * 86400000);
  const [readings, events] = await Promise.all([
    pool.query(
      `SELECT soil_moisture AS "soilMoisture", field_water_depth_cm AS "fieldWaterDepthCm",
              field_water_measurement_type AS "fieldWaterMeasurementType", rainfall, source, recorded_at AS "recordedAt"
       FROM sensor_readings WHERE field_id = $1 AND recorded_at >= $2 AND recorded_at <= $3
       ORDER BY recorded_at ASC`, [fieldId, since, now]),
    pool.query(
      `SELECT COALESCE(status_updated_at, confirmed_at, start_at) AS "occurredAt"
       FROM irrigation_schedules
       WHERE field_id = $1 AND farmer_status = 'farmer_confirmed_done'
         AND COALESCE(status_updated_at, confirmed_at, start_at) >= $2
         AND COALESCE(status_updated_at, confirmed_at, start_at) <= $3`, [fieldId, since, now])
  ]);
  return {
    readings: readings.rows.map((row) => ({
      ...row,
      soilMoisture: row.soilMoisture == null ? null : Number(row.soilMoisture),
      fieldWaterDepthCm: row.fieldWaterDepthCm == null ? null : Number(row.fieldWaterDepthCm),
      rainfall: row.rainfall == null ? null : Number(row.rainfall)
    })),
    irrigationEvents: events.rows.map((row) => row.occurredAt)
  };
}

export function explanationText(rec) {
  const parts = [rec.statusLabel + ".", ...rec.reasons];
  if (rec.needsIrrigation) parts.push(`Apply about ${rec.volumeLitres.toLocaleString("en-IN")} litres (${rec.grossMm} mm over ${rec.areaM2.toLocaleString("en-IN")} m²).`);
  return parts.join(" ");
}

const localDate = (d, tz) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/**
 * Daily summaries of this field's saved readings for the last `days` days BEFORE today (local date). Used as the LSTM's sequence input.
 * Tmax/Tmin are only reported when a day has enough readings to mean something (otherwise null -> the model imputes its training median).
 */
export async function dailyHistory(fieldId, { days = 14, now = new Date(), tz = TIMEZONE() } = {}) {
  try {
    const from = new Date(now.getTime() - (days + 2) * 86400000);
    const r = await pool.query(
      `SELECT to_char((sr.recorded_at AT TIME ZONE $2)::date, 'YYYY-MM-DD') AS date, AVG(sr.soil_moisture) AS "soilMoisture",
              AVG(sr.air_temperature) AS "airTemperature", AVG(sr.humidity) AS humidity, SUM(sr.rainfall) AS "rainfall24h",
              MAX(sr.air_temperature) AS tmax, MIN(sr.air_temperature) AS tmin, COUNT(*)::int AS n
       FROM sensor_readings sr WHERE sr.field_id = $1 AND sr.recorded_at >= $3 AND sr.recorded_at <= $4
       GROUP BY 1 ORDER BY 1 ASC`, [fieldId, tz, from, now]);
    const today = localDate(now, tz);
    const n = (v) => (v === null || v === undefined ? null : Number(v));
    return (r.rows || []).filter((x) => x.date < today).slice(-days).map((x) => {
      const range = n(x.tmax) !== null && n(x.tmin) !== null ? n(x.tmax) - n(x.tmin) : 0;
      const good = x.n >= 3 && range >= 2;
      return { date: x.date, soilMoisture: n(x.soilMoisture), airTemperature: n(x.airTemperature), humidity: n(x.humidity), rainfall24h: n(x.rainfall24h) ?? 0,
        forecastRainMm: null, tmax: good ? n(x.tmax) : null, tmin: good ? n(x.tmin) : null };
    });
  } catch (e) { console.error("History for model failed:", e.message); return []; }
}

const COLS = `decision_status, action, needs_irrigation, gross_mm, net_mm, volume_litres, duration_minutes, flow_lpm, start_at,
  weather_source, ml_status, ml_predicted_mm, explanation, result`;

/**
 * Computes a fresh recommendation from the LATEST saved reading and stores it. Never reuses an old computation.
 *  - One row per (field, reading): regenerating from the same reading UPDATES that row (no duplicate-key error, no duplicate rows).
 *  - If the farmer already reported the irrigation as done, that completed record is left untouched.
 *  - If regeneration changes the advice, an earlier "confirmed" status is reset to "recommended" (the farmer confirmed different advice).
 *  - With no reading, the single "no reading" placeholder row is updated in place.
 */
export async function generateSchedule({ userId, field, reading = null, now = new Date() }) {
  const rd = reading || (await latestReading(field.fieldId));
  const weather = await getWeather(field.latitude, field.longitude);
  if (weather.available) saveWeatherSnapshot({ farmId: field.farmId, fieldId: field.fieldId }, weather);
  let ml = { available: false, reason: "No sensor reading yet." };
  if (rd) {
    const history = await dailyHistory(field.fieldId, { now });
    ml = await predictAdvisory(field, rd, weather, now, history);
  }
  const rec = computeRecommendation({ field, reading: rd, weather, ml, now, timezone: TIMEZONE() });
  const historicalWaterData = await waterHistory(field.fieldId, now);
  rec.waterPrediction = predictIrrigationTiming({
    field, reading: rd, readings: historicalWaterData.readings, irrigationEvents: historicalWaterData.irrigationEvents,
    weather, recommendation: rec, now, timezone: TIMEZONE()
  });
  const existingScheduleRows = await pool.query(
    `SELECT result, start_at AS "startAt", duration_minutes AS "durationMinutes"
     FROM irrigation_schedules
     WHERE field_id = $1 AND farmer_status = 'scheduled'`,
    [field.fieldId]);
  const existingSessions = (existingScheduleRows.rows || [])
    .map((row) => {
      const startAt = row.startAt || row.result?.selectedStartAt || row.result?.startAt;
      return { startAt, durationMinutes: row.durationMinutes || row.result?.durationMinutes };
    })
    .filter((row) => row.startAt);

  // The optimizer validates the exact agronomy volume, measured flow, and chosen time.
  if (rec.needsIrrigation && rec.volumeLitres > 0) {
    const forecastData = weather.forecast || weather.dailyForecast || weather.daily || [];
    const forecastList = Array.isArray(forecastData) ? forecastData : [];
    rec.scheduleOptimization = optimizeIrrigationSlots({
      volumeLitres: rec.volumeLitres,
      flowLpm: rec.pump?.flowLpm,
      pumpStatus: rec.pump?.status,
      timezone: TIMEZONE(),
      now,
      crop: field.crop,
      growthStage: field.growthStage,
      irrigationMethod: field.irrigationMethod,
      fieldName: field.fieldName,
      waterAvailable: rd?.waterLevel == null || !Number.isFinite(Number(rd.waterLevel))
        ? null
        : Number(rd.waterLevel) > PARAMS.safety.emptyReservoirPct,
      soilMoisture: rd?.soilMoisture ?? rd?.moisture ?? rd?.moisturePct,
      triggerMoisture: rec.soil?.triggerPct,
      forecast: forecastList.map(f => ({
        date: f.date,
        rainProbability: f.probability ?? f.rainProbability ?? f.precipitationProbability ?? 0,
        expectedRainMm: f.expectedRainMm,
        rainAmount: f.rainAmount ?? f.rainMm ?? f.rainfall ?? f.precipitation ?? 0,
        tempMax: f.tempMax,
        windSpeed: f.windSpeed,
        humidity: f.humidity,
        temperature: f.temperature ?? f.temp ?? f.temperatureC ?? 25
      })),
      history: [],
      existingSessions,
      now
    });
    if (rec.scheduleOptimization.status !== "optimized") {
      const alreadyNeedsReview = rec.status === "review_required";
      rec.status = "review_required";
      rec.statusLabel = rec.scheduleOptimization.status === "no_suitable_slot" ? "No suitable time available" : "Pump validation requires review";
      rec.action = "blocked";
      rec.startAt = null;
      rec.startNote = null;
      if (!alreadyNeedsReview && !rec.reasons.includes(rec.scheduleOptimization.message)) rec.reasons.push(rec.scheduleOptimization.message);
    } else {
      rec.durationMinutes = rec.scheduleOptimization.durationMinutes;
      rec.startAt = rec.scheduleOptimization.recommendedSlot.startAt;
      rec.startNote = rec.scheduleOptimization.recommendedSlot.reason;
    }
  }
  rec.weather = weather.available ? { source: weather.source, provider: weather.provider, fetchedAt: weather.fetchedAt, place: weather.place } : { source: "unavailable", reason: weather.reason };
  const explanation = explanationText(rec);
  const vals = [rec.status, rec.action, rec.needsIrrigation, rec.grossMm, rec.netMm, rec.volumeLitres, rec.durationMinutes, rec.pump?.flowLpm ?? null, rec.startAt,
    rec.weatherSource, rec.mlCrossCheck.status, rec.mlCrossCheck.predictedGrossMm ?? null, explanation, JSON.stringify(rec)];

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [String(field.fieldId)]); // serialises concurrent clicks / readings for one field
    let row = null;
    if (rd?.id) {
      const ins = await client.query(
        `INSERT INTO irrigation_schedules (user_id, farm_id, field_id, reading_id, reading_recorded_at, ${COLS})
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb)
         ON CONFLICT (field_id, reading_id) WHERE reading_id IS NOT NULL
         DO UPDATE SET decision_status = EXCLUDED.decision_status, action = EXCLUDED.action, needs_irrigation = EXCLUDED.needs_irrigation,
           gross_mm = EXCLUDED.gross_mm, net_mm = EXCLUDED.net_mm, volume_litres = EXCLUDED.volume_litres, duration_minutes = EXCLUDED.duration_minutes,
           flow_lpm = EXCLUDED.flow_lpm, start_at = EXCLUDED.start_at, weather_source = EXCLUDED.weather_source, ml_status = EXCLUDED.ml_status,
           ml_predicted_mm = EXCLUDED.ml_predicted_mm, explanation = EXCLUDED.explanation, result = EXCLUDED.result,
           farmer_status = CASE WHEN irrigation_schedules.decision_status IS DISTINCT FROM EXCLUDED.decision_status
                                  OR irrigation_schedules.volume_litres IS DISTINCT FROM EXCLUDED.volume_litres THEN 'recommended' ELSE irrigation_schedules.farmer_status END,
           confirmed_at = CASE WHEN irrigation_schedules.decision_status IS DISTINCT FROM EXCLUDED.decision_status
                                  OR irrigation_schedules.volume_litres IS DISTINCT FROM EXCLUDED.volume_litres THEN NULL ELSE irrigation_schedules.confirmed_at END,
           revision = irrigation_schedules.revision + 1, created_at = NOW()
         WHERE irrigation_schedules.farmer_status <> 'farmer_confirmed_done'
         RETURNING id, created_at AS "createdAt", farmer_status AS "farmerStatus", confirmed_at AS "confirmedAt", revision`,
        [userId, field.farmId, field.fieldId, rd.id, rd.recordedAt ?? null, ...vals]);
      row = ins.rows[0] || null;
      if (!row) { // a completed record exists for this reading: keep it exactly as the farmer left it
        const keep = await client.query(`${SCHEDULE_SELECT} WHERE field_id = $1 AND reading_id = $2 LIMIT 1`, [field.fieldId, rd.id]);
        await client.query("COMMIT");
        if (keep.rows[0]) return { ...scheduleOut(keep.rows[0]), preserved: true };
        throw new Error("Schedule row could not be saved.");
      }
    } else {
      const old = await client.query(`SELECT id FROM irrigation_schedules WHERE field_id = $1 AND reading_id IS NULL ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [field.fieldId]);
      if (old.rows[0]) {
        const up = await client.query(
          `UPDATE irrigation_schedules SET decision_status=$2, action=$3, needs_irrigation=$4, gross_mm=$5, net_mm=$6, volume_litres=$7, duration_minutes=$8, flow_lpm=$9,
             start_at=$10, weather_source=$11, ml_status=$12, ml_predicted_mm=$13, explanation=$14, result=$15::jsonb, revision = revision + 1, created_at = NOW()
           WHERE id = $1 RETURNING id, created_at AS "createdAt", farmer_status AS "farmerStatus", confirmed_at AS "confirmedAt", revision`, [old.rows[0].id, ...vals]);
        row = up.rows[0];
      } else {
        const ins = await client.query(
          `INSERT INTO irrigation_schedules (user_id, farm_id, field_id, reading_id, reading_recorded_at, ${COLS})
           VALUES ($1,$2,$3,NULL,NULL,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb)
           RETURNING id, created_at AS "createdAt", farmer_status AS "farmerStatus", confirmed_at AS "confirmedAt", revision`, [userId, field.farmId, field.fieldId, ...vals]);
        row = ins.rows[0];
      }
    }
    await client.query("COMMIT");
    return { id: row.id, fieldId: field.fieldId, createdAt: row.createdAt, farmerStatus: row.farmerStatus, confirmedAt: row.confirmedAt ?? null, revision: row.revision ?? 1,
      readingId: rd?.id ?? null, readingRecordedAt: rd?.recordedAt ?? null, explanation, ...rec };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally { client.release(); }
}

export { readingFreshness };


