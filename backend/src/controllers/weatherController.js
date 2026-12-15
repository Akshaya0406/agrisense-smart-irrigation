import pool from "../services/db.js";
import { getWeather, saveWeatherSnapshot } from "../services/weatherService.js";

export async function loadOwnedField(userId, fieldId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(fieldId || ""))) return null;
  const r = await pool.query(
    `SELECT fld.id AS "fieldId", fld.field_name AS "fieldName", fld.area, fld.area_unit AS "areaUnit", fld.crop,
            fld.soil_type AS "soilType", fld.growth_stage AS "growthStage", fld.irrigation_method AS "irrigationMethod",
            fld.rice_management_strategy AS "riceManagementStrategy", fld.rice_trigger_depth_cm AS "riceTriggerDepthCm",
            fld.rice_target_depth_cm AS "riceTargetDepthCm",
            fld.pump_flow_rate AS "pumpFlowRate", fld.pump_flow_unit AS "pumpFlowUnit", fld.sensor_id AS "sensorId",
            fld.sensor_status AS "sensorStatus", fld.planting_date AS "plantingDate", fld.field_code AS "fieldCode", fld.nickname,
            (fld.ingest_key_hash IS NOT NULL) AS "hasIngestKey",
            f.id AS "farmId", f.farm_name AS "farmName", f.location, f.latitude, f.longitude
     FROM fields fld JOIN farms f ON f.id = fld.farm_id
     WHERE fld.id = $1 AND f.user_id = $2`, [fieldId, userId]);
  return r.rows[0] || null;
}

/** GET /api/weather?fieldId=...  (coordinates always come from the farmer's saved field, never the query string) */
export async function getFieldWeather(req, res) {
  try {
    const field = await loadOwnedField(req.user.id, req.query.fieldId);
    if (!field) return res.status(404).json({ error: "Field not found." });
    const w = await getWeather(field.latitude, field.longitude);
    if (w.available) await saveWeatherSnapshot({ farmId: field.farmId, fieldId: field.fieldId }, w);
    return res.json({ field: { fieldId: field.fieldId, fieldName: field.fieldName, location: field.location, latitude: field.latitude, longitude: field.longitude }, weather: w });
  } catch (e) {
    console.error("Weather error:", e.message);
    return res.status(500).json({ error: "Could not load weather." });
  }
}

export async function getWeatherHistory(req, res) {
  try {
    const field = await loadOwnedField(req.user.id, req.query.fieldId);
    if (!field) return res.status(404).json({ error: "Field not found." });
    const r = await pool.query(
      `SELECT id, location, provider, temperature, humidity, rainfall_mm AS "rainfallMm", rain_probability AS "rainProbability",
              condition, observed_at AS "observedAt"
       FROM weather_history WHERE field_id = $1 ORDER BY observed_at DESC LIMIT 50`, [field.fieldId]);
    return res.json({ history: r.rows });
  } catch (e) {
    console.error("Weather history error:", e.message);
    return res.status(500).json({ error: "Could not load weather history." });
  }
}
