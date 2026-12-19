import test from "node:test";
import assert from "node:assert/strict";
import { describeMigrationError, migrationFailure } from "../src/services/migrationDiagnostics.js";

test("reports nested connection codes when the outer message is empty", () => {
  const cause = new AggregateError([Object.assign(new Error("private connection detail"), { code: "ECONNREFUSED" })], "");
  const text = describeMigrationError(migrationFailure("base tables", cause));
  assert.match(text, /base tables: ECONNREFUSED/);
  assert.doesNotMatch(text, /private connection detail/);
});

test("omits raw messages and unrecognized codes", () => {
  const text = describeMigrationError(Object.assign(new Error("private value"), { code: "private value" }));
  assert.equal(text, "migration startup: No recognized error code available");
});

test("reports recognized SQL errors without raw messages", () => {
  const text = describeMigrationError(migrationFailure("indexes", Object.assign(new Error("private row"), { code: "23505" })));
  assert.match(text, /23505/);
  assert.doesNotMatch(text, /private row/);
});

test("includes an unmapped PostgreSQL code without its message", () => {
  const text = describeMigrationError(migrationFailure("base tables", Object.assign(new Error("private detail"), { code: "0A000" })));
  assert.match(text, /0A000: PostgreSQL error/);
  assert.doesNotMatch(text, /private detail/);
});
