import test from "node:test";
import assert from "node:assert/strict";
import { validateField } from "../src/controllers/farmsController.js";
import { buildAlerts } from "../src/controllers/alertsController.js";

const field = (overrides = {}) => ({
  fieldId: "55555555-5555-4555-8555-555555555551",
  fieldName: "North",
  crop: "cotton",
  soilType: "loam",
  growthStage: "mid",
  irrigationMethod: "drip",
  sensorId: "SOIL-001",
  sensorStatus: "active",
  soilMoisture: 25,
  recordedAt: new Date().toISOString(),
  waterLevel: 70,
  batteryLevel: 80,
  ...overrides
});

test("per-field moisture thresholds require a valid paired range", () => {
  assert.deepEqual(validateField({ soilMoistureAlertLow: 20, soilMoistureAlertHigh: 80 }, { partial: true }).errors, []);
  assert.ok(validateField({ soilMoistureAlertLow: 80, soilMoistureAlertHigh: 20 }, { partial: true }).errors.some((error) => /low.*less than the high/i.test(error)));
  assert.ok(validateField({ soilMoistureAlertLow: 20 }, { partial: true }).errors.length === 0, "partial updates are checked against the stored counterpart in updateField");
  assert.ok(validateField({ soilMoistureAlertLow: 20 }, { partial: false }).errors.some((error) => /both.*thresholds/i.test(error)));
});

test("custom moisture thresholds trigger per-field low and high alerts", () => {
  const low = buildAlerts([field({ soilMoistureAlertLow: 30, soilMoistureAlertHigh: 80 })]);
  assert.ok(low.some((alert) => alert.code === "moist_custom_low"));
  assert.ok(!low.some((alert) => alert.code === "moist_low" || alert.code === "moist_crit"));

  const high = buildAlerts([field({ soilMoisture: 85, soilMoistureAlertLow: 30, soilMoistureAlertHigh: 80 })]);
  assert.ok(high.some((alert) => alert.code === "moist_custom_high"));
});

test("default crop-soil alerts remain active and ML disagreement adds a review alert", () => {
  const defaultAlerts = buildAlerts([field({ soilMoisture: 10 })]);
  assert.ok(defaultAlerts.some((alert) => alert.code === "moist_crit"));
  assert.ok(defaultAlerts.every((alert) => alert.crop === "cotton" && alert.soilMoisture === 10 && alert.moistureStatus === "CRITICAL_LOW"));

  const mlAlerts = buildAlerts([field({ soilMoisture: 25, mlStatus: "differs", mlPredictedMm: 35, engineGrossMm: 14 })]);
  const disagreement = mlAlerts.find((alert) => alert.code === "ml_disagreement");
  assert.ok(disagreement);
  assert.equal(disagreement.moistureStatus, "OPTIMAL");
  assert.match(disagreement.message, /safety calculation remains authoritative/i);
});
