import test, { afterEach } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";
import pool from "../src/services/db.js";
import { providerStatus, sendEmail, sendPush, updateEmailSubmission } from "../src/services/notificationService.js";
import { buildAlertEmail, buildAlertPush } from "../src/services/notificationTemplates.js";
import { acknowledgePushDisplay, getNotificationSettings, processSendgridEvent, sendgridWebhook, subscribePush, testNotifications, twilioStatusCallback, unsubscribePush, updateNotificationSettings } from "../src/controllers/notificationController.js";
import { createHmac, generateKeyPairSync, sign as signBytes } from "node:crypto";
import { evaluateAndDispatchAlerts } from "../src/controllers/alertsController.js";

const providerKeys = [
  "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT",
  "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "TWILIO_STATUS_CALLBACK_URL",
  "SENDGRID_API_KEY", "SENDGRID_FROM_EMAIL", "SENDGRID_FROM_NAME", "SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY", "SUPERVISOR_EMAILS"
];
const originalEnv = Object.fromEntries(providerKeys.map((key) => [key, process.env[key]]));
const originalQuery = pool.query;
const originalFetch = globalThis.fetch;

function configure(env) {
  for (const key of providerKeys) {
    if (env[key]) process.env[key] = env[key];
    else delete process.env[key];
  }
}

afterEach(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  pool.query = originalQuery;
  globalThis.fetch = originalFetch;
});

test("notification providers report missing configuration without sending requests", async () => {
  configure({});
  globalThis.fetch = async () => { throw new Error("Unexpected network request"); };

  assert.deepEqual(providerStatus(), { push: false, sms: false, email: false, supervisorEmailConfigured: false });
  assert.equal((await sendEmail("farmer-id", "Test subject", "Test message")).status, "awaiting_credentials");
});

test("notification channel tests send only the selected channel and record the provider result", async () => {
  configure({});
  const writes = [];
  pool.query = async (sql, params) => {
    writes.push({ sql, params });
    return { rows: [], rowCount: 1 };
  };
  let payload;

  await testNotifications(
    { user: { id: "farmer-id" } },
    { json(value) { payload = value; return this; } }
  );

  assert.equal(payload.results.length, 1);
  assert.equal(payload.results[0].channel, "push");
  assert.equal(payload.results[0].status, "awaiting_credentials");
  assert.deepEqual(payload.providers, { push: false, email: false, sms: false });
  assert.equal(writes.length, 2);
  assert.match(writes[1].sql, /INSERT INTO notification_delivery_log/);
  assert.match(writes[1].sql, /VALUES \(\$1, 'push'/);


});

test("notification settings validate the email destination and persist only active channels", async () => {
  configure({});
  let writes = 0;
  pool.query = async () => { writes += 1; return { rows: [], rowCount: 1 }; };
  const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
  const invalid = response();
  await updateNotificationSettings({ user: { id: "farmer-id" }, body: { emailEnabled: true, emailAddress: "bad" } }, invalid);
  assert.equal(invalid.statusCode, 400);
  assert.equal(writes, 0);

  configure({ SENDGRID_API_KEY: "test-sendgrid-key", SENDGRID_FROM_EMAIL: "alerts@example.test" });
  let saved;
  pool.query = async (sql, params) => { saved = { sql, params }; return { rows: [], rowCount: 1 }; };
  const responseOk = response();
  await updateNotificationSettings({ user: { id: "farmer-id" }, body: { emailEnabled: true, criticalOnly: true, emailAddress: "farmer@example.test" } }, responseOk);
  assert.equal(responseOk.body.preferences.emailEnabled, true);
  assert.deepEqual(responseOk.body.preferences, { pushEnabled: false, emailEnabled: true, smsEnabled: false, criticalOnly: true });
  assert.deepEqual(responseOk.body.contacts, { emailAddress: "farmer@example.test", smsNumber: "" });
  assert.deepEqual(saved.params, ["farmer-id", false, true, false, true, "farmer@example.test", ""]);
  assert.match(saved.sql, /sms_enabled/);
});

test("settings restore only enabled notification channels and do not expose secrets", async () => {
  configure({});
  pool.query = async (sql) => {
    if (sql.startsWith("SELECT push_enabled")) return { rows: [{ pushEnabled: true, emailEnabled: true, criticalOnly: true, emailAddress: "farmer@example.test" }] };
    if (sql.startsWith("SELECT endpoint")) return { rows: [], rowCount: 0 };
    if (sql.includes("notification_delivery_log")) return { rows: [], rowCount: 0 };
    throw new Error(`Unexpected query: ${sql}`);
  };
  let payload;
  await getNotificationSettings({ user: { id: "farmer-id" } }, { json(value) { payload = value; return this; } });
  assert.deepEqual(payload.preferences, { pushEnabled: false, emailEnabled: false, smsEnabled: false, criticalOnly: true });
  assert.deepEqual(payload.providers, { push: false, email: false, sms: false });
  assert.equal(JSON.stringify(payload).includes("API_KEY"), false);
});

test("push subscription validates, persists and confirms the authenticated user's endpoint; unsubscribe is device-scoped", async () => {
  const endpoint = "https://push.example.test/subscription/device-a";
  const writes = [];
  pool.query = async (sql, params) => {
    writes.push({ sql, params });
    if (sql.startsWith("SELECT endpoint FROM push_subscriptions")) return { rows: [{ endpoint }], rowCount: 1 };
    if (sql.startsWith("SELECT 1 FROM push_subscriptions")) return { rows: [{ exists: true }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  };
  const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

  const invalid = response();
  await subscribePush({ user: { id: "farmer-a" }, body: { subscription: { endpoint: "http://invalid", keys: {} } } }, invalid);
  assert.equal(invalid.statusCode, 400);
  assert.equal(writes.length, 0);

  const subscribed = response();
  await subscribePush({ user: { id: "farmer-a" }, body: { subscription: { endpoint, keys: { p256dh: "public-key", auth: "auth-key" } } } }, subscribed);
  assert.equal(subscribed.statusCode, 201);
  assert.deepEqual(subscribed.body, { subscribed: true, endpoint });
  assert.equal(writes[0].params[0], "farmer-a");
  assert.match(writes[2].sql, /user_id = \$1 AND endpoint = \$2/);

  writes.length = 0;
  const unsubscribed = response();
  await unsubscribePush({ user: { id: "farmer-a" }, body: { endpoint } }, unsubscribed);
  assert.deepEqual(unsubscribed.body, { subscribed: false, pushEnabled: true });
  assert.match(writes[0].sql, /DELETE FROM push_subscriptions WHERE user_id = \$1 AND endpoint = \$2/);
  assert.deepEqual(writes[0].params, ["farmer-a", endpoint]);
  assert.deepEqual(writes[2].params, ["farmer-a", true]);
});


test("push service sends to a saved subscription and reports provider acceptance", async () => {
  configure({ VAPID_PUBLIC_KEY: "mock-public-key", VAPID_PRIVATE_KEY: "mock-private-key", VAPID_SUBJECT: "mailto:test@example.test" });
  const subscription = { endpoint: "https://push.example.test/device", p256dh: "p256dh-test", auth: "auth-test" };
  pool.query = async (sql, params) => {
    if (sql.includes("FROM push_subscriptions")) {
      assert.deepEqual(params, ["farmer-id"]);
      return { rows: [subscription], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO notification_delivery_log")) return { rows: [{ id: "77777777-7777-4777-8777-777777777777" }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  };
  let sent;
  const webpushClient = { setVapidDetails() {}, async sendNotification(...args) { sent = args; return { statusCode: 201 }; } };
  const result = await sendPush("farmer-id", { title: "Mock alert", body: "No browser was contacted." }, { webpushClient });
  assert.equal(result.status, "push_service_accepted");
  assert.deepEqual(sent[0], { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } });
  assert.equal(JSON.parse(sent[1]).title, "Mock alert");
  assert.equal(JSON.parse(sent[1]).data.deliveryId, "77777777-7777-4777-8777-777777777777");
});

test("push service removes expired endpoints after a mocked 410 response", async () => {
  configure({ VAPID_PUBLIC_KEY: "mock-public-key", VAPID_PRIVATE_KEY: "mock-private-key", VAPID_SUBJECT: "mailto:test@example.test" });
  const calls = [];
  pool.query = async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes("SELECT endpoint")) return { rows: [{ endpoint: "https://push.example.test/expired", p256dh: "p", auth: "a" }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  };
  const webpushClient = { setVapidDetails() {}, async sendNotification() { const error = new Error("expired"); error.statusCode = 410; throw error; } };
  const result = await sendPush("farmer-id", { title: "Mock alert" }, { webpushClient });
  assert.equal(result.status, "expired_subscription");
  assert.ok(calls.some((call) => /DELETE FROM push_subscriptions/.test(call.sql)));
  assert.ok(calls.some((call) => call.params[0] === "https://push.example.test/expired"));
});

test("push worker displays push events and opens the supplied AgriSense page", async () => {
  const script = readFileSync(new URL("../../public/push/sw.js", import.meta.url), "utf8");
  const listeners = {};
  let displayed;
  let opened;
  const self = {
    location: { origin: "https://agrisense.test" },
    registration: {
      showNotification: async (title, options) => { displayed = { title, options }; },
      pushManager: { getSubscription: async () => ({ endpoint: "https://push.example.test/subscription" }) }
    },
    clients: { matchAll: async () => [], openWindow: async (url) => { opened = url; } },
    addEventListener: (name, callback) => { listeners[name] = callback; }
  };
  const receipts = [];
  vm.runInNewContext(script, { self, URL, setTimeout, console, fetch: async (url, options) => {
    receipts.push({ url: String(url), body: JSON.parse(options.body) });
    return receipts.length === 1 ? { ok: false, status: 503 } : { ok: true, status: 200 };
  } });
  let pushComplete;
  listeners.push({ data: { json: () => ({ title: "Dry field", body: "Check irrigation", url: "/dashboard?view=alerts", data: { deliveryId: "77777777-7777-4777-8777-777777777777" } }) }, waitUntil: (promise) => { pushComplete = promise; } });
  await pushComplete;
  assert.equal(displayed.title, "Dry field");
  assert.equal(displayed.options.body, "Check irrigation");
  assert.equal(displayed.options.data.url, "/dashboard?view=alerts");
  assert.equal(receipts.length, 2, "a transient acknowledgement failure is retried");
  assert.equal(receipts[0].body.outcome, "displayed");
  assert.equal(receipts[0].body.deliveryId, "77777777-7777-4777-8777-777777777777");
  assert.match(receipts[0].url, /\/api\/alerts\/notifications\/push\/ack/);
  let clickComplete;
  listeners.notificationclick({ notification: { data: displayed.options.data, close() {} }, waitUntil: (promise) => { clickComplete = promise; } });
  await clickComplete;
  assert.equal(opened, "https://agrisense.test/dashboard?view=alerts");
});

test("push acknowledgement updates the matching delivery and accepts a safe retry", async () => {
  const calls = [];
  let retry = false;
  pool.query = async (sql, params) => {
    calls.push({ sql, params });
    if (sql.startsWith("UPDATE notification_delivery_log")) return { rows: [], rowCount: retry ? 0 : 1 };
    if (sql.startsWith("SELECT log.status")) return { rows: retry ? [{ status: "delivered" }] : [], rowCount: retry ? 1 : 0 };
    return { rows: [], rowCount: 0 };
  };
  const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
  const request = { body: { deliveryId: "77777777-7777-4777-8777-777777777777", endpoint: "https://push.example.test/device", outcome: "displayed" } };
  const first = response();
  await acknowledgePushDisplay(request, first);
  assert.deepEqual(first.body, { acknowledged: true, status: "delivered" });
  assert.match(calls[0].sql, /log\.status IN \('processing', 'push_service_accepted'\)/);
  assert.match(calls[0].sql, /sub\.endpoint = \$4/);
  assert.deepEqual(calls[0].params, ["delivered", "The browser service worker created the notification.", request.body.deliveryId, request.body.endpoint]);

  retry = true;
  const replay = response();
  await acknowledgePushDisplay(request, replay);
  assert.deepEqual(replay.body, { acknowledged: true, status: "delivered", duplicate: true });
});

test("push acknowledgement rejects malformed receipts and unmatched subscriptions", async () => {
  const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
  const invalid = response();
  await acknowledgePushDisplay({ body: { deliveryId: "bad", endpoint: "https://push.example.test/device", outcome: "displayed" } }, invalid);
  assert.equal(invalid.statusCode, 400);

  pool.query = async (sql) => sql.startsWith("UPDATE notification_delivery_log")
    ? { rows: [], rowCount: 0 }
    : { rows: [], rowCount: 0 };
  const missing = response();
  await acknowledgePushDisplay({ body: { deliveryId: "77777777-7777-4777-8777-777777777777", endpoint: "https://push.example.test/other-device", outcome: "displayed" } }, missing);
  assert.equal(missing.statusCode, 404);
});

test("SendGrid email request is formed correctly through a mocked fetch", async () => {
  configure({
    SENDGRID_API_KEY: "test-sendgrid-key",
    SENDGRID_FROM_EMAIL: "alerts@example.test",
    SENDGRID_FROM_NAME: "AgriSense Test"
  });
  pool.query = async (_query, params) => {
    assert.deepEqual(params, ["farmer-id"]);
    return { rows: [{ email: "farmer@example.test", name: "Test Farmer" }] };
  };
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return { ok: true, status: 202, headers: { get: (name) => name === "x-message-id" ? "sg-message-123" : null } };
  };

  const result = await sendEmail("farmer-id", "Test alert", "Test email body", "", { html: "<p>Test HTML body</p>", deliveryId: "77777777-7777-4777-8777-777777777777" });
  const body = JSON.parse(request.options.body);

  assert.equal(result.status, "accepted_by_provider");
  assert.equal(result.providerStatusCode, 202);
  assert.equal(request.url, "https://api.sendgrid.com/v3/mail/send");
  assert.equal(request.options.headers.Authorization, "Bearer test-sendgrid-key");
  assert.deepEqual(body.personalizations[0].to[0], { email: "farmer@example.test", name: "Test Farmer" });
  assert.deepEqual(body.personalizations[0].custom_args, { agrisense_delivery_id: "77777777-7777-4777-8777-777777777777" });
  assert.deepEqual(body.from, { email: "alerts@example.test", name: "AgriSense Test" });
  assert.equal(body.subject, "Test alert");
  assert.equal(body.content[0].value, "Test email body");
  assert.deepEqual(body.content[1], { type: "text/html", value: "<p>Test HTML body</p>" });
});

test("eligible critical alerts create a delivery row before sending and correlate the SendGrid webhook", async () => {
  configure({ SENDGRID_API_KEY: "test-sendgrid-key", SENDGRID_FROM_EMAIL: "alerts@example.test" });
  const recent = new Date().toISOString();
  const fields = [
    { fieldId: "field-critical", fieldName: "Critical", crop: "cotton", soilType: "loam", growthStage: "mid", irrigationMethod: "drip", sensorId: "S-1", sensorStatus: "active", soilMoisture: 5, recordedAt: recent, waterLevel: 70, batteryLevel: 80 },
    { fieldId: "field-healthy", fieldName: "Healthy", crop: "cotton", soilType: "loam", growthStage: "mid", irrigationMethod: "drip", sensorId: "S-2", sensorStatus: "active", soilMoisture: 60, recordedAt: recent, waterLevel: 70, batteryLevel: 80 }
  ];
  const writes = [];
  const checks = [];
  pool.query = async (sql, params) => {
    if (sql.includes("FROM fields fld")) return { rows: fields, rowCount: fields.length };
    if (sql.includes("FROM notification_preferences")) return { rows: [{ pushEnabled: false, emailEnabled: true, criticalOnly: true, emailAddress: "farmer@example.test" }], rowCount: 1 };
    if (sql.includes("SELECT 1 FROM notification_delivery_log")) { checks.push(params); return { rows: [], rowCount: 0 }; }
    if (sql.includes("INSERT INTO notification_delivery_log")) { writes.push({ sql, params }); return { rows: [{ id: "77777777-7777-4777-8777-777777777777" }], rowCount: 1 }; }
    if (sql.startsWith("UPDATE notification_delivery_log")) { writes.push({ update: true, params }); return { rows: [], rowCount: 1 }; }
    throw new Error(`Unexpected SQL in dispatch test: ${sql}`);
  };
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 202, headers: { get: (name) => name === "x-message-id" ? "sg-alert-123" : null } };
  };

  const result = await evaluateAndDispatchAlerts("farmer-id");
  assert.ok(result.evaluated >= 1);
  assert.equal(result.dispatched, 1);
  assert.deepEqual(calls.map((call) => call.url), ["https://api.sendgrid.com/v3/mail/send"]);
  assert.match(writes[0].sql, /'pending','Submitting email to SendGrid\.'/);
  assert.equal(writes[0].params[0], "farmer-id");
  assert.deepEqual(JSON.parse(calls[0].options.body).personalizations[0].custom_args, { agrisense_delivery_id: "77777777-7777-4777-8777-777777777777" });
  assert.equal(writes[1].update, true);
  assert.equal(writes[1].params[0], "accepted_by_provider");
  assert.equal(checks.length, 1);

  pool.query = async (sql) => {
    if (sql.includes("FROM fields fld")) return { rows: fields, rowCount: fields.length };
    if (sql.includes("FROM notification_preferences")) return { rows: [{ pushEnabled: false, emailEnabled: true, criticalOnly: true, emailAddress: "farmer@example.test" }], rowCount: 1 };
    if (sql.includes("SELECT 1 FROM notification_delivery_log")) return { rows: [{ exists: true }], rowCount: 1 };
    throw new Error("Duplicate delivery unexpectedly wrote a log");
  };
  const duplicate = await evaluateAndDispatchAlerts("farmer-id");
  assert.equal(duplicate.dispatched, 0);
  assert.equal(calls.length, 1);
});

test("notification content keeps real reading and alert times separate, includes field details, and escapes email HTML", () => {
  const alert = {
    id: "moist_crit_field-1", fieldId: "field-1", farmName: "Farm <North>", fieldName: "Field & One", crop: "cotton",
    title: "Crop is very dry: Field & One", message: "Soil moisture is 12%. Check irrigation.", type: "danger", severity: "critical",
    soilMoisture: 12, thresholdValue: 18, thresholdLabel: "Low threshold", recordedAt: "2026-12-13T03:00:00.000Z",
    createdAt: "2026-12-13T03:15:00.000Z", action: "irrigate_now"
  };
  const email = buildAlertEmail(alert);
  const push = buildAlertPush(alert);
  assert.match(email.subject, /AgriSense/);
  assert.match(email.text, /Farm: Farm <North>/);
  assert.match(email.text, /Sensor reading time:/);
  assert.match(email.text, /Alert generated:/);
  assert.match(email.html, /Farm &amp;lt;North&amp;gt;|Farm &lt;North&gt;/);
  assert.match(email.html, /text|AgriSense Smart Irrigation/);
  assert.match(push.title, /^AgriSense/);
  assert.equal(push.data.fieldId, "field-1");
  assert.equal(push.data.alertId, "moist_crit_field-1");
  assert.match(push.url, /view=alerts/);
  assert.match(push.url, /fieldId=field-1/);
});

test("SendGrid events map to delivery states and associate provider message IDs", async () => {
  const updates = [];
  pool.query = async (sql, params) => { updates.push({ sql, params }); return { rows: [], rowCount: 1 }; };
  for (const [event, expected] of [["processed", "accepted_by_provider"], ["delivered", "delivered"], ["deferred", "deferred"], ["bounce", "bounced"], ["dropped", "dropped"], ["spamreport", "spam_report"]]) {
    await processSendgridEvent({ event, sg_message_id: "sg-id.filter001", email: "farmer@example.test", custom_args: { agrisense_delivery_id: "77777777-7777-4777-8777-777777777777" }, reason: "mock" });
    assert.equal(updates.at(-1).params[0], expected);
    assert.equal(updates.at(-1).params[2], "77777777-7777-4777-8777-777777777777");
    assert.equal(updates.at(-1).params[4], "sg-id.filter001");
    assert.match(updates.at(-1).sql, /id = \$3::uuid/);
    assert.match(updates.at(-1).sql, /status = 'delivered' AND \$1 = 'spam_report'/);
  }
});

test("SendGrid event without delivery or provider message ID cannot guess a user's latest row", async () => {
  const calls = [];
  pool.query = async (sql, params) => {
    calls.push({ sql, params });
    return { rows: [], rowCount: 1 };
  };
  await processSendgridEvent({ event: "delivered", email: "farmer@example.test" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params[0], "delivered");
  assert.equal(calls[0].params[2], null);
  assert.equal(calls[0].params[4], null);
  assert.match(calls[0].sql, /provider_message_id = \$5/);
});

test("SendGrid Accepted submission cannot overwrite a delivery webhook that won the race", async () => {
  let sql;
  let params;
  pool.query = async (query, values) => { sql = query; params = values; return { rows: [], rowCount: 1 }; };
  await updateEmailSubmission("77777777-7777-4777-8777-777777777777", { status: "accepted_by_provider", providerMessage: "HTTP 202", providerMessageId: "sg-msg" });
  assert.match(sql, /WHEN status IN \('deferred','delivered','bounced','dropped','spam_report','failed'\) THEN status/);
  assert.deepEqual(params, ["accepted_by_provider", "HTTP 202", "sg-msg", "77777777-7777-4777-8777-777777777777"]);
});

test("SendGrid webhook requires and verifies the signed raw event payload", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  process.env.SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const rawBody = Buffer.from(JSON.stringify([{ event: "delivered", sg_message_id: "sg-signed.filter001" }]));
  const timestamp = "1797270000";
  const signature = signBytes("sha256", Buffer.concat([Buffer.from(timestamp), rawBody]), privateKey).toString("base64");
  let responseCode = 200;
  let body;
  pool.query = async () => ({ rows: [], rowCount: 1 });
  const res = { status(code) { responseCode = code; return this; }, json(value) { body = value; return this; } };
  await sendgridWebhook({ headers: { "x-twilio-email-event-webhook-signature": signature, "x-twilio-email-event-webhook-timestamp": timestamp }, rawBody, body: JSON.parse(rawBody.toString()) }, res);
  assert.equal(responseCode, 200);
  assert.deepEqual(body, { received: 1 });

  responseCode = 200;
  await sendgridWebhook({ headers: { "x-twilio-email-event-webhook-signature": "invalid", "x-twilio-email-event-webhook-timestamp": timestamp }, rawBody, body: JSON.parse(rawBody.toString()) }, res);
  assert.equal(responseCode, 401);
});
