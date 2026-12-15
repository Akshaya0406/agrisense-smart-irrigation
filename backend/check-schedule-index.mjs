import pool from "./src/services/db.js";

try {
  const result = await pool.query(
    "SELECT indexname, indexdef FROM pg_indexes WHERE tablename = $1 AND indexname = $2",
    ["irrigation_schedules", "idx_sched_field_reading_unique"]
  );

  console.log("\n--- DATABASE INDEX DEFINITION ---");
  console.log(JSON.stringify(result.rows, null, 2));
} catch (error) {
  console.error("Database query failed:", error.message);
} finally {
  await pool.end();
}
