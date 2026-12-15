import pool from "../services/db.js";
import { SELECT_FIELDS, shape } from "./farmsController.js";
import { ALERT_SQL, buildAlerts } from "./alertsController.js";
import { classifyMoisture } from "../services/sensorValidation.js";
import { readingFreshness, computeRecommendation } from "../services/agronomy.js";
import { scheduleOut, SCHEDULE_SELECT } from "../services/recommendationService.js";
import { getWeather } from "../services/weatherService.js";
import { predictIrrigationTiming } from "../services/waterPrediction.js";

const num = (v) => (v === null || v === undefined ? null : Number(v));

/**
 * GET /api/dashboard -> EVERY registered field of the logged-in farmer, each with ONLY its own latest reading, own latest irrigation advice,
 * own alerts and a 24-hour moisture trend. Four set-based queries (no per-field N+1) and every row is keyed by field id, so data from one field can
 * never appear on another field's card.
 */
export async function getDashboard(req, res) {
  try {
    const f = await pool.query(`${SELECT_FIELDS} WHERE f.user_id = $1 ORDER BY fld.created_at ASC`, [req.user.id]);
    const fields = f.rows.map(shape);
    if (!fields.length) return res.json({ fields: [], summary: { fields: 0, needWater: 0, alerts: 0, readings: 0 }, generatedAt: new Date().toISOString() });
    const ids = fields.map((x) => x.fieldId);
    const now = new Date();
    const [latest, counts, sched, trend, alertRows, history, irrigationEvents, weatherByField] = await Promise.all([
      pool.query(`SELECT DISTINCT ON (field_id) field_id AS "fieldId", id, sensor_id AS "sensorId", soil_moisture AS "soilMoisture", soil_temperature AS "soilTemperature",
                    air_temperature AS "airTemperature", humidity, water_level AS "waterLevel", field_water_depth_cm AS "fieldWaterDepthCm",
                    field_water_measurement_type AS "fieldWaterMeasurementType", rainfall, battery_level AS "batteryLevel", source, recorded_at AS "recordedAt"
                  FROM sensor_readings WHERE field_id = ANY($1::uuid[]) ORDER BY field_id, recorded_at DESC`, [ids]),
      pool.query(`SELECT field_id AS "fieldId", COUNT(*)::int AS n FROM sensor_readings WHERE field_id = ANY($1::uuid[]) GROUP BY field_id`, [ids]),
      pool.query(`SELECT DISTINCT ON (field_id) id, field_id AS "fieldId", created_at AS "createdAt", reading_id AS "readingId", reading_recorded_at AS "readingRecordedAt",
                    farmer_status AS "farmerStatus", confirmed_at AS "confirmedAt", status_updated_at AS "statusUpdatedAt", revision, explanation, result
                  FROM irrigation_schedules WHERE field_id = ANY($1::uuid[]) AND user_id = $2 ORDER BY field_id, created_at DESC`, [ids, req.user.id]),
      pool.query(`SELECT field_id AS "fieldId", date_trunc('hour', recorded_at) AS h, AVG(soil_moisture) AS m, AVG(air_temperature) AS t
                  FROM sensor_readings WHERE field_id = ANY($1::uuid[]) AND recorded_at >= NOW() - INTERVAL '24 hours' GROUP BY 1, 2 ORDER BY 2 ASC`, [ids]),
      pool.query(ALERT_SQL, [req.user.id]),
      pool.query(`SELECT field_id AS "fieldId", soil_moisture AS "soilMoisture", field_water_depth_cm AS "fieldWaterDepthCm",
                         field_water_measurement_type AS "fieldWaterMeasurementType", rainfall, source, recorded_at AS "recordedAt"
                  FROM sensor_readings WHERE field_id = ANY($1::uuid[]) AND recorded_at >= $2 ORDER BY field_id, recorded_at ASC`,
        [ids, new Date(now.getTime() - 90 * 86400000)]),
      pool.query(`SELECT field_id AS "fieldId", COALESCE(status_updated_at, confirmed_at, start_at) AS "occurredAt"
                  FROM irrigation_schedules
                  WHERE field_id = ANY($1::uuid[]) AND farmer_status = 'farmer_confirmed_done'
                    AND COALESCE(status_updated_at, confirmed_at, start_at) >= $2`,
        [ids, new Date(now.getTime() - 90 * 86400000)]),
      Promise.all(fields.map((field) => getWeather(field.latitude, field.longitude)))]);
    const by = (rows) => new Map(rows.map((r) => [String(r.fieldId), r]));
    const L = by(latest.rows), C = by(counts.rows), S = by(sched.rows);
    const H = new Map(), E = new Map(), W = new Map(fields.map((field, index) => [String(field.fieldId), weatherByField[index]]));
    for (const row of history.rows) {
      const key = String(row.fieldId), values = H.get(key) || [];
      values.push({ ...row, soilMoisture: num(row.soilMoisture), fieldWaterDepthCm: num(row.fieldWaterDepthCm), rainfall: num(row.rainfall) });
      H.set(key, values);
    }
    for (const row of irrigationEvents.rows) {
      const key = String(row.fieldId), values = E.get(key) || [];
      values.push(row.occurredAt);
      E.set(key, values);
    }
    const T = new Map();
    for (const r of trend.rows) { const k = String(r.fieldId); (T.get(k) || T.set(k, []).get(k)).push({ t: r.h, moisture: num(r.m), airTemperature: num(r.t) }); }
    const alerts = buildAlerts(alertRows.rows);
    const out = fields.map((fl) => {
      const k = String(fl.fieldId), rd = L.get(k) || null;
      const reading = rd && { ...rd, soilMoisture: num(rd.soilMoisture), soilTemperature: num(rd.soilTemperature), airTemperature: num(rd.airTemperature),
        humidity: num(rd.humidity), waterLevel: num(rd.waterLevel), fieldWaterDepthCm: num(rd.fieldWaterDepthCm), rainfall: num(rd.rainfall), batteryLevel: num(rd.batteryLevel) };
      const sc = S.get(k) ? scheduleOut(S.get(k)) : null;
      const weather = W.get(k) || { available: false, reason: "No weather forecast is available." };
      const currentRecommendation = reading
        ? computeRecommendation({ field: fl, reading, weather, now, timezone: process.env.APP_TIMEZONE || "Asia/Kolkata" })
        : null;
      const waterPrediction = reading
        ? predictIrrigationTiming({
          field: fl, reading, readings: H.get(k) || [], irrigationEvents: E.get(k) || [], weather,
          recommendation: currentRecommendation, now, timezone: process.env.APP_TIMEZONE || "Asia/Kolkata"
        })
        : { status: "unavailable", reason: "Add a current sensor reading to estimate irrigation timing." };
      return {
        ...fl, readingCount: C.get(k)?.n ?? 0, latestReading: reading,
        freshness: reading ? readingFreshness(reading.recordedAt) : { state: "none" },
        moistureStatus: reading ? classifyMoisture(reading.soilMoisture, fl.soilType, fl.crop) : null,
        calculationStatus: currentRecommendation?.status || null,
        calculationMissing: currentRecommendation?.missing || [],
        waterPrediction,
        weather: {
          available: Boolean(weather.available), source: weather.source || "unavailable",
          place: weather.place || null, reason: weather.reason || null,
          current: weather.current ? {
            temperature: num(weather.current.temp), humidity: num(weather.current.humidity), windSpeed: num(weather.current.windSpeed),
            condition: weather.current.condition || null, rainProbabilityNext3h: num(weather.current.rainProbabilityNext3h)
          } : null,
          forecast: weather.available ? (weather.forecast || []) : []
        },
        schedule: sc && { id: sc.id, createdAt: sc.createdAt, readingId: sc.readingId, farmerStatus: sc.farmerStatus, confirmedAt: sc.confirmedAt, status: sc.status, statusLabel: sc.statusLabel,
          needsIrrigation: sc.needsIrrigation, volumeLitres: sc.volumeLitres, grossMm: sc.grossMm, durationMinutes: sc.durationMinutes, startAt: sc.startAt, action: sc.action,
          missing: sc.missing || [], reasons: sc.reasons || [],
          isCurrent: Boolean(reading && String(sc.readingId) === String(reading.id)) },
        alerts: alerts.filter((a) => String(a.fieldId) === k), trend: T.get(k) || []
      };
    });
    res.json({
      fields: out, generatedAt: new Date().toISOString(),
      summary: { fields: out.length, needWater: out.filter((x) => x.schedule?.needsIrrigation && x.schedule.farmerStatus !== "farmer_confirmed_done").length,
        alerts: alerts.filter((a) => a.type === "danger" || a.type === "warning").length, readings: out.reduce((a, x) => a + x.readingCount, 0) }
    });
  } catch (e) { console.error("Dashboard failed:", e.message); res.status(500).json({ error: "Could not load the dashboard." }); }
}
export { SCHEDULE_SELECT };
