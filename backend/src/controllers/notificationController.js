import pool from "../services/db.js";
import {
  providerStatus,
  sendEmail,
  sendPush,
  sendSms,
  updateEmailSubmission
} from "../services/notificationService.js";
import { createHmac, createPublicKey, timingSafeEqual, verify as verifySignature } from "node:crypto";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CHANNELS = new Set(["push", "email", "sms"]);
const PROVIDER_KEYS = ["push", "email", "sms"];

function publicProviderStatus() {
  const status = providerStatus();
  return Object.fromEntries(PROVIDER_KEYS.map((channel) => [channel, status[channel]]));
}

/** Persist the provider message id alongside the delivery log row. */
async function logDelivery(userId, channel, status, providerMessage, providerMessageId = null, alertKey = null, details = {}) {
  const saved = await pool.query(
    `INSERT INTO notification_delivery_log
       (user_id, channel, status, provider_message, provider_message_id, alert_key, notification_type, message_text, recipient)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [userId, channel, status, providerMessage || null, providerMessageId, alertKey || null,
      details.type || "test", details.message || null, details.recipient || null]
  );
  return saved.rows[0]?.id || null;
}

const activeTests = new Set();

export async function getNotificationSettings(req, res) {
  const result = await pool.query(
    `SELECT push_enabled AS "pushEnabled", email_enabled AS "emailEnabled", sms_enabled AS "smsEnabled",
            sms_number AS "smsNumber",
            critical_only AS "criticalOnly", email_address AS "emailAddress"
       FROM notification_preferences WHERE user_id = $1`,
    [req.user.id]
  ).catch(() => ({ rows: [] }));
  const saved = result.rows[0] || {};
  const providers = publicProviderStatus();

  // Real push subscription status from the backend table, never inferred from provider config alone.
  let pushSubscribed = false;
  let pushSubscriptionEndpoint = null;
  let pushSubscriptionEndpoints = [];
  try {
    const subResult = await pool.query(
      "SELECT endpoint FROM push_subscriptions WHERE user_id = $1 ORDER BY updated_at DESC",
      [req.user.id]
    );
    pushSubscriptionEndpoints = (subResult.rows || []).map((row) => row.endpoint).filter(Boolean);
    pushSubscriptionEndpoint = pushSubscriptionEndpoints[0] || null;
    pushSubscribed = pushSubscriptionEndpoints.length > 0;
  } catch { pushSubscribed = false; }

  // Latest delivery result per channel (truthful status, not provider acceptance alone).
  let latestDelivery = {};
  try {
    const dl = await pool.query(
      `SELECT channel, status, provider_message, provider_message_id, delivered_at, created_at
       FROM notification_delivery_log
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [req.user.id]
    );
    for (const row of (dl.rows || [])) {
      if (!(row.channel in latestDelivery)) latestDelivery[row.channel] = row;
    }
  } catch { latestDelivery = {}; }

  res.json({
    preferences: {
      pushEnabled: Boolean(saved.pushEnabled && providers.push && pushSubscribed),
      emailEnabled: Boolean(saved.emailEnabled && providers.email && saved.emailAddress),
      smsEnabled: Boolean(saved.smsEnabled && providers.sms && saved.smsNumber),
      criticalOnly: Boolean(saved.criticalOnly)
    },
    contacts: { emailAddress: saved.emailAddress || "", smsNumber: saved.smsNumber || "" },
    providers,
    pushSubscribed,
    pushSubscriptionEndpoint,
    pushSubscriptionEndpoints,
    latestDelivery
  });
}

export async function updateNotificationSettings(req, res) {
  const providers = providerStatus();
  const prefs = {
    // Enabling push is performed only by the subscribe endpoint after persistence.
    push: false,
    email: req.body?.emailEnabled === true,
    sms: req.body?.smsEnabled === true,
    critical: req.body?.criticalOnly === true
  };
  const emailAddress = typeof req.body?.emailAddress === "string" ? req.body.emailAddress.trim() : "";
  const smsNumber = typeof req.body?.smsNumber === "string" ? req.body.smsNumber.trim() : "";

  if (emailAddress && (!EMAIL_PATTERN.test(emailAddress) || emailAddress.length > 254)) return res.status(400).json({ error: "Enter a valid email address." });
  if (prefs.push && !providers.push) return res.status(409).json({ error: "Browser push is not configured on this server." });
  if (prefs.email && !providers.email) return res.status(409).json({ error: "Email delivery is not configured on this server." });
  if (prefs.email && !emailAddress) return res.status(400).json({ error: "Add an email address before enabling email." });
  if (prefs.sms && !providers.sms) return res.status(409).json({ error: "SMS delivery is not configured on this server." });
  if (prefs.sms && !/^\+[1-9]\d{7,14}$/.test(smsNumber)) return res.status(400).json({ error: "Enter a valid mobile number using international E.164 format, such as +14155550123." });

  await pool.query(
    `INSERT INTO notification_preferences
       (user_id,push_enabled,email_enabled,sms_enabled,critical_only,email_address,sms_number,updated_at)
     VALUES ($1,$2,$3,$4,$5,NULLIF($6,''),NULLIF($7,''),NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       email_enabled=$3,sms_enabled=$4,critical_only=$5,
       email_address=NULLIF($6,''),sms_number=NULLIF($7,''),updated_at=NOW()`,
    [req.user.id, false, prefs.email, prefs.sms, prefs.critical, emailAddress, smsNumber]
  );

  res.json({
    preferences: { pushEnabled: prefs.push, emailEnabled: prefs.email, smsEnabled: prefs.sms, criticalOnly: prefs.critical },
    contacts: { emailAddress, smsNumber },
    providers: publicProviderStatus()
  });
}

export async function subscribePush(req, res) {
  const subscription = req.body?.subscription;
  if (typeof subscription?.endpoint !== "string" || !subscription.endpoint.startsWith("https://") ||
      typeof subscription?.keys?.p256dh !== "string" || !subscription.keys.p256dh ||
      typeof subscription?.keys?.auth !== "string" || !subscription.keys.auth) {
    return res.status(400).json({ error: "A valid browser push subscription is required." });
  }
  await pool.query(
    `INSERT INTO push_subscriptions (user_id,endpoint,p256dh,auth,updated_at)
     VALUES ($1,$2,$3,$4,NOW())
     ON CONFLICT (endpoint) DO UPDATE SET user_id=$1,p256dh=$3,auth=$4,updated_at=NOW()`,
    [req.user.id, subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth]
  );
  await pool.query(
    `INSERT INTO notification_preferences (user_id,push_enabled,updated_at) VALUES ($1,TRUE,NOW())
     ON CONFLICT (user_id) DO UPDATE SET push_enabled=TRUE,updated_at=NOW()`,
    [req.user.id]
  );
  const saved = await pool.query(
    "SELECT endpoint FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2 LIMIT 1",
    [req.user.id, subscription.endpoint]
  );
  if (!saved.rowCount) return res.status(500).json({ error: "The browser subscription could not be confirmed in storage." });
  res.status(201).json({ subscribed: true, endpoint: saved.rows[0].endpoint });
}

export async function unsubscribePush(req, res) {
  const { endpoint, all } = req.body || {};
  if (all === true) {
    await pool.query("DELETE FROM push_subscriptions WHERE user_id = $1", [req.user.id]);
  } else if (typeof endpoint === "string" && endpoint.startsWith("https://")) {
    await pool.query("DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2", [req.user.id, endpoint]);
  }
  const remaining = await pool.query("SELECT 1 FROM push_subscriptions WHERE user_id = $1 LIMIT 1", [req.user.id]);
  const pushEnabled = remaining.rowCount > 0;
  await pool.query(
    `INSERT INTO notification_preferences (user_id,push_enabled,updated_at) VALUES ($1,$2,NOW())
     ON CONFLICT (user_id) DO UPDATE SET push_enabled=$2,updated_at=NOW()`,
    [req.user.id, pushEnabled]
  );
  res.json({ subscribed: false, pushEnabled });
}

const TEST_COPY = {
  en: { title: "AgriSense test notification", body: "This is a test message. No irrigation decision was changed." },
  kn: { title: "AgriSense à²ªà²°à³€à²•à³à²·à²¾ à²¸à³‚à²šà²¨à³†", body: "à²‡à²¦à³ à²ªà²°à³€à²•à³à²·à²¾ à²¸à²‚à²¦à³‡à²¶. à²¨à³€à²°à²¾à²µà²°à²¿ à²¨à²¿à²°à³à²§à²¾à²°à²µà²¨à³à²¨à³ à²¬à²¦à²²à²¾à²¯à²¿à²¸à²²à²¾à²—à²¿à²²à³à²²." },
  hi: { title: "AgriSense à¤ªà¤°à¥€à¤•à¥à¤·à¤£ à¤¸à¥‚à¤šà¤¨à¤¾", body: "à¤¯à¤¹ à¤à¤• à¤ªà¤°à¥€à¤•à¥à¤·à¤£ à¤¸à¤‚à¤¦à¥‡à¤¶ à¤¹à¥ˆà¥¤ à¤¸à¤¿à¤‚à¤šà¤¾à¤ˆ à¤•à¤¾ à¤¨à¤¿à¤°à¥à¤£à¤¯ à¤¨à¤¹à¥€à¤‚ à¤¬à¤¦à¤²à¤¾ à¤—à¤¯à¤¾à¥¤" }
};

export async function testNotifications(req, res) {
  const channel = CHANNELS.has(req.body?.channel) ? req.body.channel : "push";
  const lockKey = `${req.user.id}:${channel}`;
  if (activeTests.has(lockKey)) return res.status(429).json({ error: "A test for this channel is already running." });
  activeTests.add(lockKey);
  const copy = TEST_COPY[req.body?.language] || TEST_COPY.en;
  try {
    let result;
    if (channel === "email") {
      const contactResult = await pool.query(
        "SELECT email_address AS \"emailAddress\" FROM notification_preferences WHERE user_id = $1",
        [req.user.id]
      );
      const address = contactResult.rows[0]?.emailAddress || "";
      const message = `${copy.title}: ${copy.body}`;
      const deliveryId = await logDelivery(req.user.id, channel, "pending", "Submitting email to SendGrid.", null, null,
        { type: "test", message, recipient: address || "No email address saved" });
      result = await sendEmail(req.user.id, copy.title, copy.body, address, { deliveryId });
      await updateEmailSubmission(deliveryId, result);
      result.deliveryId = deliveryId;
    } else if (channel === "sms") {
      const contactResult = await pool.query(
        "SELECT sms_number AS \"smsNumber\" FROM notification_preferences WHERE user_id = $1",
        [req.user.id]
      );
      const number = contactResult.rows[0]?.smsNumber || "";
      const message = `${copy.title}: ${copy.body}`;
      result = await sendSms(number, message, { userId: req.user.id, type: "test" });
    } else {
      result = await sendPush(req.user.id, { title: copy.title, body: copy.body, url: "/dashboard", data: { notificationType: "test" } });
    }
    res.json({ results: [result], providers: publicProviderStatus() });
  } catch (error) {
    console.error("Notification test failed:", error.message);
    res.status(500).json({ error: error.message || "Notification test failed." });
  } finally {
    activeTests.delete(lockKey);
  }
}

/** Public service-worker receipt. The opaque endpoint and delivery id must both match a saved row. */
export async function acknowledgePushDisplay(req, res) {
  const { deliveryId, endpoint, outcome, reason } = req.body || {};
  if (typeof deliveryId !== "string" || !/^[0-9a-f-]{36}$/i.test(deliveryId) ||
      typeof endpoint !== "string" || !endpoint.startsWith("https://") ||
      !["displayed", "failed"].includes(outcome)) {
    return res.status(400).json({ error: "Invalid push receipt." });
  }
  const status = outcome === "displayed" ? "delivered" : "failed";
  const message = outcome === "displayed"
    ? "The browser service worker created the notification."
    : `The browser could not display the notification: ${String(reason || "unknown display error").slice(0, 240)}`;
  const updated = await pool.query(
    `UPDATE notification_delivery_log AS log
       SET status = $1::varchar, provider_message = $2,
           delivered_at = CASE WHEN $1::varchar = 'delivered' THEN NOW() ELSE delivered_at END
      WHERE log.id = $3 AND log.channel = 'push' AND log.status IN ('processing', 'push_service_accepted')
        AND EXISTS (SELECT 1 FROM push_subscriptions AS sub WHERE sub.user_id = log.user_id AND sub.endpoint = $4)`,
    [status, message, deliveryId, endpoint]
  );
  if (updated.rowCount) return res.json({ acknowledged: true, status });

  // A worker may retry if the original HTTP response was lost after the DB
  // commit. Treat the same receipt as success once its matching delivery is final.
  const existing = await pool.query(
    `SELECT log.status
       FROM notification_delivery_log AS log
      WHERE log.id = $1 AND log.channel = 'push'
        AND log.status IN ('delivered', 'failed')
        AND EXISTS (SELECT 1 FROM push_subscriptions AS sub WHERE sub.user_id = log.user_id AND sub.endpoint = $2)`,
    [deliveryId, endpoint]
  );
  if (existing.rows[0]?.status === status) return res.json({ acknowledged: true, status, duplicate: true });
  return res.status(404).json({ error: "Push delivery or matching subscription was not found." });
}

/* ---------- Secure webhook / status-callback handlers ---------- */

export async function sendgridWebhook(req, res) {
  const publicKey = process.env.SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY || "";
  const signature = req.headers["x-twilio-email-event-webhook-signature"] || "";
  const timestamp = req.headers["x-twilio-email-event-webhook-timestamp"] || "";
  if (!publicKey || !signature || !timestamp || !req.rawBody) {
    return res.status(401).json({ error: "SendGrid event webhook signature is required." });
  }
  try {
    const verificationKey = parseSendgridPublicKey(publicKey);
    const signedPayload = Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from(String(req.rawBody));
    const valid = verifySignature(
      "sha256",
      Buffer.concat([Buffer.from(String(timestamp)), signedPayload]),
      verificationKey,
      Buffer.from(signature, "base64")
    );
    if (!valid) return res.status(401).json({ error: "Invalid webhook signature." });
  } catch {
    console.error("SendGrid webhook verification failed; check the configured public key and signed raw request payload.");
    return res.status(401).json({ error: "Invalid webhook signature." });
  }

  const events = Array.isArray(req.body) ? req.body : [req.body];
  try {
    for (const event of events || []) await processSendgridEvent(event);
  } catch (error) {
    console.error("SendGrid event processing failed:", error.message);
    return res.status(500).json({ error: "SendGrid event processing failed." });
  }
  res.json({ received: events.length });
}

function parseSendgridPublicKey(value) {
  const normalized = String(value || "").trim().replace(/\\n/g, "\n");
  if (/-----BEGIN [A-Z ]*PUBLIC KEY-----/.test(normalized)) return createPublicKey(normalized);
  const decoded = Buffer.from(normalized, "base64");
  const decodedText = decoded.toString("utf8").trim();
  if (/-----BEGIN [A-Z ]*PUBLIC KEY-----/.test(decodedText)) return createPublicKey(decodedText);
  return createPublicKey({ key: decoded, format: "der", type: "spki" });
}

export async function processSendgridEvent(event) {
  const eventType = String(event.event || "").toLowerCase();
  const messageId = event.sg_message_id || event["x-message-id"] || null;
  const status = mapSendgridEventStatus(eventType);
  if (!status) return { processed: false, reason: "unsupported_event" };
  const description = eventDescription(event);
  const suppliedDeliveryId = event.custom_args?.agrisense_delivery_id || event.unique_args?.agrisense_delivery_id || null;
  const deliveryId = typeof suppliedDeliveryId === "string" && /^[0-9a-f-]{36}$/i.test(suppliedDeliveryId) ? suppliedDeliveryId : null;
  const recipient = typeof event.email === "string" ? event.email.toLowerCase() : null;
  const result = await pool.query(
    `UPDATE notification_delivery_log
        SET status = $1, provider_message = $2,
            delivered_at = CASE WHEN $1 = 'delivered' THEN COALESCE(delivered_at, NOW()) ELSE delivered_at END
      WHERE channel = 'email'
        AND (($3::uuid IS NOT NULL AND id = $3::uuid AND ($4::text IS NULL OR lower(recipient) = $4::text))
          OR ($3::uuid IS NULL AND $5::text IS NOT NULL
            AND (provider_message_id = $5 OR $5 LIKE provider_message_id || '.%' OR provider_message_id LIKE $5 || '.%')))
        AND (status IN ('pending','sending','processing','pending_confirmation','accepted_by_provider')
          OR (status = 'deferred' AND $1 IN ('delivered','bounced','dropped','spam_report'))
          OR (status = 'delivered' AND $1 = 'spam_report'))`,
    [status, description, deliveryId, recipient, messageId]
  );
  if (!result.rowCount) console.warn(`SendGrid ${eventType} event did not match an eligible email delivery record.`);
  return { processed: true, updated: result.rowCount > 0 };
}

function mapSendgridEventStatus(eventType) {
  switch (eventType) {
    case "processed": return "accepted_by_provider";
    case "delivered": return "delivered";
    case "deferred": return "deferred";
    case "bounce": return "bounced";
    case "dropped": return "dropped";
    case "spamreport": return "spam_report";
    default: return null;
  }
}

function eventDescription(event) {
  const parts = [];
  if (event.event) parts.push(`event=${event.event}`);
  if (event.reason) parts.push(`reason=${event.reason}`);
  if (event.smtp_id) parts.push(`smtp=${event.smtp_id}`);
  return parts.length ? parts.join(" ") : "SendGrid event";
}

/** Delivery log for the authenticated user (frontend status display). */
export async function getDeliveryLog(req, res) {
  const limit = Math.min(Math.max(Number(req.query?.limit || 50), 1), 200);
  const result = await pool.query(
    `SELECT id, channel, status, provider_message, provider_message_id, alert_key,
            notification_type, message_text, recipient, delivered_at, created_at
     FROM notification_delivery_log
     WHERE user_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [req.user.id, limit]
  );
  res.json({ deliveries: result.rows || [] });
}

const TWILIO_STATUS = {
  accepted: "pending", scheduled: "pending", queued: "pending",
  sending: "processing", sent: "accepted_by_provider",
  delivered: "delivered", failed: "failed", undelivered: "failed"
};

/** Twilio signs the exact callback URL plus sorted form parameters with the Auth Token. */
export async function twilioStatusCallback(req, res) {
  const token = process.env.TWILIO_AUTH_TOKEN || "";
  const signature = req.get("X-Twilio-Signature") || "";
  let callbackUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  if (process.env.TWILIO_STATUS_CALLBACK_URL) {
    const configuredUrl = new URL(process.env.TWILIO_STATUS_CALLBACK_URL);
    const requestUrl = new URL(req.originalUrl, configuredUrl.origin);
    callbackUrl = `${configuredUrl.origin}${requestUrl.pathname}${requestUrl.search}`;
  }
  if (!token || !signature) return res.status(401).json({ error: "Twilio callback signature is required." });
  const signedParameters = Object.keys(req.body || {}).sort().map((key) => `${key}${req.body[key] ?? ""}`).join("");
  const expected = createHmac("sha1", token).update(callbackUrl + signedParameters).digest("base64");
  const actualBytes = Buffer.from(signature);
  const expectedBytes = Buffer.from(expected);
  if (actualBytes.length !== expectedBytes.length || !timingSafeEqual(actualBytes, expectedBytes)) {
    return res.status(401).json({ error: "Invalid Twilio callback signature." });
  }

  const messageId = req.body?.MessageSid || req.body?.SmsSid;
  const deliveryId = req.query?.deliveryId;
  const eventStatus = String(req.body?.MessageStatus || "").toLowerCase();
  const status = TWILIO_STATUS[eventStatus];
  if (!messageId || !status) return res.status(400).json({ error: "Twilio callback is missing a recognized message status." });
  const details = [
    `Twilio status: ${eventStatus}`,
    req.body?.ErrorCode ? `error ${req.body.ErrorCode}` : "",
    req.body?.ErrorMessage ? String(req.body.ErrorMessage).slice(0, 200) : ""
  ].filter(Boolean).join(" â€” ");
  if (typeof deliveryId === "string" && /^[0-9a-f-]{36}$/i.test(deliveryId)) {
    await pool.query(
      `UPDATE notification_delivery_log
          SET status=$1, provider_message=$2, provider_message_id=COALESCE(provider_message_id,$3),
              delivered_at=CASE WHEN $1='delivered' THEN NOW() ELSE delivered_at END
        WHERE id=$4 AND channel='sms' AND status NOT IN ('delivered','failed')`,
      [status, details, messageId, deliveryId]
    );
  } else {
    await pool.query(
      `UPDATE notification_delivery_log
          SET status=$1, provider_message=$2,
              delivered_at=CASE WHEN $1='delivered' THEN NOW() ELSE delivered_at END
        WHERE channel='sms' AND provider_message_id=$3`,
      [status, details, messageId]
    );
  }
  return res.sendStatus(204);
}

