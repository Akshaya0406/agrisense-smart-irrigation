/**
 * Verifies YOUR PostgreSQL database is ready for the irrigation scheduler. Read-only: every write test runs inside a transaction that is ROLLED BACK.
 *   cd backend && npm run verify:db        (start the backend once first so migrations have run)
 */
import "../src/services/env.js";
import pool from "../src/services/db.js";

const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); };
const client = await pool.connect();
try {
  const idx = await client.query("SELECT indexdef FROM pg_indexes WHERE tablename = 'irrigation_schedules' AND indexname = 'idx_sched_field_reading_unique'");
  check("unique index idx_sched_field_reading_unique exists", idx.rowCount === 1, idx.rows[0]?.indexdef ?? "missing - start the backend so migrations run");
  const dup = await client.query("SELECT COUNT(*)::int AS n FROM (SELECT 1 FROM irrigation_schedules WHERE reading_id IS NOT NULL GROUP BY field_id, reading_id HAVING COUNT(*) > 1) d");
  check("no duplicate schedules per (field, reading)", dup.rows[0].n === 0, `${dup.rows[0].n} duplicated groups`);
  const cols = await client.query("SELECT table_name, column_name FROM information_schema.columns WHERE (table_name = 'fields' AND column_name IN ('field_code','nickname')) OR (table_name = 'irrigation_schedules' AND column_name IN ('confirmed_at','status_updated_at','farmer_note','revision'))");
  check("new columns present (field_code, nickname, confirmed_at, status_updated_at, farmer_note, revision)", cols.rowCount === 6, `${cols.rowCount}/6 found`);
  const codes = await client.query("SELECT COUNT(*)::int AS missing FROM fields WHERE field_code IS NULL");
  check("every field has an auto-generated Field ID", codes.rows[0].missing === 0, `${codes.rows[0].missing} without`);
  check("ml_training_runs table exists", (await client.query("SELECT to_regclass('public.ml_training_runs') AS t")).rows[0].t !== null);

  const f = await client.query("SELECT fld.id AS field_id, fld.farm_id, f.user_id FROM fields fld JOIN farms f ON f.id = fld.farm_id LIMIT 1");
  if (!f.rowCount) console.log("SKIP  upsert test (register a field first)");
  else {
    const { field_id, farm_id, user_id } = f.rows[0];
    const rid = (await client.query("SELECT gen_random_uuid() AS id")).rows[0].id;
    const sql = `INSERT INTO irrigation_schedules (user_id, farm_id, field_id, reading_id, reading_recorded_at, decision_status, action, needs_irrigation, gross_mm, net_mm, volume_litres,
        duration_minutes, flow_lpm, start_at, weather_source, ml_status, ml_predicted_mm, explanation, result)
      VALUES ($1,$2,$3,$4,NOW(),'irrigate','irrigate',true,10,8,1000,30,100,NOW(),'live','agrees',10,'self-test','{}'::jsonb)
      ON CONFLICT (field_id, reading_id) WHERE reading_id IS NOT NULL
      DO UPDATE SET volume_litres = EXCLUDED.volume_litres + 1, revision = irrigation_schedules.revision + 1
      WHERE irrigation_schedules.farmer_status <> 'farmer_confirmed_done' RETURNING revision`;
    await client.query("BEGIN");
    try {
      const a = await client.query(sql, [user_id, farm_id, field_id, rid]);
      const b = await client.query(sql, [user_id, farm_id, field_id, rid]);   // same reading again = the "Update advice" case
      const n = await client.query("SELECT COUNT(*)::int AS n FROM irrigation_schedules WHERE field_id = $1 AND reading_id = $2", [field_id, rid]);
      check("regenerating from the same reading updates one row (no duplicate-key error)", a.rows[0].revision === 1 && b.rows[0].revision === 2 && n.rows[0].n === 1, `revision ${a.rows[0].revision} -> ${b.rows[0].revision}, rows ${n.rows[0].n}`);
    } catch (e) { check("same-reading upsert", false, e.message); }
    finally { await client.query("ROLLBACK"); }
  }
} catch (e) { console.error("Verification error:", e.message); results.push(false); }
finally { client.release(); await pool.end(); }
console.log(results.every(Boolean) ? "\nAll checks passed." : "\nSome checks FAILED - see above.");
process.exitCode = results.every(Boolean) ? 0 : 1;
