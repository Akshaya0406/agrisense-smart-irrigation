import { Router } from "express";
import pool from "../services/db.js";
import { requireAuth, hashKey, safeEqualHex, rateLimit } from "../middleware/auth.js";
import { storeReading } from "../controllers/readingsController.js";
import { loadOwnedField } from "../controllers/weatherController.js";
import { canonicalPayload } from "../services/sensorValidation.js";
import { simulateReading, SCENARIOS } from "../services/simulator.js";
import { latestReading } from "../services/recommendationService.js";

const router = Router();

/**
 * REST ingestion. Two ways to authenticate:
 *  1) Device: header  X-Sensor-Key: <key shown once at registration>  (hardware/gateway). The key identifies ONE field.
 *  2) Logged-in farmer (JWT): used by the in-app "send test reading" button. Stored with source "simulated_test".
 * An unauthenticated request is rejected, so nobody can write into a farmer's history by guessing a sensor ID.
 */
router.post("/ingest", rateLimit({ windowMs: 60000, max: 120 }), async (req, res, next) => {
  try {
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const p = canonicalPayload(body);
    const auth = req.headers.authorization || "";
    const deviceKey = req.headers["x-sensor-key"] || (/^Bearer\s+ags_/i.test(auth) ? auth.replace(/^Bearer\s+/i, "") : null);

    if (deviceKey) {
      const sensorId = String(p.sensorId ?? "").trim();
      if (!sensorId) return res.status(400).json({ error: "sensorId is required." });
      const r = await pool.query(
        `SELECT fld.id, fld.ingest_key_hash, f.user_id FROM fields fld JOIN farms f ON f.id = fld.farm_id WHERE UPPER(fld.sensor_id) = UPPER($1)`, [sensorId]);
      const row = r.rows[0];
      if (!row || !row.ingest_key_hash || !safeEqualHex(row.ingest_key_hash, hashKey(deviceKey))) {
        return res.status(401).json({ error: "Sensor ID or key is not valid." }); // same message for both cases
      }
      const field = await loadOwnedField(row.user_id, row.id);
      const out = await storeReading({ userId: row.user_id, field, body, source: "iot_gateway_rest" });
      return res.status(out.status).json(out.json);
    }

    return requireAuth(req, res, async () => {
      const field = await loadOwnedField(req.user.id, p.fieldId);
      if (!field) return res.status(404).json({ error: "Select one of your registered fields." });
      const out = await storeReading({ userId: req.user.id, field, body, source: "simulated_test" });
      return res.status(out.status).json(out.json);
    });
  } catch (e) { return next(e); }
});

/** POST /api/sensors/simulate {fieldId, scenario?} -> saves ONE simulated test reading for the farmer's own field through the normal ingestion path. */
router.post("/simulate", requireAuth, rateLimit({ windowMs: 60000, max: 30 }), async (req, res, next) => {
  try {
    const field = await loadOwnedField(req.user.id, req.body?.fieldId);
    if (!field) return res.status(404).json({ error: "Select one of your registered fields." });
    const scenario = SCENARIOS.includes(req.body?.scenario) ? req.body.scenario : "normal";
    const prev = await latestReading(field.fieldId);
    const body = { sensorId: field.sensorId, ...simulateReading(field, prev, scenario) };
    const out = await storeReading({ userId: req.user.id, field, body, source: "simulated_test" });
    return res.status(out.status).json(out.status === 201 ? { ...out.json, simulated: true, scenario, message: "Test reading saved." } : out.json);
  } catch (e) { return next(e); }
});

/** GET /api/sensors/status?fieldId= -> is a real device sending data for this field? (farmer-friendly summary) */
router.get("/status", requireAuth, async (req, res, next) => {
  try {
    const field = await loadOwnedField(req.user.id, req.query.fieldId);
    if (!field) return res.status(404).json({ error: "Field not found." });
    const r = await pool.query(`SELECT COUNT(*)::int AS n, MAX(recorded_at) AS "lastAny", MAX(recorded_at) FILTER (WHERE source = 'iot_gateway_rest') AS "lastDevice",
        COUNT(*) FILTER (WHERE source = 'iot_gateway_rest')::int AS "deviceCount" FROM sensor_readings WHERE field_id = $1`, [field.fieldId]);
    const x = r.rows[0] || {};
    const ageH = x.lastDevice ? (Date.now() - new Date(x.lastDevice).getTime()) / 3600000 : null;
    const state = !x.lastDevice ? "waiting" : ageH <= 24 ? "connected" : "silent";
    res.json({ fieldId: field.fieldId, sensorId: field.sensorId, sensorStatus: field.sensorStatus, hasKey: Boolean(field.hasIngestKey), state, readings: x.n || 0,
      deviceReadings: x.deviceCount || 0, lastReadingAt: x.lastAny || null, lastDeviceReadingAt: x.lastDevice || null });
  } catch (e) { return next(e); }
});

export default router;
