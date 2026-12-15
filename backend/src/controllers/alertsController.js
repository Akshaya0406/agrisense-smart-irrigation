import pool from "../services/db.js";
import { sendEmail, sendPush, sendSms, updateEmailSubmission } from "../services/notificationService.js";
import { createHash } from "node:crypto";
import { buildAlertEmail, buildAlertPush } from "../services/notificationTemplates.js";
import { classifyMoisture } from "../services/sensorValidation.js";
import { readingFreshness, resolveSoil, resolveStage, resolveMethod, resolveCrop } from "../services/agronomy.js";

/** Alerts for the AUTHENTICATED farmer's fields only, from their latest real readings. */
export const ALERT_SQL = `SELECT fld.id AS "fieldId", fld.field_name AS "fieldName", f.farm_name AS "farmName", fld.crop, fld.soil_type AS "soilType", fld.growth_stage AS "growthStage",
              fld.irrigation_method AS "irrigationMethod", fld.sensor_id AS "sensorId", fld.sensor_status AS "sensorStatus",
              fld.moisture_alert_low AS "soilMoistureAlertLow", fld.moisture_alert_high AS "soilMoistureAlertHigh",
              sr.soil_moisture AS "soilMoisture", sr.soil_temperature AS "soilTemperature", sr.air_temperature AS "airTemperature",
              sr.water_level AS "waterLevel", sr.battery_level AS "batteryLevel", sr.recorded_at AS "recordedAt"
              , latest_schedule.ml_status AS "mlStatus", latest_schedule.ml_predicted_mm AS "mlPredictedMm", latest_schedule.gross_mm AS "engineGrossMm"
       FROM fields fld JOIN farms f ON f.id = fld.farm_id
       LEFT JOIN LATERAL (SELECT * FROM sensor_readings s WHERE s.field_id = fld.id ORDER BY s.recorded_at DESC LIMIT 1) sr ON TRUE
       LEFT JOIN LATERAL (
         SELECT s.ml_status, s.ml_predicted_mm, s.gross_mm
         FROM irrigation_schedules s
         WHERE s.field_id = fld.id AND s.user_id = f.user_id AND s.reading_recorded_at IS NOT DISTINCT FROM sr.recorded_at
         ORDER BY s.created_at DESC LIMIT 1
       ) latest_schedule ON TRUE
       WHERE f.user_id = $1`;

/** Pure: alert rows (one per field, joined with its latest reading) -> sorted alert list. Every alert carries its own fieldId. */
export function buildAlerts(rows) {
    const alerts = [];
    const add = (a) => alerts.push({ id: `${a.code}_${a.fieldId}`, createdAt: new Date().toISOString(), ...a });
    for (const f of rows) {
      const status = f.soilMoisture === null ? null : classifyMoisture(Number(f.soilMoisture), f.soilType, f.crop);
      const moisture = f.soilMoisture == null ? null : Number(f.soilMoisture);
      const belowThreshold = moisture != null && f.soilMoistureAlertLow != null && moisture <= Number(f.soilMoistureAlertLow);
      const aboveThreshold = moisture != null && f.soilMoistureAlertHigh != null && moisture >= Number(f.soilMoistureAlertHigh);
      const base = {
        fieldId: f.fieldId, fieldName: f.fieldName, farmName: f.farmName, sensorId: f.sensorId, crop: f.crop,
        soilMoisture: f.soilMoisture, moistureStatus: status, recordedAt: f.recordedAt || null,
        thresholdValue: belowThreshold ? f.soilMoistureAlertLow : aboveThreshold ? f.soilMoistureAlertHigh : null,
        thresholdLabel: belowThreshold ? "Low moisture threshold" : aboveThreshold ? "High moisture threshold" : ""
      };
      const missing = [!resolveSoil(f.soilType) && "soil type", !resolveStage(f.growthStage) && "growth stage", !resolveMethod(f.irrigationMethod) && "irrigation method", !resolveCrop(f.crop) && "supported crop"].filter(Boolean);
      if (missing.length) add({ ...base, code: "profile", type: "warning", severity: "medium", title: `Complete the details for ${f.fieldName}`, message: `Add ${missing.join(", ")} so irrigation advice can be calculated.`, action: "edit_field" });
      if (f.sensorStatus !== "active") add({ ...base, code: "inactive", type: "info", severity: "low", title: `Sensor ${f.sensorId} is switched off`, message: "Readings will not be accepted until the sensor is set to active.", action: "edit_field" });
      if (f.soilMoisture === null) { add({ ...base, code: "nodata", type: "warning", severity: "medium", title: `No readings yet: ${f.fieldName}`, message: `Sensor ${f.sensorId} has not reported. Enter a manual reading or connect the sensor.`, action: "enter_reading" }); continue; }
      const m = Number(f.soilMoisture), fresh = readingFreshness(f.recordedAt);
      if (fresh.state === "stale") add({ ...base, code: "stale", type: "warning", severity: "high", title: `Old data: ${f.fieldName}`, message: `The last reading is ${Math.round(fresh.ageHours)} hours old, so advice is paused. Please add a fresh reading.`, action: "enter_reading" });
      if (fresh.state !== "stale") {
        if (f.soilMoistureAlertLow != null && f.soilMoistureAlertHigh != null) {
          const low = Number(f.soilMoistureAlertLow), high = Number(f.soilMoistureAlertHigh);
          if (m <= low) add({ ...base, code: "moist_custom_low", type: "warning", severity: "high", title: `Soil moisture below your threshold: ${f.fieldName} (${m}%)`, message: `Your field alert is set for ${low}% or lower. Check the irrigation advice.`, action: "schedule_irrigation" });
          else if (m >= high) add({ ...base, code: "moist_custom_high", type: "warning", severity: "medium", title: `Soil moisture above your threshold: ${f.fieldName} (${m}%)`, message: `Your field alert is set for ${high}% or higher. Check for over-watering and drainage.`, action: "inspect_drainage" });
        } else if (status === "CRITICAL_LOW") add({ ...base, code: "moist_crit", type: "danger", severity: "critical", title: `Crop is very dry: ${f.fieldName} (${m}%)`, message: `Soil moisture is at or below the wilting level for ${f.crop}. Check the irrigation advice now.`, action: "irrigate_now" });
        else if (status === "LOW") add({ ...base, code: "moist_low", type: "warning", severity: "high", title: `Soil is getting dry: ${f.fieldName} (${m}%)`, message: `Below the level where ${f.crop} should be watered. See the irrigation schedule.`, action: "schedule_irrigation" });
        else if (status === "WATERLOGGED") add({ ...base, code: "moist_high", type: "warning", severity: "medium", title: `Too much water: ${f.fieldName} (${m}%)`, message: "Moisture is above field capacity. Do not irrigate; check drainage.", action: "inspect_drainage" });
        else if (status === "OPTIMAL" || status === "HIGH") add({ ...base, code: "ok", type: "success", severity: "low", title: `Healthy moisture: ${f.fieldName}`, message: `Soil moisture (${m}%) is in a good range for ${f.crop}.` });
      }
      if (f.airTemperature !== null && Number(f.airTemperature) >= 38) add({ ...base, code: "heat", type: "warning", severity: "medium", title: `Hot weather: ${f.fieldName} (${f.airTemperature}°C)`, message: "Crops lose more water in heat. Avoid irrigating in the afternoon." });
      if (f.waterLevel !== null && Number(f.waterLevel) <= 15) add({ ...base, code: "water", type: "danger", severity: "high", title: `Water storage low (${f.waterLevel}%)`, message: "Refill the tank or reservoir before irrigating.", action: "refill_water" });
      if (f.batteryLevel !== null && Number(f.batteryLevel) < 20) add({ ...base, code: "batt", type: "info", severity: "low", title: `Sensor battery low (${f.batteryLevel}%)`, message: `Charge or replace the battery of sensor ${f.sensorId}.` });
      if (f.mlStatus === "differs") {
        const ml = Number(f.mlPredictedMm), engine = Number(f.engineGrossMm);
        const amounts = Number.isFinite(ml) && Number.isFinite(engine) ? ` The model suggested ${ml} mm; the safety calculation selected ${engine} mm.` : "";
        add({ ...base, code: "ml_disagreement", type: "warning", severity: "medium", title: `Model check needs review: ${f.fieldName}`, message: `The ML estimate differs from the field's water-balance recommendation.${amounts} The safety calculation remains authoritative.`, action: "review_schedule" });
      }
    }
    const w = { danger: 4, warning: 3, info: 2, success: 1 };
    alerts.sort((a, b) => (w[b.type] || 0) - (w[a.type] || 0));
    return alerts;
}

const CHANNEL_CONFIG = [
  { channel: "push", preference: "pushEnabled" },
  { channel: "email", preference: "emailEnabled" },
  { channel: "sms", preference: "smsEnabled" }
];

function allowedByPriority(alert, criticalOnly) {
  if (!criticalOnly) return true;
  const severity = String(alert.severity || alert.priority || "").toLowerCase();
  return ["critical", "high"].includes(severity) || alert.type === "danger";
}

async function dispatchAlerts(userId, alerts, pref) {
  if (!pref) return 0;
  let accepted = 0;
  for (const alert of alerts) {
    if (!allowedByPriority(alert, pref.criticalOnly)) continue;
    for (const { channel, preference } of CHANNEL_CONFIG) {
      if (!pref[preference]) continue;
      const recipient = ({ email: pref.emailAddress, sms: pref.smsNumber })[channel] || userId;
      const recipientHash = createHash("sha256").update(String(recipient || userId)).digest("hex").slice(0, 16);
      const key = `${alert.fieldId}:${alert.code}:${recipientHash}`;
      const duplicate = await pool.query(
        "SELECT 1 FROM notification_delivery_log WHERE user_id=$1 AND channel=$2 AND alert_key=$3 AND created_at > NOW() - INTERVAL '24 hours' LIMIT 1",
        [userId, channel, key]
      );
      if (duplicate.rowCount) continue;

      let result;
      let message;
      let recipientLabel;
      if (channel === "push") {
        const pushPayload = buildAlertPush(alert);
        pushPayload.data = { ...(pushPayload.data || {}), alertKey: key, notificationType: "sensor_alert" };
        result = await sendPush(userId, pushPayload);
      }
      else if (channel === "email") {
        const email = buildAlertEmail(alert);
        message = email.text;
        recipientLabel = pref.emailAddress || "";
        const created = await pool.query(
          `INSERT INTO notification_delivery_log
            (user_id,channel,alert_key,status,provider_message,notification_type,message_text,recipient)
           VALUES ($1,'email',$2,'pending','Submitting email to SendGrid.','sensor_alert',$3,$4) RETURNING id`,
          [userId, key, message || null, recipientLabel || null]
        );
        const deliveryId = created.rows[0]?.id;
        result = await sendEmail(userId, email.subject, email.text, pref.emailAddress || "", { html: email.html, deliveryId });
        if (deliveryId) {
          await updateEmailSubmission(deliveryId, result);
          result.deliveryId = deliveryId;
        }
      } else {
        message = `${alert.title}: ${alert.message}`;
        recipientLabel = pref.smsNumber || "";
        result = await sendSms(pref.smsNumber || "", message, { userId, type: "sensor_alert", alertKey: key });
      }
      if (["sent", "accepted_by_provider", "delivered", "push_service_accepted", "pending_confirmation"].includes(result.status)) accepted++;
    }
  }
  return accepted;
}

const PREFERENCES_SQL = `SELECT push_enabled AS "pushEnabled", email_enabled AS "emailEnabled",
  sms_enabled AS "smsEnabled", sms_number AS "smsNumber",
  critical_only AS "criticalOnly", email_address AS "emailAddress"
  FROM notification_preferences WHERE user_id = $1`;

/** Alerts for the AUTHENTICATED farmer's fields only, from their latest real readings. */
export async function getAlerts(req, res) {
  try {
    const r = await pool.query(ALERT_SQL, [req.user.id]);
    const alerts = buildAlerts(r.rows);
    const pref = (await pool.query(PREFERENCES_SQL, [req.user.id])).rows[0];
    const dispatched = await dispatchAlerts(req.user.id, alerts, pref);
    res.json({ alerts, unreadCount: alerts.length, dispatched });
  } catch (error) {
    console.error("getAlerts error:", error);
    res.status(500).json({ error: "Unable to retrieve alerts." });
  }
}

export async function evaluateAndDispatchAlerts(userId) {
  const r = await pool.query(ALERT_SQL, [userId]);
  const alerts = buildAlerts(r.rows);
  const pref = (await pool.query(PREFERENCES_SQL, [userId])).rows[0];
  const dispatched = await dispatchAlerts(userId, alerts, pref);
  return { evaluated: alerts.length, dispatched };
}
