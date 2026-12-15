import pool from "../services/db.js";
import { validateAndNormalize, classifyMoisture } from "../services/sensorValidation.js";
import { loadOwnedField } from "./weatherController.js";
import { generateSchedule, TIMEZONE } from "../services/recommendationService.js";
import { evaluateAndDispatchAlerts } from "./alertsController.js";

const UUID = /^[0-9a-f-]{36}$/i;
const NUM = (v) => (v === null || v === undefined ? null : Number(v));
const READING_COLS = `sr.id, sr.field_id AS "fieldId", fld.field_name AS "fieldName", fld.crop, sr.sensor_id AS "sensorId",
  sr.soil_moisture AS "soilMoisture", sr.soil_temperature AS "soilTemperature", sr.air_temperature AS "airTemperature",
  sr.humidity, sr.water_level AS "waterLevel", sr.field_water_depth_cm AS "fieldWaterDepthCm",
  sr.field_water_measurement_type AS "fieldWaterMeasurementType", sr.rainfall, sr.battery_level AS "batteryLevel",
  sr.normalized_status AS "normalizedStatus", sr.notes, sr.source, sr.recorded_at AS "recordedAt", sr.created_at AS "createdAt"`;
const num = (r) => ({ ...r, soilMoisture: NUM(r.soilMoisture), soilTemperature: NUM(r.soilTemperature), airTemperature: NUM(r.airTemperature),
  humidity: NUM(r.humidity), waterLevel: NUM(r.waterLevel), fieldWaterDepthCm: NUM(r.fieldWaterDepthCm), rainfall: NUM(r.rainfall), batteryLevel: NUM(r.batteryLevel), farmId: r.fieldId });

/** Shared by manual entry and REST ingestion: validate -> check field/sensor -> dedupe -> store -> new schedule. */
export async function storeReading({ userId, field, body, source }) {
  const { fieldId: _f, sensorId, ...rest } = body;
  if (sensorId && String(sensorId).trim().toUpperCase() !== String(field.sensorId).toUpperCase()) {
    return { status: 409, json: { error: `Sensor '${String(sensorId).trim().toUpperCase()}' is not the sensor registered to field '${field.fieldName}' (${field.sensorId}).` } };
  }
  if (field.sensorStatus !== "active") {
    return { status: 409, json: { error: `Sensor ${field.sensorId} is marked inactive. Activate it in Farm Registration before saving readings.` } };
  }
  const v = validateAndNormalize({ ...rest, sensorId });
  if (!v.ok) return { status: 422, json: { error: "These values are not valid, so nothing was saved.", details: v.errors } };
  const n = v.value;
  const status = classifyMoisture(n.soilMoisture, field.soilType, field.crop);
  const fieldWaterMeasurementType = n.fieldWaterDepthCm == null || field.crop !== "rice"
    ? null
    : field.riceManagementStrategy === "continuous_flooding" ? "standing_water_above_soil_surface"
      : field.riceManagementStrategy === "alternate_wetting_drying" ? "water_table_below_soil_surface" : null;

  try {
    const dup = await pool.query("SELECT 1 FROM sensor_readings WHERE field_id = $1 AND sensor_id = $2 AND recorded_at = $3 LIMIT 1", [field.fieldId, field.sensorId, n.recordedAt]);
    if (dup.rowCount) return { status: 409, json: { error: "A reading with this exact time already exists for this sensor, so it was not saved again." } };
    const ins = await pool.query(
      `INSERT INTO sensor_readings (field_id, sensor_id, soil_moisture, soil_temperature, air_temperature, humidity, water_level, rainfall,
                                    battery_level, field_water_depth_cm, field_water_measurement_type, normalized_status, notes, source, recorded_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING id`,
      [field.fieldId, field.sensorId, n.soilMoisture, n.soilTemperature, n.airTemperature, n.humidity, n.waterLevel, n.rainfall,
        n.batteryLevel, n.fieldWaterDepthCm, fieldWaterMeasurementType, status, n.notes, source, n.recordedAt]);
    const saved = (await pool.query(`SELECT ${READING_COLS} FROM sensor_readings sr JOIN fields fld ON fld.id = sr.field_id WHERE sr.id = $1 AND sr.recorded_at = $2`, [ins.rows[0].id, n.recordedAt])).rows[0];
    const reading = num(saved);

    // Phase 11: every saved reading produces a NEW schedule from that reading. A failure here never hides the saved reading.
    let schedule = null, scheduleError = null;
    try { schedule = await generateSchedule({ userId, field, reading: { ...reading, soilMoisture: reading.soilMoisture } }); }
    catch (e) { console.error("Schedule generation failed:", e.message); scheduleError = "The reading was saved, but a new irrigation schedule could not be generated."; }
        let alertDispatch = null;
    try {
      alertDispatch = await evaluateAndDispatchAlerts(userId);
    } catch (e) {
      console.error("Automatic alert evaluation failed:", e.message);
    }
    return { status: 201, json: { message: "Sensor reading saved.", reading, schedule, scheduleError,
      normalizationSummary: { units: { temperature: "°C", rainfall: "mm", moisture: "%" }, status } } };
  } catch (e) {
    if (e.code === "23505") return { status: 409, json: { error: "A reading with this exact time already exists for this sensor, so it was not saved again." } };
    console.error("Reading save failed:", e.message);
    return { status: 500, json: { error: "The reading could not be saved to the database." } };
  }
}

/** POST /api/readings (farmer JWT) */
export async function saveManualReading(req, res) {
  const fieldId = req.body?.fieldId ?? req.body?.field_id;
  const field = await loadOwnedField(req.user.id, fieldId);
  if (!field) return res.status(404).json({ error: "Select one of your registered fields." });
  const r = await storeReading({ userId: req.user.id, field, body: req.body || {}, source: "manual" });
  return res.status(r.status).json(r.json);
}

export async function listReadings(req, res) {
  try {
    const values = [req.user.id]; let where = "WHERE f.user_id = $1";
    if (req.query.fieldId) { if (!UUID.test(req.query.fieldId)) return res.json({ readings: [] }); values.push(req.query.fieldId); where += ` AND sr.field_id = $${values.length}`; }
    const r = await pool.query(`SELECT ${READING_COLS} FROM sensor_readings sr JOIN fields fld ON fld.id = sr.field_id JOIN farms f ON f.id = fld.farm_id ${where} ORDER BY sr.recorded_at DESC LIMIT 200`, values);
    res.json({ readings: r.rows.map(num) });
  } catch (e) { console.error("Reading listing failed:", e.message); res.status(500).json({ error: "Unable to retrieve sensor readings." }); }
}

// ---------- history ----------
const PERIODS = {
  "24h": { ms: 24 * 3600e3, unit: "hour" },
  "7d": { ms: 7 * 86400e3, unit: "day" },
  "30d": { ms: 30 * 86400e3, unit: "day" }
};
const safeTz = (tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return tz; } catch { return "UTC"; } };

async function historyFor(req, { forCsv = false } = {}) {
  const period = PERIODS[req.query.period] ? req.query.period : null;
  if (!period) return { status: 400, json: { error: 'period must be "24h", "7d" or "30d".' } };
  const field = await loadOwnedField(req.user.id, req.query.fieldId);
  if (!field) return { status: 404, json: { error: "Field not found." } };
  const tz = safeTz(TIMEZONE());
  const to = new Date(), from = new Date(to.getTime() - PERIODS[period].ms);
  const limit = forCsv ? 50000 : Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 500);
  const offset = forCsv ? 0 : Math.max(parseInt(req.query.offset, 10) || 0, 0);
  const rows = await pool.query(
    `SELECT ${READING_COLS} FROM sensor_readings sr JOIN fields fld ON fld.id = sr.field_id
     WHERE sr.field_id = $1 AND sr.recorded_at >= $2 AND sr.recorded_at <= $3
     ORDER BY sr.recorded_at DESC LIMIT $4 OFFSET $5`, [field.fieldId, from, to, limit, offset]);
  return { field, period, tz, from, to, rows: rows.rows.map(num) };
}

/** GET /api/readings/history?fieldId=&period=24h|7d|30d  -> hourly (24h) or daily (7d/30d) averages + raw rows + irrigation activity */
export async function getHistoricalReadings(req, res) {
  try {
    const h = await historyFor(req);
    if (h.status) return res.status(h.status).json(h.json);
    const { field, period, tz, from, to } = h;
    const unit = PERIODS[period].unit;
    const [agg, total, sched] = await Promise.all([
      pool.query(
        `SELECT (date_trunc($4, sr.recorded_at AT TIME ZONE $5) AT TIME ZONE $5) AS bucket,
                AVG(sr.soil_moisture) AS "soilMoisture", AVG(sr.soil_temperature) AS "soilTemperature",
                AVG(sr.air_temperature) AS "airTemperature", AVG(sr.humidity) AS humidity, AVG(sr.water_level) AS "waterLevel", AVG(sr.field_water_depth_cm) AS "fieldWaterDepthCm",
                SUM(sr.rainfall) AS rainfall, COUNT(*)::int AS readings
         FROM sensor_readings sr
         WHERE sr.field_id = $1 AND sr.recorded_at >= $2 AND sr.recorded_at <= $3
         GROUP BY 1 ORDER BY 1 ASC`, [field.fieldId, from, to, unit, tz]),
      pool.query(`SELECT COUNT(*)::int AS n, MIN(recorded_at) AS first, MAX(recorded_at) AS last FROM sensor_readings WHERE field_id = $1 AND recorded_at >= $2 AND recorded_at <= $3`, [field.fieldId, from, to]),
      pool.query(`SELECT id, created_at AS "createdAt", COALESCE(start_at, created_at) AS "plannedStartAt",
                         decision_status AS "decisionStatus", needs_irrigation AS "needsIrrigation",
                         volume_litres AS "volumeLitres", farmer_status AS "farmerStatus"
                  FROM irrigation_schedules
                  WHERE field_id = $1 AND user_id = $2 AND (created_at >= $3 OR start_at >= $3)
                  ORDER BY COALESCE(start_at, created_at) ASC LIMIT 500`, [field.fieldId, req.user.id, from])]);
    const round = (v) => (v === null || v === undefined ? null : Number(Number(v).toFixed(1)));
    const points = agg.rows.map((r) => ({ bucket: r.bucket, soilMoisture: round(r.soilMoisture), soilTemperature: round(r.soilTemperature), airTemperature: round(r.airTemperature),
      humidity: round(r.humidity), waterLevel: round(r.waterLevel), fieldWaterDepthCm: round(r.fieldWaterDepthCm), rainfall: r.rainfall === null ? null : round(r.rainfall), readings: r.readings }));
    const avg = (k) => { const x = points.map((p) => p[k]).filter((v) => v !== null); return x.length ? round(x.reduce((a, b) => a + b, 0) / x.length) : null; };
    const moist = h.rows.map((r) => r.soilMoisture);
    res.json({
      field: { fieldId: field.fieldId, fieldName: field.fieldName, sensorId: field.sensorId },
      period, bucket: unit === "hour" ? "hourly" : "daily", timezone: tz, from, to,
      points, history: h.rows, // history = newest first, limited/paged
      stats: { totalReadings: total.rows[0].n, firstReading: total.rows[0].first, lastReading: total.rows[0].last,
        avgMoisture: avg("soilMoisture"), minMoisture: moist.length ? Math.min(...moist) : null, maxMoisture: moist.length ? Math.max(...moist) : null,
        avgSoilTemp: avg("soilTemperature"), avgAirTemp: avg("airTemperature"), avgHumidity: avg("humidity"),
        totalRainfall: points.some((p) => p.rainfall !== null) ? round(points.reduce((s, p) => s + (p.rainfall || 0), 0)) : null },
      irrigationActivity: sched.rows,
      paging: { limit: h.rows.length, total: total.rows[0].n }
    });
  } catch (e) { console.error("History query failed:", e.message); res.status(500).json({ error: "Unable to retrieve sensor history." }); }
}

const csvCell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
export async function downloadHistoryCsv(req, res) {
  try {
    const h = await historyFor(req, { forCsv: true });
    if (h.status) return res.status(h.status).json(h.json);
    const src = (s) => (String(s).startsWith("manual") ? "Manual entry" : String(s).startsWith("simulated") ? "Simulated test" : "IoT sensor (REST)");
    const cols = [["Timestamp (ISO 8601 UTC)", (r) => new Date(r.recordedAt).toISOString()], ["Field", (r) => r.fieldName], ["Sensor ID", (r) => r.sensorId],
      ["Soil moisture (%)", (r) => r.soilMoisture], ["Soil temperature (°C)", (r) => r.soilTemperature], ["Air temperature (°C)", (r) => r.airTemperature],
      ["Humidity (%)", (r) => r.humidity], ["Water level (%)", (r) => r.waterLevel], ["Field water-table depth below soil surface (cm)", (r) => r.fieldWaterDepthCm], ["Rainfall (mm)", (r) => r.rainfall], ["Source", (r) => src(r.source)]];
    const csv = "\uFEFF" + [cols.map(([n]) => csvCell(n)).join(","), ...h.rows.map((r) => cols.map(([, g]) => csvCell(g(r))).join(","))].join("\r\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="agrisense-${h.field.fieldName.replace(/[^a-z0-9_-]/gi, "_")}-${h.period}.csv"`);
    res.send(csv);
  } catch (e) { console.error("CSV failed:", e.message); res.status(500).json({ error: "Unable to create the CSV." }); }
}

/** Lightweight PDF report; uses real saved readings and field details, with no chart or invented values. */
export async function downloadHistoryPdf(req, res) {
  try {
    const h = await historyFor(req, { forCsv: true });
    if (h.status) return res.status(h.status).json(h.json);
    const clean = (v) => String(v ?? "Unavailable").replace(/[^\x20-\x7E]/g, " ").replace(/([\\()])/g, "\\$1");
    const lines = [
      "AgriSense Field Report",
      `Field: ${h.field.fieldName}`,
      `Sensor: ${h.field.sensorId}`,
      `Period: ${h.period}`,
      `Report generated: ${new Date().toISOString()}`,
      "",
      `Saved readings in report: ${h.rows.length}`
    ];
    h.rows.slice(0, 40).forEach((r, i) => {
      lines.push(`${i + 1}. ${new Date(r.recordedAt).toISOString()} | Moisture ${r.soilMoisture ?? "Unavailable"}% | Soil ${r.soilTemperature ?? "Unavailable"} C | Rain ${r.rainfall ?? "Unavailable"} mm`);
    });
    if (h.rows.length > 40) lines.push(`Additional readings are available in the CSV download (${h.rows.length - 40} omitted here).`);

    const stream = [
      "BT",
      "/F1 11 Tf",
      "50 780 Td",
      "18 TL"
    ];
    lines.forEach((line, i) => stream.push(`${i === 0 ? "" : "0 -18 Td"}(${clean(line).slice(0, 150)}) Tj`));
    stream.push("ET");
    const content = Buffer.from(stream.join("\n"), "ascii");
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
      `<< /Length ${content.length} >>\nstream\n${content.toString("binary")}\nendstream`,
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
    ];
    let pdf = "%PDF-1.4\n";
    const offsets = [0];
    objects.forEach((obj, i) => {
      offsets.push(Buffer.byteLength(pdf, "ascii"));
      pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
    });
    const xref = Buffer.byteLength(pdf, "ascii");
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= objects.length; i++) pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="agrisense-${h.field.fieldName.replace(/[^a-z0-9_-]/gi, "_")}-${h.period}.pdf"`);
    res.send(Buffer.from(pdf, "binary"));
  } catch (e) { console.error("PDF failed:", e.message); res.status(500).json({ error: "Unable to create the PDF." }); }
}

