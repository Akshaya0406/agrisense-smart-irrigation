import pool from "./db.js";

import { createHash } from "node:crypto";
import { sendEmail, sendPush, updateEmailSubmission } from "./notificationService.js";

let timer = null;
let running = false;

const round = (n) => Math.round(Number(n) * 10) / 10;

async function startDueSimulations() {
  const due = await pool.query(`
    SELECT id, user_id AS "userId", field_id AS "fieldId",
           start_at AS "startAt", result
    FROM irrigation_schedules
    WHERE farmer_status = 'scheduled'
      AND simulation_requested_at IS NOT NULL
      AND simulation_status = 'not_started'
      AND start_at <= NOW()
    ORDER BY start_at ASC
    LIMIT 20
  `);

  for (const schedule of due.rows) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext($1))",
        [String(schedule.fieldId)]
      );

      const locked = await client.query(`
        SELECT simulation_status AS status, farmer_status AS "farmerStatus"
        FROM irrigation_schedules
        WHERE id = $1
        FOR UPDATE
      `, [schedule.id]);

      if (!locked.rowCount ||
          locked.rows[0].status !== "not_started" ||
          locked.rows[0].farmerStatus !== "scheduled") {
        await client.query("ROLLBACK");
        continue;
      }

      const result = schedule.result || {};
      const flow = Number(result.pump?.flowLpm);
      const volume = Number(result.volumeLitres);
      const duration = Number(result.durationMinutes);

      if (!Number.isFinite(flow) || flow <= 0 ||
          !Number.isFinite(volume) || volume <= 0 ||
          !Number.isFinite(duration) || duration <= 0 ||
          duration > 720) {
        await client.query(`
          UPDATE irrigation_schedules
          SET simulation_status = 'failed',
              simulation_error = 'Invalid pump flow, water quantity, or duration.'
          WHERE id = $1
        `, [schedule.id]);
        await client.query("COMMIT");
        continue;
      }

      const tank = await client.query(`
        SELECT water_level AS level, recorded_at AS "recordedAt"
        FROM sensor_readings
        WHERE field_id = $1
        ORDER BY recorded_at DESC
        LIMIT 1
      `, [schedule.fieldId]);

      const reading = tank.rows[0];
      const fresh = reading?.recordedAt &&
        Date.now() - new Date(reading.recordedAt).getTime() <= 6 * 60 * 60 * 1000;
      const level = reading?.level == null ? null : Number(reading.level);

      if (!fresh || !Number.isFinite(level) || level < 15) {
        await client.query(`
          UPDATE irrigation_schedules
          SET simulation_status = 'failed',
              simulation_error = $2
          WHERE id = $1
        `, [
          schedule.id,
          !fresh
            ? "Tank reading is missing or older than 6 hours. No pump simulation was started."
            : "Tank level is below the 15% safety limit. No pump simulation was started."
        ]);
        await client.query("COMMIT");
        continue;
      }

      const active = await client.query(`
        SELECT is_running FROM virtual_pump_state
        WHERE field_id = $1
        FOR UPDATE
      `, [schedule.fieldId]);

      if (active.rows[0]?.is_running) {
        await client.query(`
          UPDATE irrigation_schedules
          SET simulation_status = 'failed',
              simulation_error = 'Another pump simulation is already running for this field.'
          WHERE id = $1
        `, [schedule.id]);
        await client.query("COMMIT");
        continue;
      }

      const now = new Date();
      const stopAt = new Date(now.getTime() + duration * 60000);

      await client.query(`
        INSERT INTO virtual_pump_state
          (field_id, user_id, is_running, started_at, last_updated_at,
           flow_lpm, water_used_litres, schedule_id,
           planned_duration_minutes, planned_volume_litres, auto_stop_at)
        VALUES ($1,$2,TRUE,$3,$3,$4,0,$5,$6,$7,$8)
        ON CONFLICT (field_id) DO UPDATE SET
          user_id = EXCLUDED.user_id,
          is_running = TRUE,
          started_at = EXCLUDED.started_at,
          last_updated_at = EXCLUDED.last_updated_at,
          flow_lpm = EXCLUDED.flow_lpm,
          water_used_litres = 0,
          schedule_id = EXCLUDED.schedule_id,
          planned_duration_minutes = EXCLUDED.planned_duration_minutes,
          planned_volume_litres = EXCLUDED.planned_volume_litres,
          auto_stop_at = EXCLUDED.auto_stop_at
      `, [
        schedule.fieldId, schedule.userId, now, flow,
        schedule.id, duration, volume, stopAt
      ]);

      await client.query(`
        INSERT INTO virtual_pump_sessions
          (field_id, user_id, action, started_at, flow_lpm,
           schedule_id, planned_duration_minutes)
        VALUES ($1,$2,'started',$3,$4,$5,$6)
      `, [schedule.fieldId, schedule.userId, now, flow, schedule.id, duration]);

      await client.query(`
        UPDATE irrigation_schedules
        SET simulation_status = 'running',
            simulation_started_at = $2,
            simulation_error = NULL
        WHERE id = $1
      `, [schedule.id, now]);

      await client.query("COMMIT");
      console.log("Started irrigation pump simulation for schedule:", schedule.id);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("Scheduled pump start error:", error.message);
    } finally {
      client.release();
    }
  }
}

async function stopCompletedSimulations() {
  const active = await pool.query(`
    SELECT field_id AS "fieldId", user_id AS "userId",
           schedule_id AS "scheduleId", started_at AS "startedAt",
           flow_lpm AS "flowLpm",
           planned_volume_litres AS "plannedVolume",
           auto_stop_at AS "autoStopAt"
    FROM virtual_pump_state
    WHERE is_running = TRUE
      AND schedule_id IS NOT NULL
  `);

  for (const pump of active.rows) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [String(pump.fieldId)]);
      const locked = await client.query(`
        SELECT is_running AS "isRunning",
               started_at AS "startedAt",
               flow_lpm AS "flowLpm",
               planned_volume_litres AS "plannedVolume",
               auto_stop_at AS "autoStopAt"
        FROM virtual_pump_state
        WHERE field_id = $1 AND user_id = $2
        FOR UPDATE
      `, [pump.fieldId, pump.userId]);

      const state = locked.rows[0];
      if (!state?.isRunning || !state.startedAt) {
        await client.query("ROLLBACK");
        continue;
      }

      const now = new Date();
      const elapsed = Math.max(
        0, (now.getTime() - new Date(state.startedAt).getTime()) / 60000
      );
      const flow = Number(state.flowLpm);
      const used = elapsed * flow;
      const volumeReached = Number.isFinite(Number(state.plannedVolume)) &&
        used >= Number(state.plannedVolume);
      const timeReached = state.autoStopAt &&
        now.getTime() >= new Date(state.autoStopAt).getTime();

      if (!volumeReached && !timeReached) {
        await client.query("ROLLBACK");
        continue;
      }

      const planned = Number(state.plannedVolume);
      const finalUsed = Number.isFinite(planned) && planned > 0
        ? Math.min(round(used), round(planned))
        : round(used);
      const stoppedAt = now;

      await client.query(`
        UPDATE virtual_pump_state
        SET is_running = FALSE,
            last_updated_at = $3,
            water_used_litres = $4,
            auto_stop_at = NULL
        WHERE field_id = $1 AND user_id = $2
      `, [pump.fieldId, pump.userId, stoppedAt, finalUsed]);

      await client.query(`
        INSERT INTO virtual_pump_sessions
          (field_id, user_id, action, started_at, stopped_at,
           flow_lpm, water_used_litres, schedule_id,
           planned_duration_minutes, runtime_minutes)
        SELECT $1,$2,'stopped',$3,$4,$5,$6,$7,
               planned_duration_minutes,$8
        FROM virtual_pump_state
        WHERE field_id = $1
      `, [
        pump.fieldId, pump.userId, state.startedAt, stoppedAt,
        flow, finalUsed, pump.scheduleId, round(elapsed)
      ]);

      await client.query(`
        UPDATE irrigation_schedules
        SET simulation_status = 'completed',
            simulation_stopped_at = $2,
            simulation_error = NULL
        WHERE id = $1 AND simulation_status = 'running'
      `, [pump.scheduleId, stoppedAt]);

      await client.query("COMMIT");
      console.log("Automatically stopped irrigation pump simulation:", pump.scheduleId);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("Scheduled pump stop error:", error.message);
    } finally {
      client.release();
    }
  }
}

async function dispatchDueIrrigationReminders() {
  const due = await pool.query(`
    SELECT s.id AS "scheduleId", s.user_id AS "userId", s.start_at AS "startAt",
           f.farm_name AS "farmName", fld.field_name AS "fieldName"
    FROM irrigation_schedules s
    JOIN fields fld ON fld.id = s.field_id
    JOIN farms f ON f.id = fld.farm_id AND f.user_id = s.user_id
    WHERE s.farmer_status = 'scheduled'
      AND s.start_at <= NOW()
      AND s.start_at >= NOW() - INTERVAL '24 hours'
    ORDER BY s.start_at ASC
    LIMIT 50
  `);

  for (const schedule of due.rows || []) {
    const preferences = (await pool.query(`
      SELECT push_enabled AS "pushEnabled", email_enabled AS "emailEnabled",
             email_address AS "emailAddress"
      FROM notification_preferences WHERE user_id = $1
    `, [schedule.userId])).rows[0];
    if (!preferences) continue;

    const startAt = new Date(schedule.startAt);
    const formattedStart = new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric",
      hour: "2-digit", minute: "2-digit", hour12: true, timeZoneName: "short"
    }).format(startAt);
    const isLate = Date.now() - startAt.getTime() > 60_000;
    const title = `Irrigation reminder: ${schedule.fieldName}`;
    const message = isLate
      ? `The irrigation start time you selected for ${schedule.fieldName} (${formattedStart}) has passed. Review current field conditions and your schedule. This is a reminder only; no physical pump is connected.`
      : `Your selected irrigation start time for ${schedule.fieldName} is now (${formattedStart}). Review current field conditions before irrigating. This is a reminder only; no physical pump is connected.`;

    const channels = [
      ...(preferences.pushEnabled ? [{ channel: "push", recipient: schedule.userId }] : []),
      ...(preferences.emailEnabled ? [{ channel: "email", recipient: preferences.emailAddress || schedule.userId }] : [])
    ];
    for (const { channel, recipient } of channels) {
      const recipientHash = createHash("sha256").update(String(recipient)).digest("hex").slice(0, 16);
      const key = `irrigation-start:${schedule.scheduleId}:${startAt.toISOString()}:${recipientHash}`;
      const attempts = await pool.query(
        `SELECT COUNT(*)::int AS count, MAX(created_at) AS "lastAttempt",
                BOOL_OR(status IN ('sent','accepted_by_provider','pending_confirmation','push_service_accepted','delivered','deferred')) AS "accepted"
         FROM notification_delivery_log
         WHERE user_id = $1 AND channel = $2 AND alert_key = $3`,
        [schedule.userId, channel, key]
      );
      const previous = attempts.rows[0] || {};
      if (previous.accepted || Number(previous.count) >= 3 ||
          (previous.lastAttempt && Date.now() - new Date(previous.lastAttempt).getTime() < 5 * 60_000)) continue;

      let result;
      if (channel === "push") {
        result = await sendPush(schedule.userId, {
            title, body: message, url: "/dashboard",
            tag: `irrigation-${schedule.scheduleId}-${startAt.getTime()}`,
            data: { scheduleId: schedule.scheduleId, farmName: schedule.farmName, notificationType: "irrigation_reminder", alertKey: key }
          });
      } else {
        const created = await pool.query(
          `INSERT INTO notification_delivery_log
            (user_id,channel,alert_key,status,provider_message,notification_type,message_text,recipient)
           VALUES ($1,'email',$2,'pending','Submitting email to SendGrid.','irrigation_reminder',$3,$4) RETURNING id`,
          [schedule.userId, key, message, recipient]
        );
        const deliveryId = created.rows[0]?.id;
        result = await sendEmail(schedule.userId, title, message, preferences.emailAddress || "", { deliveryId });
        if (deliveryId) await updateEmailSubmission(deliveryId, result);
      }
    }
  }
}

async function tick() {
  if (running) return;
  running = true;
  try {
    try { await dispatchDueIrrigationReminders(); }
    catch (error) { console.error("Irrigation reminder dispatch failed:", error.message); }
    await stopCompletedSimulations();
    await startDueSimulations();
  } catch (error) {
    console.error("Pump simulation scheduler error:", error.message);
  } finally {
    running = false;
  }
}

export function startPumpSimulationScheduler() {
  if (timer) return;
  console.log("Starting AgriSense pump simulation scheduler.");
  void tick();
  timer = setInterval(() => void tick(), 5000);
  timer.unref?.();
}
