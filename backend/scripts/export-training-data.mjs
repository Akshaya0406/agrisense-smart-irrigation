/**
 * Exports REAL saved sensor readings (with the field's crop/soil/stage/method and the weather snapshots stored for it) to
 * ml/data/real_readings_export.csv so the ML pipeline can check/use real history.
 *   cd backend && npm run export:training
 * Read-only: nothing in the database is changed. No user names, e-mails or phone numbers are exported (fields are identified by an opaque id).
 */
import "../src/services/env.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pool from "../src/services/db.js";

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../ml/data/real_readings_export.csv");
const cols = ["field_id", "timestamp", "latitude", "crop", "soil_type", "growth_stage", "irrigation_method", "soil_moisture", "soil_temperature", "air_temperature", "humidity",
  "rainfall_24h", "forecast_rain_mm", "forecast_rain_prob", "tmax", "tmin"];
try {
  const r = await pool.query(`
    SELECT fld.id AS field_id, to_char(sr.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS timestamp, f.latitude, fld.crop, fld.soil_type, fld.growth_stage, fld.irrigation_method,
           sr.soil_moisture, sr.soil_temperature, sr.air_temperature, sr.humidity, sr.rainfall AS rainfall_24h,
           (SELECT (w.payload #>> '{forecast,0,rainAmount}')::float FROM weather_history w WHERE w.field_id = fld.id AND w.observed_at <= sr.recorded_at ORDER BY w.observed_at DESC LIMIT 1) AS forecast_rain_mm,
           (SELECT (w.payload #>> '{forecast,0,rainProbability}')::float FROM weather_history w WHERE w.field_id = fld.id AND w.observed_at <= sr.recorded_at ORDER BY w.observed_at DESC LIMIT 1) AS forecast_rain_prob,
           (SELECT (w.payload #>> '{forecast,0,tempMax}')::float FROM weather_history w WHERE w.field_id = fld.id AND w.observed_at <= sr.recorded_at ORDER BY w.observed_at DESC LIMIT 1) AS tmax,
           (SELECT (w.payload #>> '{forecast,0,tempMin}')::float FROM weather_history w WHERE w.field_id = fld.id AND w.observed_at <= sr.recorded_at ORDER BY w.observed_at DESC LIMIT 1) AS tmin
    FROM sensor_readings sr JOIN fields fld ON fld.id = sr.field_id JOIN farms f ON f.id = fld.farm_id
    WHERE sr.source <> 'simulated_test' AND f.latitude IS NOT NULL ORDER BY fld.id, sr.recorded_at`);
  const esc = (v) => (v === null || v === undefined ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, [cols.join(","), ...r.rows.map((x) => cols.map((c) => esc(x[c])).join(","))].join("\n") + "\n");
  console.log(`Exported ${r.rows.length} real readings (simulated test readings excluded) to ${out}`);
} catch (e) {
  console.error("Export failed:", e.message, "\nIf 'weather_history' does not exist yet, start the backend once so migrations run.");
  process.exitCode = 1;
} finally { await pool.end(); }
