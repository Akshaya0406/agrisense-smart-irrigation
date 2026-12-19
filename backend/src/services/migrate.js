import pool from "./db.js";
import { describeMigrationError, migrationFailure } from "./migrationDiagnostics.js";

/**
 * Safe, additive, idempotent migrations. Nothing is dropped or deleted.
 * Each step runs in its own transaction so one optional step (for example
 * TimescaleDB) failing can never roll back the others -- the previous version
 * ran everything in ONE transaction and re-ran an ALTER TYPE on the hypertable
 * time column at every start, which made later steps silently roll back.
 */
async function step(name, sql, { optional = false } = {}) {
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query(sql);
    await client.query("COMMIT");
    console.log(`  [ok] ${name}`);
    return true;
  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    const failure = migrationFailure(name, err);
    console.error(`  [${optional && client ? "skipped" : "FAILED"}] ${describeMigrationError(failure)}`);
    if (!optional || !client) throw failure;
    return false;
  } finally {
    client?.release();
  }
}

export async function runMigrations() {
  console.log("Running AgriSense database migrations (additive only)...");

  await step("base tables", `
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name VARCHAR(255) NOT NULL,
      email VARCHAR(255) UNIQUE NOT NULL,
      mobile VARCHAR(50),
      password_hash TEXT NOT NULL,
      preferred_language VARCHAR(10) DEFAULT 'en',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS farms (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      farmer_name VARCHAR(255) NOT NULL,
      farmer_email VARCHAR(255),
      phone VARCHAR(50),
      farm_name VARCHAR(255) NOT NULL,
      location TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS fields (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      farm_id UUID NOT NULL REFERENCES farms(id) ON DELETE CASCADE,
      field_name VARCHAR(255) NOT NULL,
      area NUMERIC NOT NULL,
      area_unit VARCHAR(50) DEFAULT 'acre',
      crop VARCHAR(100) NOT NULL,
      soil_type VARCHAR(100),
      planting_date DATE,
      sensor_id VARCHAR(100) UNIQUE NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS sensor_readings (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      field_id UUID NOT NULL REFERENCES fields(id) ON DELETE CASCADE,
      sensor_id VARCHAR(100) NOT NULL,
      soil_moisture NUMERIC NOT NULL,
      soil_temperature NUMERIC, air_temperature NUMERIC, humidity NUMERIC,
      water_level NUMERIC, rainfall NUMERIC, battery_level NUMERIC,
      normalized_status VARCHAR(50), notes TEXT,
      source VARCHAR(50) DEFAULT 'manual',
      recorded_at TIMESTAMPTZ DEFAULT NOW(),
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS weather_history (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      location TEXT NOT NULL,
      provider VARCHAR(80) NOT NULL,
      temperature NUMERIC, humidity NUMERIC, rainfall_mm NUMERIC, rain_probability NUMERIC,
      condition TEXT,
      observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      payload JSONB
    );`);

  // Columns the previous code expected but the schema never had (weather_history mismatch) + new features.
  await step("additive columns", `
    ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
    ALTER TABLE farms ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE CASCADE;
    ALTER TABLE farms ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION;
    ALTER TABLE farms ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;
    ALTER TABLE fields ADD COLUMN IF NOT EXISTS growth_stage VARCHAR(30);
    ALTER TABLE fields ADD COLUMN IF NOT EXISTS irrigation_method VARCHAR(30);
    ALTER TABLE fields ADD COLUMN IF NOT EXISTS pump_flow_rate NUMERIC;
    ALTER TABLE fields ADD COLUMN IF NOT EXISTS pump_flow_unit VARCHAR(10);
    ALTER TABLE fields ADD COLUMN IF NOT EXISTS sensor_status VARCHAR(20) NOT NULL DEFAULT 'active';
    ALTER TABLE fields ADD COLUMN IF NOT EXISTS ingest_key_hash TEXT;
    ALTER TABLE sensor_readings ADD COLUMN IF NOT EXISTS battery_level NUMERIC;
    ALTER TABLE sensor_readings ADD COLUMN IF NOT EXISTS normalized_status VARCHAR(50);
      ALTER TABLE sensor_readings ADD COLUMN IF NOT EXISTS field_water_depth_cm NUMERIC;
    ALTER TABLE weather_history ADD COLUMN IF NOT EXISTS farm_id UUID;
    ALTER TABLE weather_history ADD COLUMN IF NOT EXISTS field_id UUID;
    ALTER TABLE weather_history ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION;
    ALTER TABLE weather_history ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;`);

  // Relax NOT NULL on optional readings (idempotent).
  await step("optional reading columns nullable", `
    ALTER TABLE sensor_readings
      ALTER COLUMN soil_temperature DROP NOT NULL, ALTER COLUMN air_temperature DROP NOT NULL,
      ALTER COLUMN humidity DROP NOT NULL, ALTER COLUMN water_level DROP NOT NULL,
      ALTER COLUMN rainfall DROP NOT NULL, ALTER COLUMN battery_level DROP NOT NULL;`, { optional: true });

  // Convert legacy timestamp-without-tz columns ONLY when they still are that type.
  // (Old code ran this on every start; on an already-TIMESTAMPTZ column it silently
  //  shifted every stored time by the session timezone offset.)
  for (const [table, col] of [["sensor_readings", "recorded_at"], ["sensor_readings", "created_at"],
    ["farms", "created_at"], ["fields", "created_at"], ["users", "created_at"], ["password_reset_tokens", "expires_at"],
    ["password_reset_tokens", "used_at"], ["password_reset_tokens", "created_at"]]) {
    await step(`timestamptz ${table}.${col}`, `
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
                   AND table_name = '${table}' AND column_name = '${col}' AND data_type = 'timestamp without time zone') THEN
          EXECUTE 'ALTER TABLE ${table} ALTER COLUMN ${col} TYPE TIMESTAMPTZ USING ${col} AT TIME ZONE ''UTC''';
        END IF;
      END $$;`, { optional: true });
  }

  // Claim farms by matching registered farmer email before schedule ownership backfill.
  await step("claim farms by matching email", `
    UPDATE farms f SET user_id = u.id FROM users u
    WHERE f.user_id IS NULL AND f.farmer_email IS NOT NULL
      AND LOWER(TRIM(f.farmer_email)) = LOWER(TRIM(u.email));`);

  // Compatibility migration for legacy schedule table; preserve old records and columns.
  await step("irrigation_schedules compatibility migration", `
    CREATE TABLE IF NOT EXISTS irrigation_schedules (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID REFERENCES users(id) ON DELETE CASCADE,
      farm_id UUID REFERENCES farms(id) ON DELETE SET NULL, field_id UUID NOT NULL REFERENCES fields(id) ON DELETE CASCADE,
      reading_id UUID, reading_recorded_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      decision_status VARCHAR(30), action VARCHAR(20), needs_irrigation BOOLEAN DEFAULT FALSE,
      gross_mm NUMERIC, net_mm NUMERIC, volume_litres NUMERIC, duration_minutes NUMERIC, flow_lpm NUMERIC,
      start_at TIMESTAMPTZ, weather_source VARCHAR(30), ml_status VARCHAR(20), ml_predicted_mm NUMERIC,
      farmer_status VARCHAR(30) DEFAULT 'recommended', explanation TEXT, result JSONB DEFAULT '{}'::jsonb
    );
    ALTER TABLE irrigation_schedules
      ADD COLUMN IF NOT EXISTS user_id UUID, ADD COLUMN IF NOT EXISTS farm_id UUID,
      ADD COLUMN IF NOT EXISTS reading_id UUID, ADD COLUMN IF NOT EXISTS reading_recorded_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS decision_status VARCHAR(30), ADD COLUMN IF NOT EXISTS action VARCHAR(20),
      ADD COLUMN IF NOT EXISTS needs_irrigation BOOLEAN DEFAULT FALSE, ADD COLUMN IF NOT EXISTS gross_mm NUMERIC,
      ADD COLUMN IF NOT EXISTS net_mm NUMERIC, ADD COLUMN IF NOT EXISTS volume_litres NUMERIC,
      ADD COLUMN IF NOT EXISTS flow_lpm NUMERIC, ADD COLUMN IF NOT EXISTS start_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS weather_source VARCHAR(30), ADD COLUMN IF NOT EXISTS ml_status VARCHAR(20),
      ADD COLUMN IF NOT EXISTS ml_predicted_mm NUMERIC, ADD COLUMN IF NOT EXISTS farmer_status VARCHAR(30) DEFAULT 'recommended',
      ADD COLUMN IF NOT EXISTS explanation TEXT, ADD COLUMN IF NOT EXISTS result JSONB DEFAULT '{}'::jsonb;
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='irrigation_schedules' AND column_name='farmer_email') THEN ALTER TABLE irrigation_schedules ALTER COLUMN farmer_email DROP NOT NULL; END IF;
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='irrigation_schedules' AND column_name='status') THEN ALTER TABLE irrigation_schedules ALTER COLUMN status DROP NOT NULL; END IF;
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='irrigation_schedules' AND column_name='recommended_liters') THEN ALTER TABLE irrigation_schedules ALTER COLUMN recommended_liters DROP NOT NULL; END IF;
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='irrigation_schedules' AND column_name='scheduled_for') THEN ALTER TABLE irrigation_schedules ALTER COLUMN scheduled_for DROP NOT NULL; END IF;
    END $$;
    UPDATE irrigation_schedules s SET farm_id=f.id, user_id=f.user_id FROM fields fld JOIN farms f ON f.id=fld.farm_id
      WHERE s.field_id=fld.id AND (s.farm_id IS NULL OR s.user_id IS NULL);
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='irrigation_schedules' AND column_name='status') THEN
        EXECUTE 'UPDATE irrigation_schedules SET decision_status=COALESCE(decision_status,status,''legacy'') WHERE decision_status IS NULL';
        EXECUTE 'UPDATE irrigation_schedules SET action=CASE WHEN recommended_liters>0 THEN ''irrigate'' ELSE ''wait'' END WHERE action IS NULL';
        EXECUTE 'UPDATE irrigation_schedules SET needs_irrigation=(recommended_liters>0)';
        EXECUTE $sql$UPDATE irrigation_schedules SET result=jsonb_build_object('legacyStatus',status,'recommendedLiters',recommended_liters,'durationMinutes',duration_minutes,'scheduledFor',scheduled_for,'reason',reason,'weatherProbability',weather_probability,'expectedRainMm',expected_rain_mm) WHERE result IS NULL OR result='{}'::jsonb$sql$;
      END IF;
    END $$;
    UPDATE irrigation_schedules SET decision_status=COALESCE(decision_status,'legacy'), action=COALESCE(action,'wait'),
      needs_irrigation=COALESCE(needs_irrigation,FALSE), farmer_status=COALESCE(farmer_status,'recommended'), result=COALESCE(result,'{}'::jsonb);
    ALTER TABLE irrigation_schedules ALTER COLUMN decision_status SET NOT NULL, ALTER COLUMN action SET NOT NULL,
      ALTER COLUMN needs_irrigation SET DEFAULT FALSE, ALTER COLUMN needs_irrigation SET NOT NULL,
      ALTER COLUMN farmer_status SET DEFAULT 'recommended', ALTER COLUMN farmer_status SET NOT NULL,
      ALTER COLUMN result SET DEFAULT '{}'::jsonb, ALTER COLUMN result SET NOT NULL;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='irrigation_schedules'::regclass AND conname='irrigation_schedules_user_id_fkey') THEN ALTER TABLE irrigation_schedules ADD CONSTRAINT irrigation_schedules_user_id_fkey FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='irrigation_schedules'::regclass AND conname='irrigation_schedules_farm_id_fkey') THEN ALTER TABLE irrigation_schedules ADD CONSTRAINT irrigation_schedules_farm_id_fkey FOREIGN KEY(farm_id) REFERENCES farms(id) ON DELETE SET NULL; END IF;
    END $$;
    DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM irrigation_schedules WHERE user_id IS NULL) THEN ALTER TABLE irrigation_schedules ALTER COLUMN user_id SET NOT NULL; ELSE RAISE NOTICE 'Historical schedules without verified owners remain nullable'; END IF; END $$;
    CREATE INDEX IF NOT EXISTS idx_sched_field_time ON irrigation_schedules(field_id,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sched_user ON irrigation_schedules(user_id);
  `);

  // ---- Week 3-4 additions (all additive / idempotent; nothing is dropped or deleted) ----------------------------------------
  // Field identity: auto-generated, non-editable code (FLD-01001 ...) + optional nickname.
  await step("field code and nickname", `
    CREATE SEQUENCE IF NOT EXISTS field_code_seq START 1001;
    ALTER TABLE fields ADD COLUMN IF NOT EXISTS field_code VARCHAR(20);
    ALTER TABLE fields ADD COLUMN IF NOT EXISTS nickname VARCHAR(120);
    UPDATE fields SET field_code = 'FLD-' || LPAD(nextval('field_code_seq')::text, 5, '0') WHERE field_code IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_fields_code ON fields(field_code);
    ALTER TABLE fields ALTER COLUMN field_code SET DEFAULT ('FLD-' || LPAD(nextval('field_code_seq')::text, 5, '0'));`);

  await step("rice water-management configuration", `
    ALTER TABLE fields ADD COLUMN IF NOT EXISTS rice_management_strategy VARCHAR(40);
    ALTER TABLE fields ADD COLUMN IF NOT EXISTS rice_trigger_depth_cm NUMERIC;
    ALTER TABLE fields ADD COLUMN IF NOT EXISTS rice_target_depth_cm NUMERIC;
    ALTER TABLE fields ADD COLUMN IF NOT EXISTS moisture_alert_low NUMERIC;
    ALTER TABLE fields ADD COLUMN IF NOT EXISTS moisture_alert_high NUMERIC;
    ALTER TABLE sensor_readings ADD COLUMN IF NOT EXISTS field_water_measurement_type VARCHAR(40);`);

  // Confirmation tracking on schedules.
  await step("schedule confirmation columns", `
    ALTER TABLE irrigation_schedules ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ;
    ALTER TABLE irrigation_schedules ADD COLUMN IF NOT EXISTS status_updated_at TIMESTAMPTZ;
    ALTER TABLE irrigation_schedules ADD COLUMN IF NOT EXISTS farmer_note TEXT;
    ALTER TABLE irrigation_schedules ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1;`);

  await step("notification preferences and push subscriptions", `
    CREATE TABLE IF NOT EXISTS notification_preferences (
      user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      push_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      sms_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      email_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      critical_only BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS notification_delivery_log (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      channel VARCHAR(20) NOT NULL,
      alert_key TEXT,
      status VARCHAR(20) NOT NULL,
      provider_message TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);
    CREATE INDEX IF NOT EXISTS idx_notification_log_user_time ON notification_delivery_log(user_id, created_at DESC);`);

  await step("notification contact destinations", `
    ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS sms_number VARCHAR(50);
    ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS email_address VARCHAR(254);`);
  await step("notification delivery tracking columns", `
    ALTER TABLE notification_delivery_log ADD COLUMN IF NOT EXISTS provider_message_id VARCHAR(255);
    ALTER TABLE notification_delivery_log ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
    ALTER TABLE notification_delivery_log ADD COLUMN IF NOT EXISTS notification_type VARCHAR(40);
    ALTER TABLE notification_delivery_log ADD COLUMN IF NOT EXISTS message_text TEXT;
    ALTER TABLE notification_delivery_log ADD COLUMN IF NOT EXISTS recipient TEXT;
    CREATE INDEX IF NOT EXISTS idx_notification_log_provider_message ON notification_delivery_log(provider_message_id);`);

  await step("notification status value capacity", `
    ALTER TABLE notification_delivery_log ALTER COLUMN status TYPE VARCHAR(32);`);

  await step("field soil-moisture alert threshold constraints", `
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='fields'::regclass AND conname='fields_moisture_alert_range_check') THEN
        ALTER TABLE fields ADD CONSTRAINT fields_moisture_alert_range_check CHECK (
          (moisture_alert_low IS NULL AND moisture_alert_high IS NULL) OR
          (moisture_alert_low BETWEEN 0 AND 100 AND moisture_alert_high BETWEEN 0 AND 100 AND moisture_alert_low < moisture_alert_high)
        );
      END IF;
    END $$;`);

  // ROOT CAUSE of "Update advice" failing: generateSchedule() uses ON CONFLICT (field_id, reading_id) WHERE reading_id IS NOT NULL,
  // which Postgres only accepts when this exact partial unique index exists. Old duplicates would make the index impossible to build,
  // so older duplicates only lose their reading link (the schedule rows themselves are kept as history).
  await step("de-duplicate schedules per reading (keeps rows)", `
    WITH ranked AS (
      SELECT id, ROW_NUMBER() OVER (
        PARTITION BY field_id, reading_id
        ORDER BY (farmer_status IN ('scheduled','farmer_confirmed_done')) DESC, created_at DESC, id) AS rn
      FROM irrigation_schedules WHERE reading_id IS NOT NULL)
    UPDATE irrigation_schedules s SET reading_id = NULL FROM ranked r WHERE s.id = r.id AND r.rn > 1;`);
  await step("unique schedule per field and reading", `
    CREATE UNIQUE INDEX IF NOT EXISTS idx_sched_field_reading_unique ON irrigation_schedules (field_id, reading_id) WHERE reading_id IS NOT NULL;`);

  // Persistent model-training history (the ML service also keeps runs/*.json; this survives restarts of that service).
  await step("ml_training_runs", `
    CREATE TABLE IF NOT EXISTS ml_training_runs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      requested_by UUID REFERENCES users(id) ON DELETE SET NULL,
      options JSONB NOT NULL DEFAULT '{}'::jsonb,
      status VARCHAR(20) NOT NULL DEFAULT 'started',
      stage VARCHAR(30), percent INTEGER NOT NULL DEFAULT 0, message TEXT, error TEXT,
      model_version VARCHAR(60), metrics JSONB,
      started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), finished_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
    CREATE INDEX IF NOT EXISTS idx_ml_runs_started ON ml_training_runs (started_at DESC);`);

  // Virtual IoT: software-only pump state and session history.
  await step("virtual IoT pump simulation tables", `
    CREATE TABLE IF NOT EXISTS virtual_pump_state (
      field_id UUID PRIMARY KEY REFERENCES fields(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      is_running BOOLEAN NOT NULL DEFAULT FALSE,
      started_at TIMESTAMPTZ,
      last_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      flow_lpm NUMERIC,
      water_used_litres NUMERIC NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS virtual_pump_sessions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      field_id UUID NOT NULL REFERENCES fields(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      action VARCHAR(10) NOT NULL CHECK (action IN ('started','stopped')),
      started_at TIMESTAMPTZ NOT NULL,
      stopped_at TIMESTAMPTZ,
      flow_lpm NUMERIC,
      water_used_litres NUMERIC NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE virtual_pump_state
      ADD COLUMN IF NOT EXISTS schedule_id UUID REFERENCES irrigation_schedules(id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS planned_duration_minutes NUMERIC,
      ADD COLUMN IF NOT EXISTS planned_volume_litres NUMERIC;

    ALTER TABLE virtual_pump_sessions
      ADD COLUMN IF NOT EXISTS schedule_id UUID REFERENCES irrigation_schedules(id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS planned_duration_minutes NUMERIC,
      ADD COLUMN IF NOT EXISTS runtime_minutes NUMERIC;
    CREATE INDEX IF NOT EXISTS idx_virtual_pump_sessions_field
      ON virtual_pump_sessions(field_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_virtual_pump_sessions_user
      ON virtual_pump_sessions(user_id, created_at DESC);
  `);
  // Track the lifecycle of schedule-linked pump simulations.
  await step("scheduled irrigation simulation lifecycle", `
    ALTER TABLE irrigation_schedules
      ADD COLUMN IF NOT EXISTS simulation_status VARCHAR(20) NOT NULL DEFAULT 'not_started',
      ADD COLUMN IF NOT EXISTS simulation_requested_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS simulation_started_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS simulation_stopped_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS simulation_error TEXT;

    ALTER TABLE virtual_pump_state
      ADD COLUMN IF NOT EXISTS auto_stop_at TIMESTAMPTZ;

    CREATE INDEX IF NOT EXISTS idx_irrigation_simulation_due
      ON irrigation_schedules(farmer_status, start_at)
      WHERE simulation_status = 'not_started';
  `);

  await step("indexes", `
    CREATE INDEX IF NOT EXISTS idx_farms_user ON farms(user_id);
    CREATE INDEX IF NOT EXISTS idx_fields_farm ON fields(farm_id);
    CREATE INDEX IF NOT EXISTS idx_fields_sensor ON fields(UPPER(sensor_id));
    CREATE INDEX IF NOT EXISTS idx_readings_field_time ON sensor_readings(field_id, recorded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_readings_sensor_time ON sensor_readings(sensor_id, recorded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_weather_field_time ON weather_history(field_id, observed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_weather_history_location_time ON weather_history(LOWER(location), observed_at DESC);`);


  // Duplicate-protection for readings (must include the time column on a hypertable).
  await step("unique reading per sensor/time", `
    CREATE UNIQUE INDEX IF NOT EXISTS uq_readings_field_sensor_time ON sensor_readings(field_id, sensor_id, recorded_at);`, { optional: true });

  // TimescaleDB (optional).
  try {
    const ext = await pool.query(`SELECT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name='timescaledb') AS a`);
    if (ext.rows[0]?.a) {
      await step("timescaledb extension", `CREATE EXTENSION IF NOT EXISTS timescaledb`, { optional: true });
      const ht = await pool.query(`SELECT EXISTS (SELECT 1 FROM timescaledb_information.hypertables
        WHERE hypertable_schema = current_schema() AND hypertable_name='sensor_readings') AS e`);
      if (!ht.rows[0]?.e) {
        await step("sensor_readings hypertable", `
          DO $$ DECLARE pk TEXT; BEGIN
            SELECT conname INTO pk FROM pg_constraint WHERE conrelid='sensor_readings'::regclass AND contype='p';
            IF pk IS NOT NULL THEN EXECUTE format('ALTER TABLE sensor_readings DROP CONSTRAINT %I', pk); END IF;
            ALTER TABLE sensor_readings ADD CONSTRAINT sensor_readings_pkey PRIMARY KEY (id, recorded_at);
            PERFORM create_hypertable('sensor_readings','recorded_at', if_not_exists => TRUE, migrate_data => TRUE);
          END $$;`, { optional: true });
      }
    } else console.log("  TimescaleDB not available; using plain PostgreSQL storage.");
  } catch (e) { console.warn("  TimescaleDB check skipped:", describeMigrationError(migrationFailure("TimescaleDB check", e))); }

  const orphan = await pool.query("SELECT COUNT(*)::int AS n FROM farms WHERE user_id IS NULL").catch(() => null);
  if (orphan?.rows[0]?.n) {
    console.warn(`  NOTE: ${orphan.rows[0].n} existing farm record(s) have no owner (their stored email matches no registered account). They are hidden from every user until assigned. See docs/SECURITY_AND_DATA_OWNERSHIP.md.`);
  }
  console.log("Database migrations finished.");
}

