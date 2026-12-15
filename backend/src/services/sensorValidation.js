/**
 * ONE validation + normalisation pipeline for manual entry AND REST ingestion.
 * Invalid values are REJECTED (never silently corrected); missing optional
 * values stay NULL (never invented).
 */
import { resolveSoil, resolveCrop } from "./agronomy.js";

export const LIMITS = {
  soilMoisture: [0, 100], soilTemperature: [-10, 60], airTemperature: [-20, 60],
  humidity: [0, 100], waterLevel: [0, 100], rainfallMm: [0, 500], batteryLevel: [0, 100], fieldWaterDepthCm: [0, 100]
};
const first = (...v) => v.find((x) => x !== undefined && x !== null && x !== "");

/** Accepts the several field-name spellings devices use. */
export function canonicalPayload(raw = {}) {
  return {
    fieldId: first(raw.fieldId, raw.field_id, raw.fieldID),
    sensorId: first(raw.sensorId, raw.sensor_id, raw.deviceId, raw.device_id),
    soilMoisture: first(raw.soilMoisture, raw.soil_moisture, raw.moisture),
    soilTemperature: first(raw.soilTemperature, raw.soil_temperature, raw.soilTemp, raw.soil_temp),
    airTemperature: first(raw.airTemperature, raw.air_temperature, raw.ambientTemperature, raw.temperature, raw.temp),
    humidity: first(raw.humidity, raw.relativeHumidity, raw.relative_humidity),
    waterLevel: first(raw.waterLevel, raw.water_level, raw.reservoirLevel),
    fieldWaterDepthCm: first(raw.fieldWaterDepthCm, raw.field_water_depth_cm, raw.waterTableDepthCm),
    rainfall: first(raw.rainfall, raw.rainfall_mm, raw.rain),
    batteryLevel: first(raw.batteryLevel, raw.battery_level, raw.battery),
    tempUnit: String(first(raw.tempUnit, raw.temperatureUnit, "C")).trim().toUpperCase(),
    rainUnit: String(first(raw.rainUnit, raw.rainfallUnit, "mm")).trim().toLowerCase(),
    timestamp: first(raw.timestamp, raw.recordedAt, raw.recorded_at),
    notes: typeof raw.notes === "string" ? raw.notes.trim().slice(0, 500) : ""
  };
}

const num = (v) => (typeof v === "boolean" ? NaN : Number(v));
const r1 = (n) => Number(n.toFixed(1));

/**
 * @returns {{ok:boolean, errors:string[], value?:object}}
 */
export function validateAndNormalize(raw, now = new Date()) {
  const p = canonicalPayload(raw);
  const errors = [];
  const out = {};

  const need = (key, label, [lo, hi], unit = "%") => {
    const v = num(p[key]);
    if (!Number.isFinite(v)) { errors.push(`${label} must be a number.`); return null; }
    if (v < lo || v > hi) { errors.push(`${label} must be between ${lo} and ${hi}${unit}.`); return null; }
    return r1(v);
  };
  const opt = (key, label, range, unit, conv = (x) => x) => {
    if (p[key] === undefined) return null;
    const v = num(p[key]);
    if (!Number.isFinite(v)) { errors.push(`${label} must be a number (or left empty).`); return null; }
    const c = conv(v);
    if (c < range[0] || c > range[1]) { errors.push(`${label} must be between ${range[0]} and ${range[1]}${unit}${conv !== undefined && c !== v ? " (after unit conversion)" : ""}.`); return null; }
    return r1(c);
  };

  if (p.soilMoisture === undefined) errors.push("Soil moisture is required.");
  else out.soilMoisture = need("soilMoisture", "Soil moisture", LIMITS.soilMoisture, "%");

  if (!["C", "F"].includes(p.tempUnit)) errors.push('Temperature unit must be "C" or "F".');
  if (!["mm", "in"].includes(p.rainUnit)) errors.push('Rainfall unit must be "mm" or "in".');
  const toC = (x) => (p.tempUnit === "F" ? ((x - 32) * 5) / 9 : x);
  const toMm = (x) => (p.rainUnit === "in" ? x * 25.4 : x);

  out.soilTemperature = opt("soilTemperature", "Soil temperature", LIMITS.soilTemperature, "°C", toC);
  out.airTemperature = opt("airTemperature", "Air temperature", LIMITS.airTemperature, "°C", toC);
  out.humidity = opt("humidity", "Humidity", LIMITS.humidity, "%");
  out.waterLevel = opt("waterLevel", "Water level", LIMITS.waterLevel, "%");
  out.fieldWaterDepthCm = opt("fieldWaterDepthCm", "Field water-table depth below soil surface", LIMITS.fieldWaterDepthCm, " cm");
  out.rainfall = opt("rainfall", "Rainfall", LIMITS.rainfallMm, " mm", toMm);
  out.batteryLevel = opt("batteryLevel", "Battery level", LIMITS.batteryLevel, "%");
  if (out.batteryLevel !== null) out.batteryLevel = Math.round(out.batteryLevel);

  // Timestamp: default to server time; reject future (>5 min) and very old (>1 year) values.
  let recordedAt = now;
  if (p.timestamp !== undefined) {
    const d = new Date(p.timestamp);
    if (Number.isNaN(d.getTime())) errors.push("Timestamp is not a valid date-time.");
    else if (d.getTime() > now.getTime() + 5 * 60000) errors.push("Timestamp is in the future.");
    else if (d.getTime() < now.getTime() - 365 * 86400000) errors.push("Timestamp is more than a year old.");
    else recordedAt = d;
  }
  out.recordedAt = recordedAt;
  out.notes = p.notes;

  return errors.length ? { ok: false, errors } : { ok: true, errors: [], value: out };
}

/** Status label relative to THIS field's soil and crop (no universal 20/35/70 thresholds). */
export function classifyMoisture(theta, soilType, crop) {
  const soil = resolveSoil(soilType), c = resolveCrop(crop);
  if (!soil || !c) return "UNCLASSIFIED";
  const trigger = soil.fc - c.mad * (soil.fc - soil.wp);
  if (theta <= soil.wp) return "CRITICAL_LOW";
  if (theta < trigger) return "LOW";
  if (theta > soil.fc + 3) return "WATERLOGGED";
  if (theta > soil.fc - 0.1 * (soil.fc - soil.wp)) return "HIGH";
  return "OPTIMAL";
}

