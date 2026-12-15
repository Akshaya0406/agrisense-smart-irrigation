import pool from "../services/db.js";
import { loadOwnedField } from "./weatherController.js";
import { simulateReading, SCENARIOS } from "../services/simulator.js";

const round = (n) => Math.round(Number(n) * 10) / 10;

async function getPumpState(fieldId, userId) {
  const r = await pool.query(
    `SELECT is_running AS "isRunning", started_at AS "startedAt",
            last_updated_at AS "lastUpdatedAt", flow_lpm AS "flowLpm",
            water_used_litres AS "waterUsedLitres"
     FROM virtual_pump_state
     WHERE field_id = $1 AND user_id = $2`,
    [fieldId, userId]
  );
  return r.rows[0] || {
    isRunning: false,
    startedAt: null,
    flowLpm: null,
    waterUsedLitres: 0
  };
}

async function currentWaterLevel(fieldId) {
  const r = await pool.query(
    `SELECT water_level AS "waterLevel"
     FROM sensor_readings
     WHERE field_id = $1
     ORDER BY recorded_at DESC LIMIT 1`,
    [fieldId]
  );
  return r.rows[0]?.waterLevel == null ? null : Number(r.rows[0].waterLevel);
}

export async function virtualReading(req, res) {
  try {
    const field = await loadOwnedField(req.user.id, req.body?.fieldId);
    if (!field) return res.status(404).json({ error: "Field not found." });

    const scenario = SCENARIOS.includes(req.body?.scenario)
      ? req.body.scenario
      : "normal";

    const previous = await pool.query(
      `SELECT soil_moisture AS "soilMoisture",
              water_level AS "waterLevel"
       FROM sensor_readings
       WHERE field_id = $1
       ORDER BY recorded_at DESC LIMIT 1`,
      [field.fieldId]
    );

    const reading = simulateReading(field, previous.rows[0] || null, scenario);

    return res.json({
      simulated: true,
      message: "Virtual sensor reading generated. It has not been saved as a real sensor reading.",
      field: { fieldId: field.fieldId, fieldName: field.fieldName },
      reading,
      generatedAt: new Date().toISOString()
    });
  } catch (e) {
    console.error("Virtual sensor error:", e.message);
    return res.status(500).json({ error: "Could not generate a virtual reading." });
  }
}

export async function virtualPumpStatus(req, res) {
  try {
    const field = await loadOwnedField(req.user.id, req.query.fieldId);
    if (!field) return res.status(404).json({ error: "Field not found." });

    const [pump, waterLevel] = await Promise.all([
      getPumpState(field.fieldId, req.user.id),
      currentWaterLevel(field.fieldId)
    ]);

    let waterUsed = Number(pump.waterUsedLitres || 0);
    if (pump.isRunning && pump.startedAt && pump.flowLpm) {
      const elapsedMinutes = Math.max(
        0,
        (Date.now() - new Date(pump.startedAt).getTime()) / 60000
      );
      waterUsed += elapsedMinutes * Number(pump.flowLpm);
    }

    return res.json({
      simulated: true,
      field: { fieldId: field.fieldId, fieldName: field.fieldName },
      pump: { ...pump, waterUsedLitres: round(waterUsed) },
      waterLevel,
      pumpFlowRate: field.pumpFlowRate == null ? null : Number(field.pumpFlowRate),
      pumpFlowUnit: field.pumpFlowUnit
    });
  } catch (e) {
    console.error("Virtual pump status error:", e.message);
    return res.status(500).json({ error: "Could not load virtual pump status." });
  }
}

export async function startVirtualPump(req, res) {
  const client = await pool.connect();
  try {
    const field = await loadOwnedField(req.user.id, req.body?.fieldId);
    if (!field) return res.status(404).json({ error: "Field not found." });

    const flow = Number(field.pumpFlowRate);
    if (!Number.isFinite(flow) || flow <= 0 || String(field.pumpFlowUnit || "").toLowerCase() !== "lpm") {
      return res.status(409).json({
        error: "Enter a valid pump flow rate in litres per minute (L/min) in Farm Registration first."
      });
    }

    const waterLevel = await currentWaterLevel(field.fieldId);
    if (waterLevel == null) {
      return res.status(409).json({
        error: "A tank-level reading is required before starting the virtual pump."
      });
    }
    if (waterLevel < 15) {
      return res.status(409).json({
        error: "Tank level is below the 15% safety limit. The virtual pump cannot start."
      });
    }

    await client.query("BEGIN");
    const existing = await client.query(
      `SELECT is_running FROM virtual_pump_state
       WHERE field_id = $1 AND user_id = $2 FOR UPDATE`,
      [field.fieldId, req.user.id]
    );

    if (existing.rows[0]?.is_running) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "The virtual pump is already running." });
    }

    const now = new Date();
    await client.query(
      `INSERT INTO virtual_pump_state
         (field_id, user_id, is_running, started_at, last_updated_at,
          flow_lpm, water_used_litres)
       VALUES ($1,$2,TRUE,$3,$3,$4,0)
       ON CONFLICT (field_id) DO UPDATE SET
         is_running = TRUE, started_at = EXCLUDED.started_at,
         last_updated_at = EXCLUDED.last_updated_at,
         flow_lpm = EXCLUDED.flow_lpm, water_used_litres = 0`,
      [field.fieldId, req.user.id, now, flow]
    );

    await client.query(
      `INSERT INTO virtual_pump_sessions
         (field_id, user_id, action, started_at, flow_lpm)
       VALUES ($1,$2,'started',$3,$4)`,
      [field.fieldId, req.user.id, now, flow]
    );

    await client.query("COMMIT");
    return res.json({
      simulated: true,
      message: "Virtual pump started. No physical pump was activated.",
      startedAt: now,
      flowLpm: flow
    });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Virtual pump start error:", e.message);
    return res.status(500).json({ error: "Could not start the virtual pump." });
  } finally {
    client.release();
  }
}

export async function stopVirtualPump(req, res) {
  const client = await pool.connect();
  try {
    const field = await loadOwnedField(req.user.id, req.body?.fieldId);
    if (!field) return res.status(404).json({ error: "Field not found." });

    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [String(field.fieldId)]);
    const r = await client.query(
      `SELECT is_running AS "isRunning", started_at AS "startedAt",
              flow_lpm AS "flowLpm", water_used_litres AS "waterUsedLitres",
              schedule_id AS "scheduleId",
              planned_duration_minutes AS "plannedDurationMinutes",
              planned_volume_litres AS "plannedVolumeLitres"
       FROM virtual_pump_state
       WHERE field_id = $1 AND user_id = $2 FOR UPDATE`,
      [field.fieldId, req.user.id]
    );

    const pump = r.rows[0];
    if (!pump?.isRunning || !pump.startedAt) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "The virtual pump is not running." });
    }

    const stoppedAt = new Date();
    const elapsedMinutes = Math.max(
      0,
      (stoppedAt.getTime() - new Date(pump.startedAt).getTime()) / 60000
    );
    const flow = Number(pump.flowLpm);
    const waterUsed = round(elapsedMinutes * flow);

    await client.query(
      `UPDATE virtual_pump_state
       SET is_running = FALSE, last_updated_at = $3,
           water_used_litres = $4, auto_stop_at = NULL
       WHERE field_id = $1 AND user_id = $2`,
      [field.fieldId, req.user.id, stoppedAt, waterUsed]
    );

    await client.query(
      `INSERT INTO virtual_pump_sessions
         (field_id, user_id, action, started_at, stopped_at,
          flow_lpm, water_used_litres, schedule_id,
          planned_duration_minutes, runtime_minutes)
       VALUES ($1,$2,'stopped',$3,$4,$5,$6,$7,$8,$9)`,
      [field.fieldId, req.user.id, pump.startedAt, stoppedAt, flow, waterUsed,
        pump.scheduleId || null, pump.plannedDurationMinutes || null, round(elapsedMinutes)]
    );

    if (pump.scheduleId) {
      await client.query(
        `UPDATE irrigation_schedules
         SET simulation_status = 'stopped_early',
             simulation_stopped_at = $3,
             simulation_error = 'Pump simulation was stopped manually before automatic completion.'
         WHERE id = $1 AND field_id = $2 AND simulation_status = 'running'`,
        [pump.scheduleId, field.fieldId, stoppedAt]
      );
    }

    await client.query("COMMIT");
    return res.json({
      simulated: true,
      message: "Virtual pump stopped. No physical pump was controlled.",
      stoppedAt,
      runtimeMinutes: round(elapsedMinutes),
      waterUsedLitres: waterUsed
    });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Virtual pump stop error:", e.message);
    return res.status(500).json({ error: "Could not stop the virtual pump." });
  } finally {
    client.release();
  }
}

export async function virtualPumpHistory(req, res) {
  try {
    const field = await loadOwnedField(req.user.id, req.query.fieldId);
    if (!field) return res.status(404).json({ error: "Field not found." });

    const r = await pool.query(
      `SELECT id, action, started_at AS "startedAt",
              stopped_at AS "stoppedAt", flow_lpm AS "flowLpm",
              water_used_litres AS "waterUsedLitres",
              created_at AS "createdAt"
       FROM virtual_pump_sessions
       WHERE field_id = $1 AND user_id = $2
       ORDER BY created_at DESC LIMIT 30`,
      [field.fieldId, req.user.id]
    );

    return res.json({ simulated: true, sessions: r.rows });
  } catch (e) {
    console.error("Virtual pump history error:", e.message);
    return res.status(500).json({ error: "Could not load virtual pump history." });
  }
}


export async function startScheduledPumpSimulation(req, res) {
  const client = await pool.connect();
  let transactionOpen = false;

  try {
    const scheduleId = req.body?.scheduleId;

    if (!scheduleId) {
      return res.status(400).json({ error: "A schedule ID is required." });
    }

    await client.query("BEGIN");
    transactionOpen = true;

    const initial = await client.query(
      `SELECT field_id AS "fieldId"
       FROM irrigation_schedules
       WHERE id = $1 AND user_id = $2`,
      [scheduleId, req.user.id]
    );

    if (!initial.rowCount) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(404).json({ error: "Irrigation schedule not found." });
    }

    const fieldId = initial.rows[0].fieldId;

    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext($1))",
      [String(fieldId)]
    );

    const locked = await client.query(
      `SELECT id, user_id AS "userId", field_id AS "fieldId",
              farmer_status AS "farmerStatus",
              simulation_status AS "simulationStatus",
              simulation_requested_at AS "simulationRequestedAt",
              result
       FROM irrigation_schedules
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [scheduleId, req.user.id]
    );

    const schedule = locked.rows[0];

    if (!schedule ||
        schedule.farmerStatus !== "scheduled" ||
        schedule.simulationStatus !== "not_started" ||
        !schedule.simulationRequestedAt) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(409).json({
        error: "This schedule is not waiting to start. Refresh the irrigation schedule."
      });
    }

    const result = schedule.result || {};
    const flow = Number(result.pump?.flowLpm);
    const volume = Number(result.volumeLitres);
    const duration = Number(result.durationMinutes);

    if (!Number.isFinite(flow) || flow <= 0 ||
        !Number.isFinite(volume) || volume <= 0 ||
        !Number.isFinite(duration) || duration <= 0 ||
        duration > 720) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(409).json({
        error: "The approved pump flow, water quantity, or duration is invalid."
      });
    }

    const tank = await client.query(
      `SELECT water_level AS level, recorded_at AS "recordedAt"
       FROM sensor_readings
       WHERE field_id = $1
       ORDER BY recorded_at DESC
       LIMIT 1`,
      [fieldId]
    );

    const reading = tank.rows[0];
    const age = reading?.recordedAt
      ? Date.now() - new Date(reading.recordedAt).getTime()
      : Infinity;
    const level = reading?.level == null ? null : Number(reading.level);

    if (!Number.isFinite(age) || age < 0 || age > 6 * 60 * 60 * 1000) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(409).json({
        error: "Tank reading is missing or older than 6 hours. Save a fresh reading first."
      });
    }

    if (!Number.isFinite(level) || level < 15) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(409).json({
        error: "Tank level is below the 15% safety limit."
      });
    }

    const active = await client.query(
      `SELECT is_running
       FROM virtual_pump_state
       WHERE field_id = $1
       FOR UPDATE`,
      [fieldId]
    );

    if (active.rows[0]?.is_running) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(409).json({
        error: "A pump simulation is already running for this field."
      });
    }

    const now = new Date();
    const stopAt = new Date(now.getTime() + duration * 60000);

    await client.query(
      `INSERT INTO virtual_pump_state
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
         auto_stop_at = EXCLUDED.auto_stop_at`,
      [fieldId, req.user.id, now, flow, scheduleId, duration, volume, stopAt]
    );

    await client.query(
      `INSERT INTO virtual_pump_sessions
         (field_id, user_id, action, started_at, flow_lpm,
          schedule_id, planned_duration_minutes)
       VALUES ($1,$2,'started',$3,$4,$5,$6)`,
      [fieldId, req.user.id, now, flow, scheduleId, duration]
    );

    await client.query(
      `UPDATE irrigation_schedules
       SET simulation_status = 'running',
           simulation_started_at = $2,
           simulation_error = NULL
       WHERE id = $1 AND simulation_status = 'not_started'`,
      [scheduleId, now]
    );

    await client.query("COMMIT");
    transactionOpen = false;

    return res.json({
      simulated: true,
      message: "Pump simulation started. It will stop automatically at the approved limit. No physical pump is connected.",
      startedAt: now,
      flowLpm: flow,
      volumeLitres: volume,
      durationMinutes: duration
    });
  } catch (error) {
    if (transactionOpen) {
      await client.query("ROLLBACK").catch(() => {});
    }
    console.error("Scheduled pump simulation start error:", error.message);
    return res.status(500).json({
      error: "Could not start the scheduled pump simulation."
    });
  } finally {
    client.release();
  }
}
