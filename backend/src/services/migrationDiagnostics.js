// Only fixed descriptions and recognized codes are written to deployment logs.
const descriptions = {
  ECONNREFUSED: "Database connection refused",
  ETIMEDOUT: "Database connection timed out",
  ENOTFOUND: "Database hostname could not be resolved",
  EAI_AGAIN: "Database hostname lookup temporarily failed",
  ECONNRESET: "Database connection was reset",
  EPIPE: "Database connection closed unexpectedly",
  "28P01": "Database rejected the connection credentials",
  "3D000": "Database does not exist",
  "42501": "Database operation lacks permission",
  "42P01": "Required database table does not exist",
  "42703": "Required database column does not exist",
  "42601": "Database rejected migration SQL syntax",
  "23505": "Database uniqueness constraint failed",
  "23503": "Database foreign key constraint failed",
  "57P01": "Database server terminated the connection"
};

class MigrationFailure extends Error {
  constructor(stage, cause) {
    super("Database migration failed", { cause });
    this.migrationStage = stage;
  }
}

export function migrationFailure(stage, cause) {
  return new MigrationFailure(stage, cause);
}

export function describeMigrationError(error) {
  const codes = new Set();
  const seen = new Set();
  function visit(value, depth) {
    if (!value || typeof value !== "object" || depth > 4 || seen.has(value)) return;
    seen.add(value);
    if (typeof value.code === "string" && (Object.hasOwn(descriptions, value.code) || /^(?:[0-9][0-9A-Z]|P0|XX|HV|F0|XA)[0-9A-Z]{3}$/.test(value.code))) codes.add(value.code);
    visit(value.cause, depth + 1);
    if (Array.isArray(value.errors)) value.errors.slice(0, 8).forEach(item => visit(item, depth + 1));
  }
  visit(error, 0);
  const stage = error instanceof MigrationFailure ? error.migrationStage : "migration startup";
  const details = [...codes].map(code => `${code}: ${descriptions[code] ?? "PostgreSQL error"}`);
  return `${stage}: ${details.length ? details.join("; ") : "No recognized error code available"}`;
}
