/** Week 1-4 tests: scheduler persistence/confirmation, ML assist bounds, simulator, dashboard isolation, registration units. PostgreSQL is mocked (SQL + params are recorded and asserted). */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import jwt from "jsonwebtoken";

process.env.JWT_SECRET = "test-secret-".padEnd(48, "x");
process.env.ADMIN_EMAILS = "admin@example.com";
process.env.ML_API_URL = "http://127.0.0.1:9";
process.env.ML_SERVICE_TOKEN = "svc";
process.env.FRONTEND_URL = "http://localhost:3000";
delete process.env.OPENWEATHER_API_KEY;

const { default: pool } = await import("../src/services/db.js");
const { app } = await import("../src/server.js");
const { signToken } = await import("../src/middleware/auth.js");
const A = await import("../src/services/agronomy.js");
const { simulateReading } = await import("../src/services/simulator.js");
const { validateAndNormalize } = await import("../src/services/sensorValidation.js");
const { aggregateDaily } = await import("../src/services/weatherService.js");

const U = { id: "11111111-1111-4111-8111-111111111111", name: "Asha", email: "asha@example.com", mobile: null, preferred_language: "en", is_active: true, token_version: 0 };
let log = [], handler = null, server, base;
pool.query = async (sql, params = []) => {
  const s = String(sql); log.push({ sql: s, params });
  if (/FROM users WHERE id = \$1/.test(s)) return { rows: [U], rowCount: 1 };
  if (handler) { const r = handler(s, params); if (r) return r; }
  return { rows: [], rowCount: 0 };
};
pool.connect = async () => ({ query: (...a) => pool.query(...a), release() {} });
before(async () => { await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.closeAllConnections?.(); server.close(); pool.end?.().catch?.(() => {}); });
const T = signToken(U);
const call = (path, { method = "GET", body, token = T } = {}) => fetch(base + path, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
const reset = () => { log = []; handler = null; };

const F1 = { fieldId: "55555555-5555-4555-8555-555555555551", fieldName: "North", area: 2, areaUnit: "acre", crop: "cotton", soilType: "loam", growthStage: "mid", irrigationMethod: "drip", pumpFlowRate: 100, pumpFlowUnit: "L/min", sensorId: "SOIL-001", sensorStatus: "active", farmId: "66666666-6666-4666-8666-666666666666", farmName: "F", location: "X", latitude: 17.4, longitude: 78.4, hasIngestKey: true };
const F2 = { ...F1, fieldId: "55555555-5555-4555-8555-555555555552", fieldName: "South", crop: "tomato", soilType: "clay", sensorId: "SOIL-002", areaUnit: "gunta", area: 20 };
const owned = (fields) => (s, p) => (/fields fld JOIN farms f/.test(s) && /f\.user_id = \$2/.test(s) ? (() => { const f = fields.find((x) => x.fieldId === p[0]); return { rows: f ? [f] : [], rowCount: f ? 1 : 0 }; })() : null);
const RD = (id, m, fieldId = F1.fieldId, extra = {}) => ({ id, fieldId, sensorId: "SOIL-001", soilMoisture: String(m), soilTemperature: null, airTemperature: "33", humidity: "50", waterLevel: "70", rainfall: "0", source: "manual", recordedAt: new Date(Date.now() - 600000).toISOString(), ...extra });

// ---------------------------------------------------------------- engine
test("area units: acre, hectare and gunta (1 acre = 40 guntas) convert consistently", () => {
  assert.ok(Math.abs(A.areaToM2(40, "gunta") - A.areaToM2(1, "acre")) < 1e-6);
  assert.ok(Math.abs(A.areaToM2(1, "guntas") - 101.1714) < 0.001);
  assert.equal(A.areaToM2(1, "hectare"), 10000);
});

test("daily weather summaries retain expected rainfall, wind and humidity", () => {
  const rows = [
    { dt: 1795233600, main: { temp: 20, temp_max: 22, temp_min: 18, humidity: 50 }, wind: { speed: 2 }, rain: { "3h": 10 }, pop: 0.2 },
    { dt: 1795244400, main: { temp: 21, temp_max: 23, temp_min: 19, humidity: 70 }, wind: { speed: 4 }, rain: { "3h": 5 }, pop: 0.8 }
  ];
  const day = aggregateDaily(rows, 0, 1)[0];
  assert.equal(day.expectedRainMm, 6);
  assert.equal(day.windSpeed, 3);
  assert.equal(day.humidity, 60);
});

test("manual rice water-table measurements retain validated centimetre units", () => {
  const valid = validateAndNormalize({ sensorId: "SOIL-001", soilMoisture: 34, fieldWaterDepthCm: 5 });
  assert.equal(valid.ok, true);
  assert.equal(valid.value.fieldWaterDepthCm, 5);
  const invalid = validateAndNormalize({ sensorId: "SOIL-001", soilMoisture: 34, fieldWaterDepthCm: 101 });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.some((error) => /Field water-table depth/.test(error)));
});

const NOW = new Date("2026-11-21T03:00:00Z");
const weather = { available: true, source: "live", forecast: [{ tempMax: 33, tempMin: 22, rainAmount: 0, rainProbability: 0 }, { tempMax: 33, tempMin: 22, rainAmount: 0, rainProbability: 0 }] };
const fieldA = { area: 1, areaUnit: "acre", crop: "cotton", soilType: "loam", growthStage: "mid", irrigationMethod: "drip", pumpFlowRate: 300, pumpFlowUnit: "L/min", latitude: 17.4 };
const rd = (m, extra = {}) => ({ soilMoisture: m, recordedAt: new Date(NOW - 3600000).toISOString(), waterLevel: 70, rainfall: 0, ...extra });
const mlOk = (mm, r2 = 0.5) => ({ available: true, unit: "mm", predictedGrossMm: mm, validation: { r2 }, modelVersion: "v1" });

test("guntas: scheduler volume uses the real area (20 guntas = half an acre)", () => {
  const a = A.computeRecommendation({ field: { ...fieldA, area: 20, areaUnit: "gunta" }, reading: rd(14), weather, ml: null, now: NOW });
  const b = A.computeRecommendation({ field: { ...fieldA, area: 0.5, areaUnit: "acre" }, reading: rd(14), weather, ml: null, now: NOW });
  assert.equal(a.volumeLitres, b.volumeLitres); assert.ok(a.needsIrrigation && a.volumeLitres > 0);
});

test("observed rain at the field defers non-critical irrigation; critical dryness is never deferred", () => {
  const base = A.computeRecommendation({ field: fieldA, reading: rd(20), weather, ml: null, now: NOW });
  assert.ok(base.needsIrrigation && !base.critical, "baseline needs water but is not critical");
  const rained = A.computeRecommendation({ field: fieldA, reading: rd(20, { rainfall: 14 }), weather, ml: null, now: NOW });
  assert.equal(rained.needsIrrigation, false); assert.equal(rained.status, "defer_rain"); assert.equal(rained.volumeLitres, 0);
  const small = A.computeRecommendation({ field: fieldA, reading: rd(20, { rainfall: 3 }), weather, ml: null, now: NOW });
  assert.ok(small.needsIrrigation && small.warnings.some((w) => /rain was recorded/i.test(w)));
  const critical = A.computeRecommendation({ field: fieldA, reading: rd(17, { rainfall: 14 }), weather, ml: null, now: NOW });
  assert.ok(critical.critical && critical.needsIrrigation, "a crop at wilting level is still advised to be watered");
});

test("empty water storage blocks irrigation (no unsafe advice) but reports what is pending", () => {
  const r = A.computeRecommendation({ field: fieldA, reading: rd(15, { waterLevel: 3 }), weather, ml: null, now: NOW });
  assert.equal(r.needsIrrigation, false); assert.equal(r.status, "water_unavailable"); assert.ok(r.pendingVolumeLitres > 0); assert.equal(r.volumeLitres, 0);
  const low = A.computeRecommendation({ field: fieldA, reading: rd(15, { waterLevel: 12 }), weather, ml: null, now: NOW });
  assert.ok(low.needsIrrigation && low.warnings.some((w) => /storage is low/i.test(w)));
});

test("ML assist: bounded to +/-20%, needs validation R2, can never start or cancel irrigation", () => {
  const eng = A.computeRecommendation({ field: fieldA, reading: rd(17), weather, ml: null, now: NOW });
  assert.ok(eng.needsIrrigation);
  const hi = A.computeRecommendation({ field: fieldA, reading: rd(17), weather, ml: mlOk(60), now: NOW });
  assert.ok(hi.grossMm <= eng.grossMm * 1.2 + 0.11, `${hi.grossMm} vs ${eng.grossMm}`); assert.ok(hi.grossMm >= eng.grossMm);
  const lo = A.computeRecommendation({ field: fieldA, reading: rd(17), weather, ml: mlOk(0), now: NOW });
  assert.ok(lo.needsIrrigation && lo.grossMm >= eng.grossMm * 0.8 - 0.11, "model saying 'no water' cannot cancel irrigation");
  const weak = A.computeRecommendation({ field: fieldA, reading: rd(17), weather, ml: mlOk(60, 0.1), now: NOW });
  assert.equal(weak.grossMm, eng.grossMm, "model with poor validation R2 is ignored");
  const wet = A.computeRecommendation({ field: fieldA, reading: rd(40), weather, ml: mlOk(55), now: NOW });
  assert.equal(wet.needsIrrigation, false, "model cannot start irrigation on wet soil");
  assert.equal(A.mlAssist({ ml: mlOk(60), engineGrossMm: 20, capGrossMm: 20.5 }).grossMm <= 20.5, true);
  assert.equal(A.mlAssist({ ml: null, engineGrossMm: 20, capGrossMm: 30 }), null);
});


test("ML assist inside the band (non-capped case): moves toward the model but stays within +/-20% and never above the root-zone refill", () => {
  const f = { ...fieldA, crop: "tomato", soilType: "sandy_loam", growthStage: "initial" };
  const eng = A.computeRecommendation({ field: f, reading: rd(16), weather, ml: null, now: NOW });
  assert.ok(eng.grossMm > 2 && eng.grossMm < 40, `engine ${eng.grossMm}`);
  const up = A.computeRecommendation({ field: f, reading: rd(16), weather, ml: mlOk(eng.grossMm * 2), now: NOW });
  assert.equal(up.grossMm, eng.grossMm, "the engine already refills the root zone, so the model may not push the amount higher");
  assert.equal(A.mlAssist({ ml: mlOk(50), engineGrossMm: 20, capGrossMm: 100 }).grossMm, 24, "with headroom the model can raise it by at most 20%");
  assert.equal(A.mlAssist({ ml: mlOk(50), engineGrossMm: 20, capGrossMm: 22 }).grossMm, 22, "never above the refill cap");
  const down = A.computeRecommendation({ field: f, reading: rd(16), weather, ml: mlOk(0), now: NOW });
  assert.ok(down.needsIrrigation && down.grossMm < eng.grossMm && down.grossMm >= eng.grossMm * 0.8 - 0.11, `down ${down.grossMm}`);
  assert.equal(down.mlCrossCheck.used, true); assert.ok(down.volumeLitres < eng.volumeLitres);
  const agree = A.computeRecommendation({ field: f, reading: rd(16), weather, ml: mlOk(eng.grossMm), now: NOW });
  assert.equal(agree.grossMm, eng.grossMm); assert.equal(agree.mlCrossCheck.status, "agrees");
});

test("safety layer still works when the model is unavailable or returns garbage", () => {
  for (const ml of [null, { available: false, reason: "down" }, { available: true, predictedGrossMm: NaN }]) {
    const r = A.computeRecommendation({ field: fieldA, reading: rd(17), weather, ml, now: NOW });
    assert.ok(r.needsIrrigation && r.mlCrossCheck.status === "unavailable");
  }
});

// ---------------------------------------------------------------- simulator
test("simulated readings are valid, field-aware, deterministic with a seeded rng, and move in the requested direction", () => {
  let seed = 7; const rng = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const prev = { soilMoisture: 28, waterLevel: 70 };
  for (const sc of ["normal", "dry", "wet"]) {
    const r = simulateReading(F1, prev, sc, rng, NOW);
    const v = validateAndNormalize({ sensorId: "SOIL-001", ...r });
    assert.ok(v.ok, JSON.stringify(v.errors));
  }
  assert.ok(simulateReading(F1, prev, "dry", () => 0.5, NOW).soilMoisture < 20);
  assert.ok(simulateReading(F1, prev, "wet", () => 0.5, NOW).soilMoisture > 30);
  assert.deepEqual(simulateReading(F1, prev, "normal", () => 0.3, NOW), simulateReading(F1, prev, "normal", () => 0.3, NOW));
});

// ---------------------------------------------------------------- scheduler persistence
test("migration and service agree: the ON CONFLICT target has a matching partial unique index (root cause of Update Advice failure)", () => {
  const mig = fs.readFileSync(new URL("../src/services/migrate.js", import.meta.url), "utf8");
  const svc = fs.readFileSync(new URL("../src/services/recommendationService.js", import.meta.url), "utf8");
  assert.match(mig, /CREATE UNIQUE INDEX IF NOT EXISTS idx_sched_field_reading_unique ON irrigation_schedules \(field_id, reading_id\) WHERE reading_id IS NOT NULL/);
  assert.match(svc, /ON CONFLICT \(field_id, reading_id\) WHERE reading_id IS NOT NULL/);
  assert.ok(mig.indexOf("de-duplicate schedules") < mig.indexOf("idx_sched_field_reading_unique"), "duplicates are neutralised before the index is built");
  assert.doesNotMatch(mig.split("de-duplicate schedules")[1].split("unique schedule per field")[0], /DELETE FROM irrigation_schedules/, "dedupe must not delete history");
});

const nextSuitableStart = (() => {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + 86400000));
  return `${date}T00:30:00.000Z`;
})();
const scheduleRow = (over = {}) => ({ id: "sched-1", fieldId: F1.fieldId, createdAt: new Date().toISOString(), readingId: "r1", readingRecordedAt: new Date().toISOString(), farmerStatus: "recommended", confirmedAt: null, statusUpdatedAt: null, revision: 1, explanation: "x",
  result: { needsIrrigation: true, statusLabel: "Irrigate", volumeLitres: 1000, durationMinutes: 10, startAt: nextSuitableStart, pump: { flowLpm: 100, status: "ok" } }, ...over });

test("Update Advice twice from the same reading = same (field, reading) upsert inside one transaction; no second plain INSERT path", async () => {
  reset();
  handler = (s, p) => owned([F1])(s, p) || (/FROM sensor_readings WHERE field_id = \$1 ORDER BY recorded_at DESC LIMIT 1/.test(s) ? { rows: [RD("r1", 17)], rowCount: 1 } : null)
    || (/INSERT INTO irrigation_schedules/.test(s) ? { rows: [{ id: "sched-1", createdAt: new Date().toISOString(), farmerStatus: "recommended", confirmedAt: null, revision: 2 }], rowCount: 1 } : null);
  for (let i = 0; i < 2; i++) { const r = await call("/api/irrigation/recommend", { method: "POST", body: { fieldId: F1.fieldId } }); assert.equal(r.status, 201); const j = await r.json(); assert.equal(j.schedule.fieldId, F1.fieldId); assert.ok(j.schedule.needsIrrigation); }
  const ups = log.filter((l) => /INSERT INTO irrigation_schedules/.test(l.sql));
  assert.equal(ups.length, 2); for (const u of ups) { assert.match(u.sql, /ON CONFLICT \(field_id, reading_id\) WHERE reading_id IS NOT NULL\s+DO UPDATE/); assert.equal(u.params[2], F1.fieldId); assert.equal(u.params[3], "r1"); }
  assert.equal(log.filter((l) => /^BEGIN/.test(l.sql)).length, 2); assert.equal(log.filter((l) => /^COMMIT/.test(l.sql)).length, 2);
  assert.ok(log.some((l) => /pg_advisory_xact_lock/.test(l.sql)), "per-field lock against concurrent clicks");
  assert.match(ups[0].sql, /WHERE irrigation_schedules\.farmer_status <> 'farmer_confirmed_done'/, "completed records are never overwritten");
  assert.match(ups[0].sql, /farmer_status = CASE WHEN/, "a changed recommendation resets an old confirmation");
});

test("recommendation uses THIS field's data (crop/area/soil/pump) and the latest reading query is scoped to the field", async () => {
  reset();
  handler = (s, p) => owned([F1, F2])(s, p) || (/FROM sensor_readings WHERE field_id = \$1 ORDER BY recorded_at DESC LIMIT 1/.test(s) ? { rows: [RD("r2", 17, p[0])], rowCount: 1 } : null)
    || (/INSERT INTO irrigation_schedules/.test(s) ? { rows: [{ id: "s", createdAt: new Date().toISOString(), farmerStatus: "recommended", revision: 1 }], rowCount: 1 } : null);
  const a = (await (await call("/api/irrigation/recommend", { method: "POST", body: { fieldId: F1.fieldId } })).json()).schedule;
  const b = (await (await call("/api/irrigation/recommend", { method: "POST", body: { fieldId: F2.fieldId } })).json()).schedule;
  assert.equal(a.crop.key, "cotton"); assert.equal(b.crop.key, "tomato"); assert.notEqual(a.areaM2, b.areaM2);
  assert.equal(a.status, "review_required"); assert.equal(a.startAt, null);
  assert.equal(a.scheduleOptimization.status, "review_required"); assert.equal(a.scheduleOptimization.sessions.length, 0);
  assert.equal(b.scheduleOptimization.status, "review_required");
  assert.equal(b.scheduleOptimization.sessions.length, 0);
  assert.equal(b.startAt, null);
  assert.equal(b.areaM2, Number(A.areaToM2(20, "gunta").toFixed(2)));
  const reads = log.filter((l) => /FROM sensor_readings WHERE field_id = \$1 ORDER BY recorded_at DESC LIMIT 1/.test(l.sql)).map((l) => l.params[0]);
  assert.deepEqual(reads, [F1.fieldId, F2.fieldId]);
});

test("a completed (farmer-reported) record for the same reading is preserved, not overwritten", async () => {
  reset();
  handler = (s, p) => owned([F1])(s, p) || (/FROM sensor_readings WHERE field_id = \$1 ORDER BY recorded_at DESC LIMIT 1/.test(s) ? { rows: [RD("r1", 17)], rowCount: 1 } : null)
    || (/INSERT INTO irrigation_schedules/.test(s) ? { rows: [], rowCount: 0 } : null)
    || (/FROM irrigation_schedules WHERE field_id = \$1 AND reading_id = \$2/.test(s) ? { rows: [scheduleRow({ farmerStatus: "farmer_confirmed_done" })], rowCount: 1 } : null);
  const j = await (await call("/api/irrigation/recommend", { method: "POST", body: { fieldId: F1.fieldId } })).json();
  assert.equal(j.schedule.farmerStatus, "farmer_confirmed_done"); assert.equal(j.schedule.preserved, true);
});

test("no reading: honest 'needs data' advice, and the placeholder row is updated in place instead of duplicated", async () => {
  reset(); let existing = false;
  handler = (s, p) => owned([F1])(s, p) || (/FROM irrigation_schedules WHERE field_id = \$1 AND reading_id IS NULL/.test(s) ? (existing ? { rows: [{ id: "ph" }], rowCount: 1 } : { rows: [], rowCount: 0 }) : null)
    || (/INSERT INTO irrigation_schedules/.test(s) ? (existing = true, { rows: [{ id: "ph", createdAt: new Date().toISOString(), farmerStatus: "recommended", revision: 1 }], rowCount: 1 }) : null)
    || (/UPDATE irrigation_schedules SET decision_status/.test(s) ? { rows: [{ id: "ph", createdAt: new Date().toISOString(), farmerStatus: "recommended", revision: 2 }], rowCount: 1 } : null);
  const a = await (await call("/api/irrigation/recommend", { method: "POST", body: { fieldId: F1.fieldId } })).json();
  assert.equal(a.schedule.needsIrrigation, false); assert.equal(a.schedule.action, "blocked");
  await call("/api/irrigation/recommend", { method: "POST", body: { fieldId: F1.fieldId } });
  assert.equal(log.filter((l) => /INSERT INTO irrigation_schedules/.test(l.sql)).length, 1); assert.equal(log.filter((l) => /UPDATE irrigation_schedules SET decision_status/.test(l.sql)).length, 1);
});

test("latest: regenerates when a NEWER reading exists, reuses when it is already current", async () => {
  for (const [label, schedReading, expectGenerate] of [["newer reading", "r-old", true], ["current", "r-new", false]]) {
    reset(); let generated = false;
    handler = (s, p) => owned([F1])(s, p) || (/FROM sensor_readings WHERE field_id = \$1 ORDER BY recorded_at DESC LIMIT 1/.test(s) ? { rows: [RD("r-new", 17)], rowCount: 1 } : null)
      || (/ORDER BY created_at DESC LIMIT 1/.test(s) && /FROM irrigation_schedules/.test(s) ? { rows: [scheduleRow({ readingId: generated ? "r-new" : schedReading })], rowCount: 1 } : null)
      || (/INSERT INTO irrigation_schedules/.test(s) ? (generated = true, { rows: [{ id: "n", createdAt: new Date().toISOString(), farmerStatus: "recommended", revision: 1 }], rowCount: 1 }) : null);
    const j = await (await call(`/api/irrigation/latest?fieldId=${F1.fieldId}`)).json();
    assert.equal(log.some((l) => /INSERT INTO irrigation_schedules/.test(l.sql)), expectGenerate, label);
    assert.equal(j.refreshed, expectGenerate, label); assert.equal(j.isCurrent, true, label);
  }
});

// ---------------------------------------------------------------- confirmation
test("confirmation: saves the farmer's chosen time and rejects invalid / superseded / conflicting plans", async () => {
  const run = async (row, newer, status = "scheduled", id = "sched-1", startAt = null, conflicting = false) => {
    reset();
    handler = (s) => (/FROM irrigation_schedules WHERE id = \$1 AND user_id = \$2/.test(s) ? { rows: row ? [row] : [], rowCount: row ? 1 : 0 } : null)
      || (/SELECT start_at AS "startAt"/.test(s) ? { rows: conflicting ? [{ startAt: startAt || nextSuitableStart, durationMinutes: 10 }] : [], rowCount: conflicting ? 1 : 0 } : null)
      || (/SELECT 1 FROM irrigation_schedules WHERE field_id/.test(s) ? { rows: newer ? [{}] : [], rowCount: newer ? 1 : 0 } : null)
      || (/UPDATE irrigation_schedules\s+SET farmer_status/.test(s) ? { rows: [{ id, farmerStatus: status, confirmedAt: new Date().toISOString() }], rowCount: 1 } : null);
    return call(`/api/irrigation/schedules/${id}/status`, { method: "PATCH", body: { status, ...(startAt ? { startAt } : {}) } });
  };
  const farmerChoice = `${nextSuitableStart.slice(0, 10)}T01:30:00.000Z`;
  let r = await run(scheduleRow(), false, "scheduled", "sched-1", farmerChoice); assert.equal(r.status, 200, await r.clone().text()); const j = await r.json();
  assert.equal(j.farmerStatus, "scheduled"); assert.match(j.meaning, /has not run any pump/i);
  const upd = log.find((l) => /UPDATE irrigation_schedules\s+SET farmer_status/.test(l.sql)); assert.equal(upd.params[0], "scheduled"); assert.equal(upd.params[2], U.id); assert.equal(upd.params[5], farmerChoice); assert.match(upd.sql, /selectedStartAt/);
  assert.equal((await run(scheduleRow(), false, "scheduled", "sched-1", farmerChoice, true)).status, 409);
  assert.equal((await run(scheduleRow(), true)).status, 409);
  assert.equal((await run(scheduleRow({ result: { needsIrrigation: false } }), false)).status, 409);
  assert.equal((await run(scheduleRow({ farmerStatus: "farmer_confirmed_done" }), false)).status, 409);
  assert.equal((await run(scheduleRow({ result: { needsIrrigation: true, pump: { flowLpm: null, status: "not_configured" } } }), false)).status, 409);
  assert.equal((await run(scheduleRow({ result: { needsIrrigation: true, durationMinutes: 10, pump: { flowLpm: -1, status: "ok" } } }), false)).status, 409);
  assert.equal((await run(scheduleRow({ result: { needsIrrigation: true, durationMinutes: 721, pump: { flowLpm: 100, status: "ok" } } }), false)).status, 409);
  assert.equal((await run(scheduleRow({ result: { needsIrrigation: true, status: "review_required", durationMinutes: 10, pump: { flowLpm: 100, status: "ok" } } }), false)).status, 409);
  assert.equal((await run(scheduleRow({ result: { needsIrrigation: true, durationMinutes: 10, pump: { flowLpm: 100, status: "ok" }, scheduleOptimization: { status: "review_required" } } }), false, "farmer_confirmed_done")).status, 409);
  assert.equal((await run(scheduleRow({ readingRecordedAt: new Date(Date.now() - 200 * 3600000).toISOString() }), false)).status, 409);
  assert.equal((await run(scheduleRow({ readingRecordedAt: new Date(Date.now() - 10 * 3600000).toISOString() }), false)).status, 409);
  assert.equal((await run(scheduleRow({ readingRecordedAt: new Date(Date.now() - 10 * 3600000).toISOString() }), false, "farmer_confirmed_done")).status, 409);
  assert.equal((await run(null, false)).status, 404);
  assert.equal((await run(scheduleRow(), false, "skipped")).status, 200);
  reset(); r = await call("/api/irrigation/schedules/x/status", { method: "PATCH", body: { status: "pump_ran" } }); assert.equal(r.status, 400);
  r = await run(scheduleRow(), false, "farmer_confirmed_done"); assert.equal(r.status, 200); assert.match((await r.json()).meaning, /your own report/i);
});

// ---------------------------------------------------------------- dashboard
test("dashboard: every registered field appears, and each card only carries its own reading, advice and alerts", async () => {
  reset();
  handler = (s, p) => {
    if (/FROM farms f JOIN fields fld ON fld.farm_id = f.id/.test(s)) return { rows: [F1, F2].map((f) => ({ ...f, id: f.fieldId, latitude: 17.4, longitude: 78.4 })), rowCount: 2 };
    if (/SELECT DISTINCT ON \(field_id\) field_id AS "fieldId", id, sensor_id/.test(s)) return { rows: [RD("rA", 17, F1.fieldId), RD("rB", 41, F2.fieldId, { sensorId: "SOIL-002" })], rowCount: 2 };
    if (/COUNT\(\*\)::int AS n FROM sensor_readings WHERE field_id = ANY/.test(s)) return { rows: [{ fieldId: F1.fieldId, n: 5 }, { fieldId: F2.fieldId, n: 9 }], rowCount: 2 };
    if (/SELECT DISTINCT ON \(field_id\) id, field_id AS "fieldId", created_at/.test(s)) return { rows: [scheduleRow({ id: "sA", fieldId: F1.fieldId, readingId: "rA", result: { needsIrrigation: true, volumeLitres: 1234, statusLabel: "Irrigate" } }), scheduleRow({ id: "sB", fieldId: F2.fieldId, readingId: "rB", result: { needsIrrigation: false, volumeLitres: 0, statusLabel: "No irrigation needed" } })], rowCount: 2 };
    if (/FROM fields fld JOIN farms f ON f.id = fld.farm_id\s+LEFT JOIN LATERAL/.test(s)) return { rows: [{ fieldId: F1.fieldId, fieldName: "North", crop: "cotton", soilType: "loam", growthStage: "mid", irrigationMethod: "drip", sensorId: "SOIL-001", sensorStatus: "active", soilMoisture: "17", airTemperature: "33", waterLevel: "70", recordedAt: new Date().toISOString() },
      { fieldId: F2.fieldId, fieldName: "South", crop: "tomato", soilType: "clay", growthStage: "mid", irrigationMethod: "drip", sensorId: "SOIL-002", sensorStatus: "active", soilMoisture: "41", airTemperature: "30", waterLevel: "70", recordedAt: new Date().toISOString() }], rowCount: 2 };
    return null;
  };
  const j = await (await call("/api/dashboard")).json();
  assert.equal(j.fields.length, 2); assert.equal(j.summary.fields, 2);
  const [n, s] = j.fields;
  assert.equal(n.fieldName, "North"); assert.equal(n.latestReading.soilMoisture, 17); assert.equal(n.schedule.volumeLitres, 1234); assert.equal(n.readingCount, 5);
  assert.equal(s.fieldName, "South"); assert.equal(s.latestReading.soilMoisture, 41); assert.equal(s.schedule.needsIrrigation, false); assert.equal(s.readingCount, 9);
  for (const f of j.fields) for (const a of f.alerts) assert.equal(a.fieldId, f.fieldId, "alert leaked to another field's card");
  assert.ok(n.alerts.some((a) => /dry/i.test(a.title)) && !s.alerts.some((a) => /dry/i.test(a.title)));
  assert.equal(j.summary.needWater, 1);
  // all queries are scoped to the logged-in user or the user's own field ids
  assert.ok(log.filter((l) => /FROM farms f JOIN fields/.test(l.sql)).every((l) => l.params.includes(U.id)));
  reset(); const empty = await (await call("/api/dashboard")).json(); assert.deepEqual(empty.fields, []);
});

// ---------------------------------------------------------------- sensors, farms
test("simulate: saves a labelled test reading for the farmer's own field only; other fields 404", async () => {
  reset();
  handler = (s, p) => owned([F1])(s, p) || (/FROM sensor_readings WHERE field_id = \$1 ORDER BY recorded_at DESC LIMIT 1/.test(s) ? { rows: [RD("r1", 25)], rowCount: 1 } : null)
    || (/SELECT 1 FROM sensor_readings WHERE field_id/.test(s) ? { rows: [], rowCount: 0 } : null) || (/INSERT INTO sensor_readings/.test(s) ? { rows: [{ id: "rs" }], rowCount: 1 } : null)
    || (/sr\.id = \$1/.test(s) ? { rows: [RD("rs", 20)], rowCount: 1 } : null)
    || (/INSERT INTO irrigation_schedules/.test(s) ? { rows: [{ id: "s", createdAt: new Date().toISOString(), farmerStatus: "recommended", revision: 1 }], rowCount: 1 } : null);
  const r = await call("/api/sensors/simulate", { method: "POST", body: { fieldId: F1.fieldId, scenario: "dry" } });
  assert.equal(r.status, 201); const j = await r.json(); assert.equal(j.simulated, true);
  assert.equal(log.find((l) => /INSERT INTO sensor_readings/.test(l.sql)).params[13], "simulated_test"); assert.ok(j.schedule, "advice refreshed after the test reading");
  reset(); assert.equal((await call("/api/sensors/simulate", { method: "POST", body: { fieldId: F2.fieldId } })).status, 404);
  assert.ok(!log.some((l) => /INSERT INTO sensor_readings/.test(l.sql)));
  assert.equal((await call("/api/sensors/simulate", { method: "POST", body: {}, token: "bad" })).status, 401);
});

test("sensor connection status: waiting / connected / silent", async () => {
  for (const [last, want] of [[null, "waiting"], [new Date(Date.now() - 3600000).toISOString(), "connected"], [new Date(Date.now() - 3 * 86400000).toISOString(), "silent"]]) {
    reset(); handler = (s, p) => owned([F1])(s, p) || (/COUNT\(\*\)::int AS n, MAX\(recorded_at\)/.test(s) ? { rows: [{ n: 4, lastAny: new Date().toISOString(), lastDevice: last, deviceCount: last ? 2 : 0 }], rowCount: 1 } : null);
    const j = await (await call(`/api/sensors/status?fieldId=${F1.fieldId}`)).json(); assert.equal(j.state, want); assert.equal(j.sensorId, "SOIL-001");
  }
});

test("registration accepts gunta + optional nickname, stores them, and rejects unknown units", async () => {
  const body = { farmName: "Farm A", location: "Hyderabad", latitude: 17.4, longitude: 78.4, fieldName: "East", nickname: "Mango corner", area: 20, areaUnit: "gunta", crop: "tomato", soilType: "loam", growthStage: "mid", irrigationMethod: "drip", pumpFlowRate: 100, pumpFlowUnit: "L/min", sensorId: "SOIL-777" };
  reset();
  handler = (s) => (/SELECT id FROM farms WHERE user_id/.test(s) ? { rows: [], rowCount: 0 } : /INSERT INTO farms/.test(s) ? { rows: [{ id: "farm1" }], rowCount: 1 } : /INSERT INTO fields/.test(s) ? { rows: [{ id: F1.fieldId }], rowCount: 1 }
    : /FROM farms f JOIN fields fld ON fld.farm_id = f.id/.test(s) ? { rows: [{ ...F1, fieldCode: "FLD-01001", nickname: "Mango corner", areaUnit: "gunta", area: 20 }], rowCount: 1 } : null);
  const r = await call("/api/farms", { method: "POST", body }); assert.equal(r.status, 201); const j = await r.json();
  assert.equal(j.farm.fieldCode, "FLD-01001"); assert.ok(j.sensorIngestKey.startsWith("ags_"));
  const ins = log.find((l) => /INSERT INTO fields/.test(l.sql)); assert.ok(ins.params.includes("gunta") && ins.params.includes("Mango corner")); assert.doesNotMatch(ins.sql, /field_code/, "Field ID is generated by the database, never supplied by the client");
  reset(); assert.equal((await call("/api/farms", { method: "POST", body: { ...body, areaUnit: "bigha" } })).status, 400);
  reset(); const opts = await (await call("/api/farms/options")).json(); assert.ok(opts.areaUnits.includes("gunta"));
});

test("rice registration persists explicit local strategy and rejects inverted flooding targets", async () => {
  const body = {
    farmName: "Rice Farm", location: "Hyderabad", latitude: 17.4, longitude: 78.4, fieldName: "Paddy",
    area: 1, areaUnit: "acre", crop: "rice", soilType: "sandy_loam", growthStage: "vegetative",
    irrigationMethod: "surface", pumpFlowRate: 100, pumpFlowUnit: "L/min", sensorId: "RICE-777",
    riceManagementStrategy: "continuous_flooding", riceTriggerDepthCm: 3, riceTargetDepthCm: 8
  };
  reset();
  handler = (s) => (/SELECT id FROM farms WHERE user_id/.test(s) ? { rows: [], rowCount: 0 }
    : /INSERT INTO farms/.test(s) ? { rows: [{ id: "farm-rice" }], rowCount: 1 }
      : /INSERT INTO fields/.test(s) ? { rows: [{ id: F1.fieldId }], rowCount: 1 }
        : /FROM farms f JOIN fields fld ON fld.farm_id = f.id/.test(s) ? { rows: [{ ...F1, crop: "rice", riceManagementStrategy: body.riceManagementStrategy, riceTriggerDepthCm: 3, riceTargetDepthCm: 8 }], rowCount: 1 } : null);
  const response = await call("/api/farms", { method: "POST", body });
  assert.equal(response.status, 201);
  const insert = log.find((entry) => /INSERT INTO fields/.test(entry.sql));
  assert.equal(insert.params[14], "continuous_flooding");
  assert.equal(insert.params[15], 3);
  assert.equal(insert.params[16], 8);

  reset();
  const invalid = await call("/api/farms", { method: "POST", body: { ...body, sensorId: "RICE-778", riceTriggerDepthCm: 8, riceTargetDepthCm: 3 } });
  assert.equal(invalid.status, 400);
  assert.ok(!log.some((entry) => /INSERT INTO fields/.test(entry.sql)));
});

test("place search: validates input and reports honestly when the weather key is missing", async () => {
  const configuredKey = process.env.OPENWEATHER_API_KEY;
  delete process.env.OPENWEATHER_API_KEY;
  try {
    assert.equal((await call("/api/farms/geocode?q=a")).status, 400);
    const j = await (await call("/api/farms/geocode?q=Hyderabad")).json(); assert.equal(j.available, false); assert.deepEqual(j.places, []);
    assert.equal((await call("/api/farms/reverse?lat=abc&lon=1")).status, 400);
  } finally {
    if (configuredKey !== undefined) process.env.OPENWEATHER_API_KEY = configuredKey;
  }
});

test("training status: service down still shows the last persisted run, with an honest message", async () => {
  reset(); handler = (s) => (/FROM ml_training_runs ORDER BY started_at DESC/.test(s) ? { rows: [{ id: "run1", status: "failed", error: "boom", message: "Training failed" }], rowCount: 1 } : null);
  const r = await call("/api/ml/train/status"); assert.equal(r.status, 503); const j = await r.json();
  assert.equal(j.available, false); assert.equal(j.lastRun.error, "boom");
});

test("alerts: assistant answers about THIS field from saved data and never lets the AI override it", async () => {
  const configuredSarvamKey = process.env.SARVAM_API_KEY;
  const configuredLlmUrl = process.env.LLM_API_URL;
  const configuredLlmTimeout = process.env.LLM_TIMEOUT_MS;
  delete process.env.SARVAM_API_KEY;
  process.env.LLM_API_URL = "https://disabled.test/v1/chat/completions";
  process.env.LLM_TIMEOUT_MS = "1";
  reset();
  handler = (s, p) => owned([F1])(s, p) || (/FROM sensor_readings WHERE field_id = \$1 ORDER BY recorded_at DESC LIMIT 1/.test(s) ? { rows: [RD("r1", 17)], rowCount: 1 } : null)
    || (/FROM irrigation_schedules WHERE field_id = \$1 AND user_id = \$2 ORDER BY created_at DESC LIMIT 1/.test(s) ? { rows: [{ createdAt: new Date().toISOString(), result: { statusLabel: "Irrigate today", needsIrrigation: true, volumeLitres: 5000, grossMm: 12, reasons: ["Soil is dry."], durationMinutes: 50, pump: { flowLpm: 100 } } }], rowCount: 1 } : null);
  try {
    const j = await (await call("/api/irrigation/assistant", { method: "POST", body: { fieldId: F1.fieldId, message: "How much water does my field need?" } })).json();
    assert.equal(j.basis, "your data"); assert.match(j.answer, /5,000/); assert.equal(j.aiUsed, false);
    const g = await (await call("/api/irrigation/assistant", { method: "POST", body: { message: "How can I control pests?" } })).json();
    assert.equal(g.basis, "general"); assert.ok(g.answer.length > 20);
  } finally {
    if (configuredSarvamKey !== undefined) process.env.SARVAM_API_KEY = configuredSarvamKey;
    if (configuredLlmUrl === undefined) delete process.env.LLM_API_URL;
    else process.env.LLM_API_URL = configuredLlmUrl;
    if (configuredLlmTimeout === undefined) delete process.env.LLM_TIMEOUT_MS;
    else process.env.LLM_TIMEOUT_MS = configuredLlmTimeout;
  }
});
