import { randomBytes } from "node:crypto";
import pool from "../services/db.js";
import { PARAMS, resolveCrop, resolveSoil, resolveStage, resolveMethod, flowToLpm } from "../services/agronomy.js";
import { geocode, searchPlaces, reversePlace } from "../services/weatherService.js";
import { hashKey } from "../middleware/auth.js";

const SENSOR_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;
const UUID = /^[0-9a-f-]{36}$/i;
const FLOW_UNITS = ["L/min", "L/h", "m3/h"];

export const SELECT_FIELDS = `
  SELECT f.id AS "farmId", fld.id AS id, fld.id AS "fieldId",
    f.farmer_name AS "farmerName", f.farmer_email AS "farmerEmail", f.phone,
    f.farm_name AS "farmName", f.location, f.latitude, f.longitude,
    fld.field_code AS "fieldCode", fld.nickname, fld.field_name AS "fieldName", fld.area, fld.area_unit AS "areaUnit", fld.crop,
    fld.soil_type AS "soilType", fld.growth_stage AS "growthStage", fld.irrigation_method AS "irrigationMethod",
    fld.rice_management_strategy AS "riceManagementStrategy", fld.rice_trigger_depth_cm AS "riceTriggerDepthCm",
    fld.rice_target_depth_cm AS "riceTargetDepthCm",
    fld.moisture_alert_low AS "soilMoistureAlertLow", fld.moisture_alert_high AS "soilMoistureAlertHigh",
    fld.pump_flow_rate AS "pumpFlowRate", fld.pump_flow_unit AS "pumpFlowUnit",
    fld.planting_date AS "plantingDate", fld.sensor_id AS "sensorId", fld.sensor_status AS "sensorStatus",
    (fld.ingest_key_hash IS NOT NULL) AS "hasIngestKey",
    f.created_at AS "createdAt", fld.created_at AS "fieldCreatedAt"
  FROM farms f JOIN fields fld ON fld.farm_id = f.id`;

export const shape = (row) => {
  const missing = [];
  if (!resolveSoil(row.soilType)) missing.push("soil type");
  if (!resolveStage(row.growthStage)) missing.push("growth stage");
  if (!resolveMethod(row.irrigationMethod)) missing.push("irrigation method");
  if (!resolveCrop(row.crop)) missing.push("supported crop");
  if (row.latitude == null || row.longitude == null) missing.push("GPS location");
  if (flowToLpm(row.pumpFlowRate, row.pumpFlowUnit) === null) missing.push("pump flow rate");
  if (resolveCrop(row.crop)?.key === "rice" &&
      (!["continuous_flooding", "alternate_wetting_drying"].includes(row.riceManagementStrategy) ||
       row.riceTriggerDepthCm == null || row.riceTargetDepthCm == null)) {
    missing.push("locally selected rice-water strategy and trigger/target depths");
  }
  return {
    ...row, area: Number(row.area),
    pumpFlowRate: row.pumpFlowRate == null ? null : Number(row.pumpFlowRate),
    riceTriggerDepthCm: row.riceTriggerDepthCm == null ? null : Number(row.riceTriggerDepthCm),
    riceTargetDepthCm: row.riceTargetDepthCm == null ? null : Number(row.riceTargetDepthCm),
    soilMoistureAlertLow: row.soilMoistureAlertLow == null ? null : Number(row.soilMoistureAlertLow),
    soilMoistureAlertHigh: row.soilMoistureAlertHigh == null ? null : Number(row.soilMoistureAlertHigh),
    profileMissing: missing
  };
};

/** Reference lists so the UI never hard-codes agronomy options. */
export function getOptions(_req, res) {
  res.json({
    crops: Object.keys(PARAMS.crops), soils: Object.entries(PARAMS.soils).map(([k, v]) => ({ value: k, label: v.label })),
    stages: Object.entries(PARAMS.stages).map(([k, v]) => ({ value: k, label: v.label })),
    methods: Object.entries(PARAMS.irrigationMethods).map(([k, v]) => ({ value: k, label: v.label })),
    riceStrategies: [
      { value: "continuous_flooding", label: "Continuous flooding" },
      { value: "alternate_wetting_drying", label: "Alternate wetting and drying (AWD)" }
    ],
    flowUnits: FLOW_UNITS, areaUnits: ["acre", "gunta", "hectare"]
  });
}

export async function listFarms(req, res) {
  try {
    const r = await pool.query(`${SELECT_FIELDS} WHERE f.user_id = $1 ORDER BY fld.created_at DESC`, [req.user.id]);
    res.json({ farms: r.rows.map(shape) });
  } catch (error) {
    console.error("Farm listing failed:", error.message);
    res.status(500).json({ error: "Unable to retrieve your farms." });
  }
}

/** Validates a field payload. `partial` = update (only supplied keys are checked). */
export function validateField(body, { partial = false } = {}) {
  const errors = [], v = {};
  const has = (k) => body[k] !== undefined;
  const text = (k, label, max = 120, required = true) => {
    if (!has(k)) { if (required && !partial) errors.push(`${label} is required.`); return; }
    const s = String(body[k] ?? "").trim();
    if (!s && required) errors.push(`${label} is required.`);
    else if (s.length > max) errors.push(`${label} is too long.`);
    else v[k] = s;
  };
  text("farmName", "Farm name"); text("location", "Location", 200); text("fieldName", "Field name"); text("nickname", "Nickname", 120, false);
  if (v.nickname === "") v.nickname = null;
  if (has("area") || !partial) {
    const a = Number(body.area);
    if (!Number.isFinite(a) || a <= 0) errors.push("Field area must be a positive number.");
    else if (a > 100000) errors.push("Field area looks too large. Check the number and unit.");
    else v.area = a;
  }
  if (has("areaUnit") || !partial) {
    if (!["acre", "gunta", "hectare"].includes(body.areaUnit)) errors.push('Area unit must be "acre", "gunta" or "hectare".'); else v.areaUnit = body.areaUnit;
  }
  if (has("crop") || !partial) {
    const c = resolveCrop(body.crop);
    if (!c) errors.push(`Choose a supported crop (${Object.keys(PARAMS.crops).join(", ")}).`); else v.crop = c.key;
  }
  if (has("soilType") || !partial) { const s = resolveSoil(body.soilType); if (!s) errors.push("Choose a soil type."); else v.soilType = s.key; }
  if (has("growthStage") || !partial) { const s = resolveStage(body.growthStage); if (!s) errors.push("Choose the crop growth stage."); else v.growthStage = s.key; }
  if (has("irrigationMethod") || !partial) { const m = resolveMethod(body.irrigationMethod); if (!m) errors.push("Choose an irrigation method."); else v.irrigationMethod = m.key; }
  if (has("plantingDate") && body.plantingDate) {
    const d = new Date(body.plantingDate);
    if (Number.isNaN(d.getTime()) || d > new Date()) errors.push("Planting date must be a valid date that is not in the future."); else v.plantingDate = String(body.plantingDate).slice(0, 10);
  } else if (has("plantingDate")) v.plantingDate = null;

  if (has("riceManagementStrategy")) {
    const strategy = String(body.riceManagementStrategy || "").trim();
    if (strategy && !["continuous_flooding", "alternate_wetting_drying"].includes(strategy)) errors.push("Choose continuous flooding or alternate wetting and drying for rice.");
    else v.riceManagementStrategy = strategy || null;
  }
  for (const [key, label] of [["riceTriggerDepthCm", "Rice irrigation trigger depth"], ["riceTargetDepthCm", "Rice target water depth"]]) {
    if (!has(key)) continue;
    if (String(body[key] ?? "").trim() === "") { v[key] = null; continue; }
    const depth = Number(body[key]);
    if (!Number.isFinite(depth) || depth < 0 || depth > 100) errors.push(`${label} must be between 0 and 100 cm.`);
    else v[key] = depth;
  }
  for (const [key, label] of [["soilMoistureAlertLow", "Low soil-moisture alert threshold"], ["soilMoistureAlertHigh", "High soil-moisture alert threshold"]]) {
    if (!has(key) && partial) continue;
    const raw = String(body[key] ?? "").trim();
    if (!raw) { v[key] = null; continue; }
    const threshold = Number(raw);
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) errors.push(`${label} must be between 0 and 100%.`);
    else v[key] = threshold;
  }
  if (!partial || (has("soilMoistureAlertLow") && has("soilMoistureAlertHigh"))) {
    const low = v.soilMoistureAlertLow, high = v.soilMoistureAlertHigh;
    if ((low == null) !== (high == null)) errors.push("Set both soil-moisture alert thresholds, or leave both blank.");
    else if (low != null && low >= high) errors.push("The low soil-moisture alert threshold must be less than the high threshold.");
  }
  const strategy = has("riceManagementStrategy") ? v.riceManagementStrategy : undefined;
  const triggerDepth = has("riceTriggerDepthCm") ? v.riceTriggerDepthCm : undefined;
  const targetDepth = has("riceTargetDepthCm") ? v.riceTargetDepthCm : undefined;
  if (strategy && triggerDepth != null && targetDepth != null) {
    if (triggerDepth <= 0 || targetDepth <= 0) errors.push("Rice trigger and target depths must be greater than 0 cm.");
    else if (strategy === "continuous_flooding" && targetDepth <= triggerDepth) errors.push("For continuous flooding, the target standing-water depth must be greater than its trigger depth.");
  }
  if (v.crop && v.crop !== "rice") {
    v.riceManagementStrategy = null;
    v.riceTriggerDepthCm = null;
    v.riceTargetDepthCm = null;
  }

  // Pump (optional, but if given it must be valid).
  const flowGiven = has("pumpFlowRate") && String(body.pumpFlowRate).trim() !== "";
  if (flowGiven) {
    if (flowToLpm(body.pumpFlowRate, body.pumpFlowUnit) === null) errors.push("Pump flow rate must be a positive number with a unit (L/min, L/h or m3/h).");
    else if (flowToLpm(body.pumpFlowRate, body.pumpFlowUnit) > 100000) errors.push("Pump flow rate looks unrealistic.");
    else { v.pumpFlowRate = Number(body.pumpFlowRate); v.pumpFlowUnit = body.pumpFlowUnit; }
  } else if (has("pumpFlowRate")) { v.pumpFlowRate = null; v.pumpFlowUnit = null; }

  // Coordinates (optional here; geocoded on registration when absent).
  const latGiven = has("latitude") && String(body.latitude).trim() !== "", lonGiven = has("longitude") && String(body.longitude).trim() !== "";
  if (latGiven || lonGiven) {
    const la = Number(body.latitude), lo = Number(body.longitude);
    if (!latGiven || !lonGiven || !Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) errors.push("Latitude (-90 to 90) and longitude (-180 to 180) must both be valid numbers.");
    else { v.latitude = la; v.longitude = lo; }
  }
  if (has("sensorId") || !partial) {
    const sid = String(body.sensorId ?? "").trim();
    if (!SENSOR_ID.test(sid)) errors.push("Sensor ID must be 3-64 characters: letters, numbers, dash or underscore.");
    else v.sensorId = sid.toUpperCase();
  }
  if (has("sensorStatus")) { if (!["active", "inactive"].includes(body.sensorStatus)) errors.push('Sensor status must be "active" or "inactive".'); else v.sensorStatus = body.sensorStatus; }
  return { errors, v };
}

const newIngestKey = () => `ags_${randomBytes(24).toString("hex")}`;

export async function registerFarm(req, res) {
  const { errors, v } = validateField(req.body || {});
  if (errors.length) return res.status(400).json({ error: errors[0], details: errors });

  let coords = v.latitude != null ? { latitude: v.latitude, longitude: v.longitude } : null;
  let geocodeNote = null;
  if (!coords) {
    const g = await geocode(v.location);
    if (g) { coords = g; geocodeNote = `Location matched to ${g.matched}.`; }
    else geocodeNote = "Could not find GPS coordinates for this location. Weather needs them: edit the farm and enter latitude and longitude.";
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query("SELECT id FROM farms WHERE user_id = $1 AND LOWER(farm_name) = LOWER($2) LIMIT 1", [req.user.id, v.farmName]);
    let farmId;
    if (existing.rowCount) {
      farmId = existing.rows[0].id;
      if (coords) await client.query("UPDATE farms SET latitude = COALESCE(latitude,$2), longitude = COALESCE(longitude,$3) WHERE id = $1", [farmId, coords.latitude, coords.longitude]);
    } else {
      const f = await client.query(
        `INSERT INTO farms (user_id, farmer_name, farmer_email, phone, farm_name, location, latitude, longitude)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [req.user.id, req.user.name, req.user.email, req.user.mobile || null, v.farmName, v.location, coords?.latitude ?? null, coords?.longitude ?? null]);
      farmId = f.rows[0].id;
    }
    const dup = await client.query("SELECT 1 FROM fields WHERE farm_id = $1 AND LOWER(field_name) = LOWER($2)", [farmId, v.fieldName]);
    if (dup.rowCount) { await client.query("ROLLBACK"); return res.status(409).json({ error: `A field named '${v.fieldName}' already exists in this farm.` }); }

    const ingestKey = newIngestKey();
    const fld = await client.query(
      `INSERT INTO fields (farm_id, field_name, nickname, area, area_unit, crop, soil_type, growth_stage, irrigation_method,
                           pump_flow_rate, pump_flow_unit, planting_date, sensor_id, sensor_status, ingest_key_hash,
                           rice_management_strategy, rice_trigger_depth_cm, rice_target_depth_cm, moisture_alert_low, moisture_alert_high)
       VALUES ($1,$2,$14,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'active',$13,$15,$16,$17,$18,$19) RETURNING id`,
      [farmId, v.fieldName, v.area, v.areaUnit, v.crop, v.soilType, v.growthStage, v.irrigationMethod,
        v.pumpFlowRate ?? null, v.pumpFlowUnit ?? null, v.plantingDate ?? null, v.sensorId, hashKey(ingestKey), v.nickname ?? null,
        v.riceManagementStrategy ?? null, v.riceTriggerDepthCm ?? null, v.riceTargetDepthCm ?? null,
        v.soilMoistureAlertLow ?? null, v.soilMoistureAlertHigh ?? null]);
    await client.query("COMMIT");
    const row = (await pool.query(`${SELECT_FIELDS} WHERE fld.id = $1 AND f.user_id = $2`, [fld.rows[0].id, req.user.id])).rows[0];
    return res.status(201).json({
      message: "Farm and field registered.", farm: shape(row), geocodeNote,
      sensorIngestKey: ingestKey,
      sensorIngestKeyNote: "Copy this key now. It is shown only once and is needed by the physical sensor/gateway (header X-Sensor-Key)."
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Farm registration failed:", error.message);
    if (error.code === "23505") return res.status(409).json({ error: `Sensor ID '${v.sensorId}' is already registered to a field. Use a unique sensor ID.` });
    return res.status(500).json({ error: "Unable to save the registration." });
  } finally { client.release(); }
}

export async function updateField(req, res) {
  const { id } = req.params;
  if (!UUID.test(id)) return res.status(404).json({ error: "Field not found." });
  const { errors, v } = validateField(req.body || {}, { partial: true });
  if (errors.length) return res.status(400).json({ error: errors[0], details: errors });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const own = await client.query(
      `SELECT fld.id, fld.farm_id, fld.moisture_alert_low AS "soilMoistureAlertLow", fld.moisture_alert_high AS "soilMoistureAlertHigh"
       FROM fields fld JOIN farms f ON f.id = fld.farm_id WHERE fld.id = $1 AND f.user_id = $2 FOR UPDATE OF fld`, [id, req.user.id]);
    if (!own.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Field not found." }); }
    const low = v.soilMoistureAlertLow === undefined ? own.rows[0].soilMoistureAlertLow : v.soilMoistureAlertLow;
    const high = v.soilMoistureAlertHigh === undefined ? own.rows[0].soilMoistureAlertHigh : v.soilMoistureAlertHigh;
    if ((low == null) !== (high == null) || (low != null && Number(low) >= Number(high))) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Set both soil-moisture alert thresholds with the low threshold less than the high threshold, or leave both blank." });
    }
    const map = { fieldName: "field_name", nickname: "nickname", area: "area", areaUnit: "area_unit", crop: "crop", soilType: "soil_type", growthStage: "growth_stage",
      irrigationMethod: "irrigation_method", pumpFlowRate: "pump_flow_rate", pumpFlowUnit: "pump_flow_unit", plantingDate: "planting_date",
      sensorId: "sensor_id", sensorStatus: "sensor_status", riceManagementStrategy: "rice_management_strategy",
      riceTriggerDepthCm: "rice_trigger_depth_cm", riceTargetDepthCm: "rice_target_depth_cm",
      soilMoistureAlertLow: "moisture_alert_low", soilMoistureAlertHigh: "moisture_alert_high" };
    const sets = [], vals = [];
    for (const [k, col] of Object.entries(map)) if (v[k] !== undefined) { vals.push(v[k]); sets.push(`${col} = $${vals.length}`); }
    if (sets.length) { vals.push(id); await client.query(`UPDATE fields SET ${sets.join(", ")} WHERE id = $${vals.length}`, vals); }
    const farmMap = { farmName: "farm_name", location: "location", latitude: "latitude", longitude: "longitude" };
    const fs = [], fv = [];
    for (const [k, col] of Object.entries(farmMap)) if (v[k] !== undefined) { fv.push(v[k]); fs.push(`${col} = $${fv.length}`); }
    if (fs.length) { fv.push(own.rows[0].farm_id); await client.query(`UPDATE farms SET ${fs.join(", ")} WHERE id = $${fv.length}`, fv); }
    await client.query("COMMIT");
    const row = (await pool.query(`${SELECT_FIELDS} WHERE fld.id = $1 AND f.user_id = $2`, [id, req.user.id])).rows[0];
    return res.json({ message: "Field updated.", farm: shape(row) });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") return res.status(409).json({ error: "That sensor ID is already used by another field." });
    console.error("Field update failed:", error.message);
    return res.status(500).json({ error: "Unable to update the field." });
  } finally { client.release(); }
}

/** Issues a fresh device key (the old one stops working). Shown once. */
export async function rotateSensorKey(req, res) {
  try {
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: "Field not found." });
    const key = newIngestKey();
    const r = await pool.query(
      `UPDATE fields SET ingest_key_hash = $1 WHERE id = $2 AND farm_id IN (SELECT id FROM farms WHERE user_id = $3) RETURNING sensor_id`,
      [hashKey(key), req.params.id, req.user.id]);
    if (!r.rowCount) return res.status(404).json({ error: "Field not found." });
    res.json({ sensorId: r.rows[0].sensor_id, sensorIngestKey: key, note: "Copy this key now. It is shown only once." });
  } catch (e) { console.error("Key rotation failed:", e.message); res.status(500).json({ error: "Could not create a sensor key." }); }
}

/** NOTE: deleting a field also deletes its sensor readings and schedules (ON DELETE CASCADE). The UI asks for confirmation. */
export async function deleteField(req, res) {
  try {
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: "Field not found." });
    const r = await pool.query(
      "DELETE FROM fields WHERE id = $1 AND farm_id IN (SELECT id FROM farms WHERE user_id = $2)", [req.params.id, req.user.id]);
    if (!r.rowCount) return res.status(404).json({ error: "Field not found." });
    res.json({ success: true, message: "Field removed." });
  } catch (error) {
    console.error("Delete field error:", error.message);
    res.status(500).json({ error: "Failed to delete the field." });
  }
}

/** Profile of the AUTHENTICATED farmer only (the old version trusted an email sent in the request body). */
export async function updateProfile(req, res) {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : null;
    const phone = typeof req.body?.phone === "string" ? req.body.phone.trim() : null;
    if (name !== null && (!name || name.length > 120)) return res.status(400).json({ error: "Enter a valid name." });
    if (phone && !/^\+?[0-9][0-9\s-]{7,14}$/.test(phone)) return res.status(400).json({ error: "Enter a valid mobile number." });
    const u = await pool.query(
      `UPDATE users SET name = COALESCE($2, name), mobile = COALESCE($3, mobile), updated_at = NOW() WHERE id = $1
       RETURNING id, name, email, mobile, preferred_language`, [req.user.id, name, phone || null]);
    await pool.query("UPDATE farms SET farmer_name = $2, phone = COALESCE($3, phone) WHERE user_id = $1", [req.user.id, u.rows[0].name, phone || null]);
    res.json({ success: true, message: "Profile updated.", user: { ...u.rows[0], preferredLanguage: u.rows[0].preferred_language } });
  } catch (error) {
    console.error("Profile update error:", error.message);
    res.status(500).json({ error: "Failed to update profile." });
  }
}

/** GET /api/farms/geocode?q=village  -> up to 5 matching places (manual location search). Never invents a place. */
export async function geocodeSearch(req, res) {
  const q = String(req.query.q || "").trim();
  if (q.length < 2) return res.status(400).json({ error: "Type at least 2 letters of the village, town or district." });
  if (q.length > 120) return res.status(400).json({ error: "Search text is too long." });
  const r = await searchPlaces(q);
  res.json(r);
}

/** GET /api/farms/reverse?lat=&lon= -> a readable place name for the phone's current position. */
export async function reverseGeocode(req, res) {
  const lat = Number(req.query.lat), lon = Number(req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return res.status(400).json({ error: "Invalid coordinates." });
  res.json(await reversePlace(lat, lon));
}
