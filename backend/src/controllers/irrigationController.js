import pool from "../services/db.js";
import { loadOwnedField } from "./weatherController.js";
import { PARAMS, readingFreshness } from "../services/agronomy.js";
import { generateSchedule, latestReading, scheduleOut, SCHEDULE_SELECT, REGENERATE_AFTER_MS, TIMEZONE } from "../services/recommendationService.js";
import { validateSelectedStart } from "../services/scheduleOptimizer.js";
import { getWeather } from "../services/weatherService.js";

const STATUSES = ["recommended", "scheduled", "skipped", "farmer_confirmed_done"];

/** POST /api/irrigation/schedules/:id/evaluate-time */
export async function evaluateSelectedTime(req, res) {
  try {
    const resultQuery = await pool.query(
      `SELECT id, field_id AS "fieldId",
              farmer_status AS "farmerStatus", result,
              duration_minutes AS "durationMinutes"
       FROM irrigation_schedules
       WHERE id = $1 AND user_id = $2
       LIMIT 1`,
      [req.params.id, req.user.id]
    );

    const schedule = resultQuery.rows[0];
    if (!schedule) return res.status(404).json({ error: "Irrigation plan not found." });

    const field = await loadOwnedField(req.user.id, schedule.fieldId);
    if (!field) return res.status(404).json({ error: "Field not found." });

    if (!["recommended", "skipped"].includes(schedule.farmerStatus)) {
      return res.status(409).json({ error: "This plan is no longer available for time selection." });
    }
    const startAt = req.body?.startAt;
    const rec = schedule.result || {};
    const durationMinutes = Number(schedule.durationMinutes || rec.durationMinutes);

    if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
      return res.status(400).json({ error: "The approved pump duration is unavailable." });
    }

    const sessionsQuery = await pool.query(
      `SELECT start_at AS "startAt", duration_minutes AS "durationMinutes", result
       FROM irrigation_schedules
       WHERE field_id = $1 AND farmer_status = 'scheduled' AND id <> $2`,
       [schedule.fieldId, schedule.id]
    );

    const existingSessions = sessionsQuery.rows.map((row) => ({
      startAt: row.startAt || row.result?.selectedStartAt || row.result?.startAt,
      durationMinutes: row.durationMinutes || row.result?.durationMinutes
    })).filter((row) => row.startAt);

    const validation = validateSelectedStart({
      startAt,
      durationMinutes,
      timezone: TIMEZONE(),
      existingSessions
    });

    if (!validation.ok) {
      return res.json({
        suitable: false,
        reason: validation.reason,
        alternative: rec.scheduleOptimization?.slots?.find(
          (slot) => slot.startAt !== startAt
        ) || null
      });
    }

    const weather = await getWeather(field.latitude, field.longitude);
    if (!weather.available) {
      return res.json({
        suitable: false,
        reason: `Weather could not be checked: ${weather.reason || "Forecast unavailable."}`
      });
    }

    const selectedDate = new Intl.DateTimeFormat("en-CA", {
      timeZone: TIMEZONE(),
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(new Date(startAt));

    const dayForecast = (weather.forecast || []).find(
      (day) => day.date === selectedDate
    );

    if (!dayForecast) {
      return res.json({
        suitable: false,
        reason: "A weather forecast is not available for this selected date."
      });
    }

    if (
      Number(dayForecast.rainProbability) >= 60 &&
      Number(dayForecast.expectedRainMm) >= 2
    ) {
      return res.json({
        suitable: false,
        reason: `Rain is likely on this date (${dayForecast.rainProbability}% probability and about ${dayForecast.expectedRainMm} mm expected). Choose a drier day.`,
        alternative: rec.scheduleOptimization?.slots?.find(
          (slot) => slot.startAt !== startAt
        ) || null
      });
    }

    if (Number(dayForecast.windSpeed) >= 8) {
      return res.json({
        suitable: false,
        reason: "Strong wind is forecast for this date. Choose a calmer time if possible.",
        alternative: rec.scheduleOptimization?.slots?.find(
          (slot) => slot.startAt !== startAt
        ) || null
      });
    }

    return res.json({
      suitable: true,
      startAt: validation.startAt,
      message: "The selected time passed the scheduling and available weather checks. You can confirm your irrigation time.",
      weatherNote: "Weather is evaluated using the daily forecast, not an exact hourly prediction."
    });
  } catch (e) {
    console.error("Selected irrigation time evaluation failed:", e.message);
    return res.status(500).json({ error: "Could not evaluate the selected irrigation time." });
  }
}

/** POST /api/irrigation/recommend {fieldId} -> recomputes from the latest saved data (never reuses an old result) and stores it. */
export async function recommend(req, res) {
  try {
    const field = await loadOwnedField(req.user.id, req.body?.fieldId);
    if (!field) return res.status(404).json({ error: "Field not found." });
    return res.status(201).json({ schedule: await generateSchedule({ userId: req.user.id, field }) });
  } catch (e) { console.error("Recommend failed:", e.message); res.status(500).json({ error: "Could not generate a recommendation. Please try again." }); }
}

/**
 * GET /api/irrigation/latest?fieldId= -> newest stored advice for THIS field.
 * It is recalculated first when (a) a newer reading exists than the one the advice was based on, or (b) the advice is older than a few hours,
 * so an old recommendation is never shown as if it were current. Completed (farmer-reported) records are never overwritten.
 */
export async function latest(req, res) {
  try {
    const field = await loadOwnedField(req.user.id, req.query.fieldId);
    if (!field) return res.status(404).json({ error: "Field not found." });
    const q = () => pool.query(`${SCHEDULE_SELECT} WHERE field_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 1`, [field.fieldId, req.user.id]);
    let r = await q();
    let row = r.rows[0];
    let refreshed = false, refreshError = null;
    const rd = await latestReading(field.fieldId);
    const newerReading = rd && (!row || String(row.readingId) !== String(rd.id));
    const tooOld = row && Date.now() - new Date(row.createdAt).getTime() > REGENERATE_AFTER_MS;
    if (req.query.refresh !== "0" && (newerReading || (tooOld && rd) || (!row && !rd))) {
      try { await generateSchedule({ userId: req.user.id, field, reading: rd }); refreshed = true; r = await q(); row = r.rows[0]; }
      catch (e) { console.error("Auto-refresh failed:", e.message); refreshError = "Advice could not be refreshed just now; showing the last saved advice."; }
    }
    res.json({ schedule: row ? scheduleOut(row) : null, refreshed, refreshError, isCurrent: !rd || (row && String(row.readingId) === String(rd.id)), latestReadingAt: rd?.recordedAt ?? null });
  } catch (e) { console.error(e.message); res.status(500).json({ error: "Could not load the schedule." }); }
}

export async function history(req, res) {
  try {
    const field = await loadOwnedField(req.user.id, req.query.fieldId);
    if (!field) return res.status(404).json({ error: "Field not found." });
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    const [rows, total] = await Promise.all([
      pool.query(`${SCHEDULE_SELECT} WHERE field_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT $3 OFFSET $4`, [field.fieldId, req.user.id, limit, offset]),
      pool.query("SELECT COUNT(*)::int AS n FROM irrigation_schedules WHERE field_id = $1 AND user_id = $2", [field.fieldId, req.user.id])]);
    res.json({ schedules: rows.rows.map(scheduleOut), total: total.rows[0].n, limit, offset });
  } catch (e) { console.error(e.message); res.status(500).json({ error: "Could not load schedule history." }); }
}

/**
 * The farmer confirms / declines / reports what happened. AgriSense never claims a pump ran on its own:
 *   recommended -> scheduled ("I confirm: I will irrigate")  |  skipped  |  farmer_confirmed_done ("I did it", self-reported)
 * Rules: only advice that actually asks for irrigation can be confirmed; only the CURRENT advice (no newer advice exists for the field);
 * "done" requires an earlier confirmation or is a direct farmer report; a completed record cannot be changed afterwards.
 */
export async function setFarmerStatus(req, res) {
  let client = null;
  let transaction = false;
  try {
    const status = req.body?.status;
    if (!STATUSES.includes(status)) return res.status(400).json({ error: "Invalid status." });
    const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 300) : null;
    const cur = await pool.query(`${SCHEDULE_SELECT} WHERE id = $1 AND user_id = $2`, [req.params.id, req.user.id]);
    const s = cur.rows[0];
    if (!s) return res.status(404).json({ error: "Schedule not found." });
    if (s.farmerStatus === "farmer_confirmed_done") return res.status(409).json({ error: "This irrigation was already reported as done and cannot be changed." });
    if (status === "farmer_confirmed_done" && s.simulationRequestedAt &&
        !["completed", "stopped_early"].includes(s.simulationStatus)) {
      return res.status(409).json({ error: "Please wait until the pump simulation has stopped before reporting irrigation." });
    }
    if (status === "skipped" && s.simulationStatus === "running") {
      return res.status(409).json({ error: "Stop the running pump simulation before cancelling this plan." });
    }
    if (status !== "recommended" && !s.result?.needsIrrigation) return res.status(409).json({ error: "This advice does not ask for irrigation, so there is nothing to confirm." });
    let selectedStartAt = null;
    const result = s.result || {};
    const durationMinutes = Number(result.durationMinutes);
    if (status === "scheduled" || status === "farmer_confirmed_done") {
      const flowLpm = Number(result.pump?.flowLpm);
      const volumeLitres = Number(result.volumeLitres);
      const calculatedMinutes = volumeLitres / flowLpm;
      if (result.pump?.status !== "ok" || !Number.isFinite(flowLpm) || flowLpm <= 0) {
        return res.status(409).json({ error: "Pump flow is missing or invalid. Enter the measured flow rate with its correct unit and recalculate before confirming." });
      }
      if (result.status === "review_required" || result.scheduleOptimization?.status === "review_required") {
        return res.status(409).json({ error: result.scheduleOptimization?.message || "The schedule requires review. Correct the pump or field configuration and recalculate before confirming." });
      }
      if (status === "scheduled" && result.scheduleOptimization && result.scheduleOptimization.status !== "optimized") {
        return res.status(409).json({ error: result.scheduleOptimization.message || "No suitable irrigation time is available. Recalculate before scheduling." });
      }
      if (!Number.isFinite(volumeLitres) || volumeLitres <= 0 ||
          !Number.isFinite(durationMinutes) || durationMinutes <= 0 ||
          durationMinutes > PARAMS.safety.maxRuntimeHours * 60 ||
          !Number.isFinite(calculatedMinutes) || calculatedMinutes > PARAMS.safety.maxRuntimeHours * 60) {
        return res.status(409).json({
          error: `This irrigation plan exceeds the ${PARAMS.safety.maxRuntimeHours}-hour safety limit or has no valid runtime. Verify the pump flow and field configuration, then recalculate.`
        });
      }
      if (result.missing?.length) {
        return res.status(409).json({ error: `Required field parameters are missing: ${result.missing.join(", ")}. Complete the field profile and recalculate before confirming.` });
      }
      const freshness = readingFreshness(s.readingRecordedAt);
      if (freshness.state !== "fresh") {
        return res.status(409).json({ error: "This advice is not based on a fresh sensor reading. Enter a reading no older than 6 hours and recalculate before confirming." });
      }
      if (status === "scheduled") {
        selectedStartAt = req.body?.startAt || result.startAt;
        const validation = validateSelectedStart({ startAt: selectedStartAt, durationMinutes, timezone: TIMEZONE() });
        if (!validation.ok) return res.status(409).json({ error: validation.reason });
        selectedStartAt = validation.startAt;
      }
    }

    client = status === "scheduled" ? await pool.connect() : pool;
    if (status === "scheduled") {
      await client.query("BEGIN");
      transaction = true;
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [String(s.fieldId)]);
      const competing = await client.query(
        `SELECT start_at AS "startAt", duration_minutes AS "durationMinutes"
         FROM irrigation_schedules
         WHERE field_id = $1 AND farmer_status = 'scheduled' AND id <> $2`,
        [s.fieldId, s.id]
      );
      const validation = validateSelectedStart({
        startAt: selectedStartAt,
        durationMinutes,
        timezone: TIMEZONE(),
        existingSessions: competing.rows || []
      });
      if (!validation.ok) {
        await client.query("ROLLBACK");
        transaction = false;
        return res.status(409).json({ error: validation.reason });
      }
      selectedStartAt = validation.startAt;
    }
    const newer = await client.query("SELECT 1 FROM irrigation_schedules WHERE field_id = $1 AND user_id = $2 AND created_at > $3 AND id <> $4 LIMIT 1", [s.fieldId, req.user.id, s.createdAt, s.id]);
    if (newer.rowCount) {
      if (transaction) { await client.query("ROLLBACK"); transaction = false; }
      return res.status(409).json({ error: "Newer advice exists for this field. Please open the latest advice and confirm that one.", code: "SUPERSEDED" });
    }

    const r = await client.query(
      `UPDATE irrigation_schedules
       SET farmer_status = $1,
           status_updated_at = NOW(),
           farmer_note = COALESCE($4, farmer_note),
           confirmed_at = CASE WHEN $5::boolean THEN NULL ELSE NOW() END,
           start_at = COALESCE($6::timestamptz, start_at),
           simulation_requested_at = CASE
             WHEN $8::boolean THEN NOW()
             WHEN $9::boolean THEN NULL
             ELSE simulation_requested_at
           END,
           simulation_status = CASE
             WHEN $8::boolean THEN 'not_started'
             WHEN $10::boolean THEN 'cancelled'
             WHEN $9::boolean THEN 'not_started'
             ELSE simulation_status
           END,
           simulation_error = NULL,
           result = CASE WHEN $6::timestamptz IS NULL THEN result
                         ELSE result || jsonb_build_object('selectedStartAt', $6::timestamptz, 'selectedEndAt', $7::timestamptz) END
       WHERE id = $2
         AND user_id = $3
         AND farmer_status <> 'farmer_confirmed_done'
       RETURNING id,
         farmer_status AS "farmerStatus",
         confirmed_at AS "confirmedAt",
         status_updated_at AS "statusUpdatedAt"`,
      [status, req.params.id, req.user.id, note || null, status === "recommended", selectedStartAt,
        selectedStartAt ? new Date(new Date(selectedStartAt).getTime() + durationMinutes * 60000).toISOString() : null,
        status === 'scheduled', status === 'recommended', status === 'skipped']
    );
    if (!r.rowCount) {
      if (transaction) { await client.query("ROLLBACK"); transaction = false; }
      return res.status(409).json({ error: "This irrigation decision could not be updated. Reload the latest advice and try again." });
    }
    if (transaction) { await client.query("COMMIT"); transaction = false; }
    const meaning = status === "scheduled"
      ? "Your irrigation time was confirmed. The system has not run any pump; the pump simulation will start at the selected time. No physical pump is connected."
      : status === "farmer_confirmed_done"
        ? (s.simulationStatus === "stopped_early" ? "Saved as your report after a manual early stop. The planned water quantity may not have been reached." : "Simulation completed and your own report was saved. No physical pump or water delivery was involved.")
        : status === "skipped"
          ? "This irrigation advice was marked as skipped."
          : "The irrigation advice was reset to recommended.";
    return res.json({ ...r.rows[0], meaning });
  } catch (e) {
    if (transaction) await client.query("ROLLBACK");
    console.error(e.message);
    res.status(500).json({ error: "Could not update the schedule." });
  } finally {
    if (client && client !== pool) client.release();
  }
}





