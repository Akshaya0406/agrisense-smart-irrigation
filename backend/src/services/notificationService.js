import { createRequire } from "node:module";
import pool from "./db.js";

const require = createRequire(import.meta.url);
const webpush = require("web-push");

function configured(...values) {
  return values.every((value) => typeof value === "string" && value.trim() && !/^replace[-_ ]?me$/i.test(value.trim()));
}
const validEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || ""));

function supervisorEmails() {
  return (process.env.SUPERVISOR_EMAILS || "")
    .split(/[;,]/)
    .map((email) => email.trim())
    .filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
}

export function providerStatus() {
  return {
    push: configured(process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY, process.env.VAPID_SUBJECT),
    sms: configured(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN, process.env.TWILIO_FROM_NUMBER),
    email: configured(process.env.SENDGRID_API_KEY) && validEmail(process.env.SENDGRID_FROM_EMAIL),
    supervisorEmailConfigured: supervisorEmails().length > 0
  };
}

export async function sendSms(to, text, { userId = null, type = "test", alertKey = null } = {}) {
  const channel = "sms";
  const validNumber = /^\+[1-9]\d{7,14}$/.test(String(to || ""));
  const initialStatus = !providerStatus().sms ? "awaiting_credentials" : validNumber ? "pending" : to ? "invalid_contact" : "missing_contact";
  const initialMessage = initialStatus === "awaiting_credentials" ? "Twilio credentials are not configured."
    : !validNumber ? "Enter a valid phone number in international E.164 format." : "Preparing SMS delivery.";
  let deliveryId = null;
  if (userId) {
    const created = await pool.query(
      `INSERT INTO notification_delivery_log
         (user_id,channel,status,provider_message,alert_key,notification_type,message_text,recipient)
       VALUES ($1,'sms',$2,$3,$4,$5,$6,$7) RETURNING id`,
      [userId, initialStatus, initialMessage, alertKey, type, String(text || "").slice(0, 4000), to || "No phone number saved"]
    );
    deliveryId = created.rows[0]?.id || null;
  }
  const finish = async (result) => {
    if (deliveryId) await pool.query(
      `UPDATE notification_delivery_log
          SET status=$1, provider_message=$2, provider_message_id=COALESCE($3,provider_message_id)
        WHERE id=$4 AND status NOT IN ('delivered','failed','expired_subscription')`,
      [result.status, result.providerMessage || null, result.providerMessageId || null, deliveryId]
    );
    return { ...result, ...(deliveryId ? { deliveryId } : {}) };
  };
  if (initialStatus !== "pending") return finish({ channel, status: initialStatus, providerMessage: initialMessage });
  try {
    const account = process.env.TWILIO_ACCOUNT_SID;
    const body = new URLSearchParams({ To: to, From: process.env.TWILIO_FROM_NUMBER, Body: String(text || "").slice(0, 1500) });
    if (process.env.TWILIO_STATUS_CALLBACK_URL) {
      const callback = new URL(process.env.TWILIO_STATUS_CALLBACK_URL);
      if (callback.protocol !== "https:") return finish({ channel, status: "failed", providerMessage: "TWILIO_STATUS_CALLBACK_URL must use HTTPS." });
      if (deliveryId) callback.searchParams.set("deliveryId", deliveryId);
      body.set("StatusCallback", callback.href);
    }
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(account)}/Messages.json`, {
      method: "POST",
      headers: { Authorization: `Basic ${Buffer.from(`${account}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
      body
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return finish({ channel, status: "failed", providerMessage: data.message || `Twilio returned HTTP ${response.status}.` });
    const remoteStatus = String(data.status || "queued").toLowerCase();
    const status = remoteStatus === "delivered" ? "delivered"
      : ["failed", "undelivered"].includes(remoteStatus) ? "failed"
        : remoteStatus === "sending" ? "processing" : "accepted_by_provider";
    return finish({ channel, status, providerMessage: `Twilio status: ${remoteStatus}; delivery callback ${process.env.TWILIO_STATUS_CALLBACK_URL ? "configured" : "not configured"}.`, providerMessageId: data.sid || null });
  } catch (error) { return finish({ channel, status: "failed", providerMessage: error.message || "SMS delivery failed." }); }
}

export async function sendPush(userId, payload, { webpushClient = webpush } = {}) {
  let logId = null;
  try {
    const subscriptions = (await pool.query(
      "SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1",
      [userId]
    )).rows;
    const messageText = [payload?.title, payload?.body].filter(Boolean).join(" — ").slice(0, 4000);
    const notificationType = String(payload?.data?.notificationType || (payload?.data?.scheduleId ? "irrigation_reminder" : "alert")).slice(0, 40);
    const recipient = subscriptions.length ? `${subscriptions.length} browser subscription${subscriptions.length === 1 ? "" : "s"}` : "Browser subscription";
    const initialStatus = !providerStatus().push ? "awaiting_credentials" : subscriptions.length ? "processing" : "not_subscribed";
    const initialMessage = initialStatus === "awaiting_credentials" ? "VAPID push keys are not configured."
      : initialStatus === "not_subscribed" ? "No browser push subscription is saved for this user."
        : "Preparing push notification.";
    const created = await pool.query(
      `INSERT INTO notification_delivery_log
         (user_id, channel, status, provider_message, alert_key, notification_type, message_text, recipient)
       VALUES ($1, 'push', $2, $3, $4, $5, $6, $7) RETURNING id`,
      [userId, initialStatus, initialMessage, payload?.data?.alertKey || null, notificationType, messageText || null, recipient]
    );
    logId = created.rows[0]?.id || null;
    if (!providerStatus().push) return { channel: "push", status: "awaiting_credentials", providerMessage: initialMessage, deliveryId: logId };
    if (!subscriptions.length) return { channel: "push", status: "not_subscribed", providerMessage: initialMessage, deliveryId: logId };

    webpushClient.setVapidDetails(
      process.env.VAPID_SUBJECT,
      process.env.VAPID_PUBLIC_KEY,
      process.env.VAPID_PRIVATE_KEY
    );

    let accepted = 0;
    let failed = 0;
    let lastFailureCode = null;
    let expired = 0;

    for (const subscription of subscriptions) {
      try {
        await webpushClient.sendNotification({
          endpoint: subscription.endpoint,
          keys: { p256dh: subscription.p256dh, auth: subscription.auth }
        }, JSON.stringify({ ...payload, data: { ...(payload?.data || {}), deliveryId: logId } }), { TTL: 3600 });
        accepted += 1;
      } catch (error) {
        failed += 1;
        lastFailureCode = Number(error.statusCode) || null;
        if (error.statusCode === 410 || error.statusCode === 404) {
          expired += 1;
          await pool.query(
            "DELETE FROM push_subscriptions WHERE endpoint = $1",
            [subscription.endpoint]
          ).catch(() => null);
        }
      }
    }

    const status = accepted ? "push_service_accepted" : expired === subscriptions.length ? "expired_subscription" : "failed";
    const providerMessage = accepted
        ? `Push service accepted ${accepted} subscription(s)${failed ? `; ${failed} failed` : ""}. Display is not confirmed.`
        : status === "expired_subscription" ? "The browser push subscription expired. Subscribe this browser again."
          : `Push delivery failed for all subscriptions${lastFailureCode ? ` (HTTP ${lastFailureCode})` : ""}. Check the browser subscription and VAPID keys.`;
    if (logId) await pool.query(
      "UPDATE notification_delivery_log SET status=$1, provider_message=$2 WHERE id=$3 AND status='processing'",
      [status, providerMessage, logId]
    );
    return { channel: "push", status, providerMessage, deliveryId: logId };
  } catch (error) {
    const providerMessage = error.message || "Push delivery failed.";
    if (logId) await pool.query(
      "UPDATE notification_delivery_log SET status='failed', provider_message=$1 WHERE id=$2 AND status='processing'",
      [providerMessage, logId]
    ).catch(() => null);
    return { channel: "push", status: "failed", providerMessage, deliveryId: logId };
  }
}

async function sendEmailToRecipients(recipients, subject, text, html = "", customArgs = null) {
  if (!providerStatus().email) {
    return { channel: "email", status: "awaiting_credentials", providerMessage: "SendGrid credentials are not configured." };
  }

  if (!recipients.length) {
    return { channel: "email", status: "missing_contact", providerMessage: "No valid email recipient is configured." };
  }

  try {
    const response = await fetch("https://api.sendgrid.com/v3/mail/send", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.SENDGRID_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        personalizations: [{
          to: recipients.map((recipient) => typeof recipient === "string"
            ? { email: recipient }
            : { email: recipient.email, ...(recipient.name ? { name: recipient.name } : {}) }),
          ...(customArgs ? { custom_args: customArgs } : {})
        }],
        from: {
          email: process.env.SENDGRID_FROM_EMAIL,
          name: process.env.SENDGRID_FROM_NAME || "AgriSense"
        },
        subject: String(subject || "AgriSense alert").replace(/[\r\n]+/g, " ").slice(0, 180),
        content: [
          { type: "text/plain", value: String(text || "").slice(0, 10000) },
          ...(html ? [{ type: "text/html", value: String(html).slice(0, 30000) }] : [])
        ]
      })
    });

    if (response.ok) {
      const providerMessageId = response.headers?.get?.("x-message-id") || null;
      return {
        channel: "email",
        status: "accepted_by_provider",
        providerStatusCode: response.status,
        providerMessageId,
        providerMessage: `SendGrid accepted the email for processing (HTTP ${response.status}); delivery is not confirmed until a Delivered event arrives.`
      };
    }

    return {
      channel: "email",
      status: "failed",
      providerMessage: response.status === 401 || response.status === 403
        ? `SendGrid rejected the request (HTTP ${response.status}); check API key permissions and the verified sender. No delivery was confirmed.`
        : `SendGrid rejected the request (HTTP ${response.status}). No delivery was confirmed.`
    };
  } catch (error) {
    return { channel: "email", status: "failed", providerMessage: error.message || "Email delivery failed." };
  }
}

/** Existing farmer email function, retained for compatibility with the test endpoint. */
export async function sendEmail(userId, subject, text, destinationOverride = "", options = {}) {
  if (!providerStatus().email) {
    return { channel: "email", status: "awaiting_credentials", providerMessage: "SendGrid credentials are not configured." };
  }

  try {
    const user = destinationOverride ? null : (await pool.query(
      "SELECT email, name FROM users WHERE id = $1",
      [userId]
    )).rows[0];

    const destination = destinationOverride || user?.email;
    if (!destination) {
      return { channel: "email", status: "missing_contact", providerMessage: "No email address is saved for this farmer." };
    }
    if (!validEmail(destination)) return { channel: "email", status: "invalid_contact", providerMessage: "The recipient email address is invalid." };

    const customArgs = options.deliveryId ? { agrisense_delivery_id: String(options.deliveryId) } : null;
    return await sendEmailToRecipients([{ email: destination, name: user?.name }], subject, text, options.html || "", customArgs);
  } catch (error) {
    return { channel: "email", status: "failed", providerMessage: error.message || "Email delivery failed." };
  }
}

/** Supervisor email function for farm alerts. */
export async function sendSupervisorEmail(subject, text) {
  return sendEmailToRecipients(supervisorEmails(), subject, text);
}

/**
 * Update an existing delivery log entry with a provider-confirmed status.
 * Used by webhook/status-callback handlers to move a notification from
 * "accepted_by_provider" to "delivered", "bounced", "failed", etc.
 */
export async function updateDeliveryStatus(logId, { status, providerMessage, deliveredAt } = {}) {
  const sets = [];
  const values = [];
  let param = 1;
  if (status !== undefined) { sets.push(`status = $${param++}`); values.push(status); }
  if (providerMessage !== undefined) { sets.push(`provider_message = $${param++}`); values.push(providerMessage); }
  if (deliveredAt !== undefined) { sets.push(`delivered_at = $${param++}`); values.push(deliveredAt); }
  if (!sets.length) return null;
  values.push(logId);
  return pool.query(
    `UPDATE notification_delivery_log SET ${sets.join(", ")} WHERE id = $${param}`,
    values
  ).catch((error) => {
    console.error("Delivery status update failed:", error.message);
    return null;
  });
}

/**
 * Find the most recent accepted-but-unconfirmed delivery log entry for a
 * user/channel and update it. Used by webhooks when a provider_message_id
 * cannot be matched directly (for example SendGrid's sg_message_id differs
 * from the X-Message-Id we stored). Falls back to matching by recipient.
 */
export async function updateLatestDeliveryByUserChannel(userId, channel, { status, providerMessage, deliveredAt } = {}) {
  const sets = [];
  const values = [];
  let param = 1;
  if (status !== undefined) { sets.push(`status = $${param++}`); values.push(status); }
  if (providerMessage !== undefined) { sets.push(`provider_message = $${param++}`); values.push(providerMessage); }
  if (deliveredAt !== undefined) { sets.push(`delivered_at = $${param++}`); values.push(deliveredAt); }
  if (!sets.length) return null;
  const userParam = param++;
  const channelParam = param;
  values.push(userId, channel);
  return pool.query(
    `UPDATE notification_delivery_log
     SET ${sets.join(", ")}
     WHERE id = (
       SELECT id FROM notification_delivery_log
       WHERE user_id = $${userParam} AND channel = $${channelParam}
         AND status IN ('pending_confirmation', 'deferred', 'sending')
       ORDER BY created_at DESC LIMIT 1
     )`,
    values
  ).catch((error) => {
    console.error("Delivery status update (fallback) failed:", error.message);
    return null;
  });
}

/** Persist SendGrid's submission response without overwriting an event that
 * arrived before the /mail/send response was handled. */
export async function updateEmailSubmission(deliveryId, { status, providerMessage, providerMessageId } = {}) {
  return pool.query(
    `UPDATE notification_delivery_log
        SET status = CASE WHEN status IN ('deferred','delivered','bounced','dropped','spam_report','failed') THEN status ELSE $1 END,
            provider_message = CASE WHEN status IN ('deferred','delivered','bounced','dropped','spam_report','failed') THEN provider_message ELSE $2 END,
            provider_message_id = COALESCE($3, provider_message_id)
      WHERE id = $4 AND channel = 'email'`,
    [status, providerMessage || null, providerMessageId || null, deliveryId]
  );
}
