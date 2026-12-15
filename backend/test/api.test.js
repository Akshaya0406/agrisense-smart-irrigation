/**
 * HTTP-level security tests against the REAL Express app. PostgreSQL is not required:
 * pool.query is replaced with a recorder so we can assert which SQL and parameters the app really issues.
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

process.env.JWT_SECRET = "test-secret-".padEnd(48, "x");
process.env.ADMIN_EMAILS = "admin@example.com";
process.env.ML_API_URL = "http://127.0.0.1:9"; // nothing listens here
process.env.ML_SERVICE_TOKEN = "svc";
process.env.FRONTEND_URL = "http://localhost:3000";

const { default: pool } = await import("../src/services/db.js");
const { app } = await import("../src/server.js");
const { signToken, JWT_ISSUER, JWT_AUDIENCE } = await import("../src/middleware/auth.js");
delete process.env.OPENWEATHER_API_KEY;

const USERS = {
  a: { id: "11111111-1111-4111-8111-111111111111", name: "Asha", email: "asha@example.com", mobile: null, preferred_language: "en", is_active: true, token_version: 0 },
  b: { id: "22222222-2222-4222-8222-222222222222", name: "Bala", email: "admin@example.com", mobile: null, preferred_language: "en", is_active: true, token_version: 0 }
};
let log = [], handler = null, server, base;
const hash = await bcrypt.hash("Passw0rdX", 4);

pool.query = async (sql, params = []) => {
  log.push({ sql: String(sql), params });
  const s = String(sql);
  if (/FROM users WHERE id = \$1/.test(s)) { const u = Object.values(USERS).find((x) => x.id === params[0]); return { rows: u ? [u] : [], rowCount: u ? 1 : 0 }; }
  if (handler) { const r = handler(s, params); if (r) return r; }
  return { rows: [], rowCount: 0 };
};

pool.connect = async () => ({ query: (...a) => pool.query(...a), release() {} }); // transactions use the same recorder

before(async () => { await new Promise((res) => { server = app.listen(0, "127.0.0.1", res); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.closeAllConnections?.(); server.close(); pool.end?.().catch?.(() => {}); });
const call = (path, { method = "GET", token, body, headers = {} } = {}) =>
  fetch(base + path, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
const tokenFor = (u, o) => signToken(u, o);
const reset = () => { log = []; handler = null; };

const PROTECTED = [["GET", "/api/farms"], ["POST", "/api/farms"], ["PUT", "/api/farms/profile"], ["DELETE", "/api/farms/x"], ["GET", "/api/readings"], ["POST", "/api/readings"],
  ["GET", "/api/readings/history?period=24h"], ["GET", "/api/weather?fieldId=x"], ["GET", "/api/alerts"], ["POST", "/api/irrigation/recommend"], ["GET", "/api/irrigation/history"],
  ["POST", "/api/irrigation/assistant"], ["POST", "/api/irrigation/assistant/translate"],
  ["POST", "/api/irrigation/assistant/speech-to-text"], ["POST", "/api/irrigation/assistant/text-to-speech"],
  ["GET", "/api/irrigation/assistant/sarvam/status"],
  ["GET", "/api/ml/model/info"], ["POST", "/api/ml/train"], ["GET", "/api/auth/me"], ["GET", "/api/db-check"]];

test("every protected route rejects a request with no token (401)", async () => {
  for (const [m, p] of PROTECTED) { const r = await call(p, { method: m, body: m === "GET" || m === "DELETE" ? undefined : {} }); assert.equal(r.status, 401, `${m} ${p}`); }
});

test("forged, expired, wrong-audience, wrong-secret and alg=none tokens are rejected", async () => {
  const claims = { tv: 0 }; const opt = { subject: USERS.a.id, issuer: JWT_ISSUER, audience: JWT_AUDIENCE };
  const bad = {
    wrongSecret: jwt.sign(claims, "another-secret-that-is-long-enough-123456", { ...opt, expiresIn: "1h" }),
    expired: jwt.sign(claims, process.env.JWT_SECRET, { ...opt, expiresIn: -10 }),
    wrongAudience: jwt.sign(claims, process.env.JWT_SECRET, { ...opt, audience: "other", expiresIn: "1h" }),
    wrongIssuer: jwt.sign(claims, process.env.JWT_SECRET, { ...opt, issuer: "other", expiresIn: "1h" }),
    legacyUserIdToken: jwt.sign({ userId: USERS.a.id }, process.env.JWT_SECRET, { expiresIn: "1h" }),
    algNone: `${Buffer.from('{"alg":"none","typ":"JWT"}').toString("base64url")}.${Buffer.from(JSON.stringify({ sub: USERS.a.id, iss: JWT_ISSUER, aud: JWT_AUDIENCE, exp: 9999999999, tv: 0 })).toString("base64url")}.`,
    garbage: "not.a.token"
  };
  for (const [name, t] of Object.entries(bad)) { const r = await call("/api/farms", { token: t }); assert.equal(r.status, 401, name); }
  const expired = await call("/api/farms", { token: bad.expired }); assert.equal((await expired.json()).code, "TOKEN_EXPIRED");
});

test("valid token works; revoked (logout) and disabled accounts are rejected", async () => {
  reset(); const t = tokenFor(USERS.a);
  assert.equal((await call("/api/auth/me", { token: t })).status, 200);
  USERS.a.token_version = 1; assert.equal((await call("/api/auth/me", { token: t })).status, 401); USERS.a.token_version = 0;
  USERS.a.is_active = false; assert.equal((await call("/api/auth/me", { token: t })).status, 401); USERS.a.is_active = true;
});

test("the farmer is taken from the token, never from the request (email/userId in query or body ignored)", async () => {
  reset();
  const r = await call("/api/farms?email=victim@example.com&userId=" + USERS.b.id, { token: tokenFor(USERS.a) });
  assert.equal(r.status, 200);
  const q = log.find((l) => /FROM farms f JOIN fields/.test(l.sql));
  assert.match(q.sql, /f\.user_id = \$1/); assert.deepEqual(q.params, [USERS.a.id]);
  reset();
  await call("/api/readings?fieldId=33333333-3333-4333-8333-333333333333", { token: tokenFor(USERS.a) });
  const rq = log.find((l) => /FROM sensor_readings sr/.test(l.sql)); assert.match(rq.sql, /f\.user_id = \$1/); assert.equal(rq.params[0], USERS.a.id);
});

test("another farmer's field cannot be read, written or deleted (ownership query returns nothing -> 404)", async () => {
  reset(); const t = tokenFor(USERS.a); const fid = "44444444-4444-4444-8444-444444444444";
  assert.equal((await call(`/api/weather?fieldId=${fid}`, { token: t })).status, 404);
  assert.equal((await call(`/api/readings/history?fieldId=${fid}&period=30d`, { token: t })).status, 404);
  assert.equal((await call(`/api/readings`, { method: "POST", token: t, body: { fieldId: fid, soilMoisture: 30 } })).status, 404);
  assert.equal((await call(`/api/farms/${fid}`, { method: "DELETE", token: t })).status, 404);
  assert.equal((await call(`/api/farms/fields/${fid}`, { method: "PUT", token: t, body: { fieldName: "x" } })).status, 404);
  for (const l of log.filter((x) => /fields fld JOIN farms f|DELETE FROM fields|FOR UPDATE OF fld/.test(x.sql))) assert.ok(l.params.includes(USERS.a.id), l.sql.slice(0, 60));
  assert.ok(!log.some((l) => /INSERT INTO sensor_readings/.test(l.sql)), "nothing may be inserted for a field the user does not own");
});

const FIELD = { fieldId: "55555555-5555-4555-8555-555555555555", fieldName: "North", area: 2, areaUnit: "acre", crop: "cotton", soilType: "loam", growthStage: "mid", irrigationMethod: "drip",
  pumpFlowRate: 100, pumpFlowUnit: "L/min", sensorId: "SOIL-001", sensorStatus: "active", farmId: "66666666-6666-4666-8666-666666666666", farmName: "F", location: "X", latitude: 17.4, longitude: 78.4 };
const ownedField = (s, p) => (/fields fld JOIN farms f/.test(s) && /f\.user_id = \$2/.test(s) ? { rows: [FIELD], rowCount: 1 } : null);

test("invalid readings are rejected by the BACKEND and nothing is saved", async () => {
  for (const body of [{ soilMoisture: 140 }, { soilMoisture: "abc" }, {}, { soilMoisture: 30, humidity: 120 }, { soilMoisture: 30, airTemperature: 300 }, { soilMoisture: 30, timestamp: "2099-01-01" }]) {
    reset(); handler = ownedField;
    const r = await call("/api/readings", { method: "POST", token: tokenFor(USERS.a), body: { fieldId: FIELD.fieldId, ...body } });
    assert.equal(r.status, 422, JSON.stringify(body)); assert.ok((await r.json()).details.length >= 1);
    assert.ok(!log.some((l) => /INSERT INTO sensor_readings/.test(l.sql)), JSON.stringify(body));
  }
});

test("a sensor ID that is not the field's registered sensor is rejected; inactive sensors too", async () => {
  reset(); handler = ownedField;
  let r = await call("/api/readings", { method: "POST", token: tokenFor(USERS.a), body: { fieldId: FIELD.fieldId, sensorId: "OTHER-9", soilMoisture: 30 } });
  assert.equal(r.status, 409); assert.ok(!log.some((l) => /INSERT INTO sensor_readings/.test(l.sql)));
  reset(); handler = (s, p) => (ownedField(s, p) ? { rows: [{ ...FIELD, sensorStatus: "inactive" }], rowCount: 1 } : null);
  r = await call("/api/readings", { method: "POST", token: tokenFor(USERS.a), body: { fieldId: FIELD.fieldId, soilMoisture: 30 } });
  assert.equal(r.status, 409); assert.match((await r.json()).error, /inactive/);
});

test("a valid manual reading is stored with normalised units, then a NEW schedule is generated and stored", async () => {
  reset(); const rid = "77777777-7777-4777-8777-777777777777";
  handler = (s, p) => {
    if (ownedField(s, p)) return { rows: [FIELD], rowCount: 1 };
    if (/SELECT 1 FROM sensor_readings WHERE field_id/.test(s)) return { rows: [], rowCount: 0 };
    if (/INSERT INTO sensor_readings/.test(s)) return { rows: [{ id: rid }], rowCount: 1 };
    if (/FROM sensor_readings sr JOIN fields fld ON fld.id = sr.field_id WHERE sr.id/.test(s)) return { rows: [{ id: rid, fieldId: FIELD.fieldId, fieldName: "North", crop: "cotton", sensorId: "SOIL-001", soilMoisture: "17.0", soilTemperature: null, airTemperature: "40.0", humidity: null, waterLevel: null, rainfall: "25.4", batteryLevel: null, normalizedStatus: "LOW", source: "manual", recordedAt: new Date().toISOString() }], rowCount: 1 };
    if (/INSERT INTO irrigation_schedules/.test(s)) return { rows: [{ id: "sched1", createdAt: new Date().toISOString(), farmerStatus: "recommended" }], rowCount: 1 };
    return null;
  };
  const r = await call("/api/readings", { method: "POST", token: tokenFor(USERS.a), body: { fieldId: FIELD.fieldId, soilMoisture: 17, airTemperature: 104, tempUnit: "F", rainfall: 1, rainUnit: "in" } });
  assert.equal(r.status, 201); const j = await r.json();
  const ins = log.find((l) => /INSERT INTO sensor_readings/.test(l.sql));
  assert.equal(ins.params[0], FIELD.fieldId); assert.equal(ins.params[4], 40); assert.equal(ins.params[7], 25.4); assert.equal(ins.params[13], "manual");
  assert.ok(log.some((l) => /INSERT INTO irrigation_schedules/.test(l.sql)), "new schedule stored");
  assert.ok(j.schedule && j.schedule.reasons.length, "schedule returned"); assert.equal(j.schedule.weatherSource, "unavailable"); // no API key in test -> honest 'unavailable'
  assert.equal(j.schedule.mlCrossCheck.status, "unavailable");
});

test("REST ingestion: no credentials / wrong key are rejected; correct device key stores as iot_gateway_rest", async () => {
  reset(); let r = await call("/api/sensors/ingest", { method: "POST", body: { sensorId: "SOIL-001", soilMoisture: 30 } });
  assert.equal(r.status, 401); assert.ok(!log.some((l) => /INSERT INTO sensor_readings/.test(l.sql)));
  const { hashKey } = await import("../src/middleware/auth.js");
  const goodKey = "ags_" + "ab".repeat(24);
  const lookup = (s) => (/UPPER\(fld\.sensor_id\) = UPPER/.test(s) ? { rows: [{ id: FIELD.fieldId, ingest_key_hash: hashKey(goodKey), user_id: USERS.a.id }], rowCount: 1 } : null);
  reset(); handler = lookup;
  r = await call("/api/sensors/ingest", { method: "POST", headers: { "X-Sensor-Key": "ags_wrong" }, body: { sensorId: "SOIL-001", soilMoisture: 30 } });
  assert.equal(r.status, 401);
  reset(); const rid = "88888888-8888-4888-8888-888888888888";
  handler = (s, p) => lookup(s) || ownedField(s, p) || (/SELECT 1 FROM sensor_readings/.test(s) ? { rows: [], rowCount: 0 } : /INSERT INTO sensor_readings/.test(s) ? { rows: [{ id: rid }], rowCount: 1 }
    : /sr\.id = \$1/.test(s) ? { rows: [{ id: rid, fieldId: FIELD.fieldId, fieldName: "North", crop: "cotton", sensorId: "SOIL-001", soilMoisture: "30", recordedAt: new Date().toISOString(), source: "iot_gateway_rest" }], rowCount: 1 }
    : /INSERT INTO irrigation_schedules/.test(s) ? { rows: [{ id: "s", createdAt: new Date().toISOString(), farmerStatus: "recommended" }], rowCount: 1 } : null);
  r = await call("/api/sensors/ingest", { method: "POST", headers: { "X-Sensor-Key": goodKey }, body: { sensor_id: "soil-001", soil_moisture: 30 } });
  assert.equal(r.status, 201); assert.equal(log.find((l) => /INSERT INTO sensor_readings/.test(l.sql)).params[13], "iot_gateway_rest");
  reset(); handler = lookup; // key is valid only for ITS sensor: a different sensor id finds no row -> 401
  handler = (s) => (/UPPER\(fld\.sensor_id\)/.test(s) ? { rows: [], rowCount: 0 } : null);
  r = await call("/api/sensors/ingest", { method: "POST", headers: { "X-Sensor-Key": goodKey }, body: { sensorId: "SOIL-999", soilMoisture: 30 } }); assert.equal(r.status, 401);
});

test("auth: registration rules, duplicate email, login, bcrypt, token claims, logout revocation", async () => {
  reset(); let r = await call("/api/auth/register", { method: "POST", body: { name: "N", email: "n@example.com", password: "short" } }); assert.equal(r.status, 400);
  r = await call("/api/auth/register", { method: "POST", body: { name: "N", email: "n@example.com", password: "allletters" } }); assert.equal(r.status, 400);
  reset(); handler = (s) => (/SELECT id FROM users WHERE LOWER\(email\)|SELECT id FROM users WHERE email/i.test(s) ? { rows: [{ id: "x" }], rowCount: 1 } : null);
  r = await call("/api/auth/register", { method: "POST", body: { name: "N", email: "asha@example.com", mobile: "9876543210", password: "Passw0rdX" } }); assert.equal(r.status, 409);
  reset(); handler = (s, p) => {
    if (/password_hash/.test(s) && /FROM users/.test(s) && /email/i.test(s) && !/INSERT/.test(s)) return { rows: [{ ...USERS.a, password_hash: hash }], rowCount: 1 };
    return null;
  };
  r = await call("/api/auth/login", { method: "POST", body: { email: "asha@example.com", password: "wrong" } }); assert.equal(r.status, 401);
  r = await call("/api/auth/login", { method: "POST", body: { email: "asha@example.com", password: "Passw0rdX", remember: true } }); assert.equal(r.status, 200);
  const j = await r.json(); const c = jwt.verify(j.token, process.env.JWT_SECRET, { algorithms: ["HS256"], issuer: JWT_ISSUER, audience: JWT_AUDIENCE });
  assert.equal(c.sub, USERS.a.id); assert.ok(c.exp - c.iat >= 6 * 86400, "remember-me lasts about 7 days"); assert.ok(!("password" in j.user) && !("password_hash" in j.user));
  const short = jwt.decode((await (await call("/api/auth/login", { method: "POST", body: { email: "asha@example.com", password: "Passw0rdX" } })).json()).token); assert.equal(short.exp - short.iat, 8 * 3600);
  reset(); const t = tokenFor(USERS.a); await call("/api/auth/logout", { method: "POST", token: t });
  assert.ok(log.some((l) => /UPDATE users SET token_version = token_version \+ 1/.test(l.sql)));
});

test("model training/administration is admin-only; ML outage reports honestly", async () => {
  reset(); let r = await call("/api/ml/train", { method: "POST", token: tokenFor(USERS.a), body: {} }); assert.equal(r.status, 403);
  r = await call("/api/ml/train", { method: "POST", token: tokenFor(USERS.b), body: {} }); assert.equal(r.status, 503); assert.equal((await r.json()).available, false);
  r = await call("/api/ml/model/info", { token: tokenFor(USERS.a) }); assert.equal(r.status, 503);
});

test("CORS only allows the configured frontend origin; security headers present", async () => {
  let r = await call("/api/health", { headers: { Origin: "http://evil.example" } }); assert.equal(r.headers.get("access-control-allow-origin"), null);
  r = await call("/api/health", { headers: { Origin: "http://localhost:3000" } }); assert.equal(r.headers.get("access-control-allow-origin"), "http://localhost:3000");
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
});

test("history: only 24h/7d/30d accepted; query is scoped to the field and uses real timestamps", async () => {
  reset(); handler = ownedField;
  assert.equal((await call(`/api/readings/history?fieldId=${FIELD.fieldId}&period=1y`, { token: tokenFor(USERS.a) })).status, 400);
  for (const [period, unit, ms] of [["24h", "hour", 24 * 3600e3], ["30d", "day", 30 * 86400e3]]) {
    reset(); handler = (s, p) => ownedField(s, p) || (/date_trunc/.test(s) ? { rows: [], rowCount: 0 } : /COUNT\(\*\)::int AS n, MIN/.test(s) ? { rows: [{ n: 0, first: null, last: null }], rowCount: 1 } : null);
    const r = await call(`/api/readings/history?fieldId=${FIELD.fieldId}&period=${period}`, { token: tokenFor(USERS.a) }); assert.equal(r.status, 200);
    const j = await r.json(); assert.equal(j.bucket, unit === "hour" ? "hourly" : "daily"); assert.equal(j.stats.totalReadings, 0); assert.deepEqual(j.points, []); assert.deepEqual(j.history, []);
    const agg = log.find((l) => /date_trunc/.test(l.sql)); assert.equal(agg.params[0], FIELD.fieldId); assert.equal(agg.params[3], unit);
    const span = new Date(agg.params[2]) - new Date(agg.params[1]); assert.ok(Math.abs(span - ms) < 5000, `${period} window ${span}`);
  }
});
