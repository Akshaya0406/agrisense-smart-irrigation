import test from "node:test";
import assert from "node:assert/strict";
import { optimizeIrrigationSlots, validateSelectedStart } from "../src/services/scheduleOptimizer.js";

const NOW = new Date("2026-12-01T00:00:00.000Z");
const pump = { flowLpm: 100, pumpStatus: "ok", volumeLitres: 12000, timezone: "Asia/Kolkata", now: NOW };

test("runtime above 12 hours or invalid pump flow is never approved", () => {
  const tooLong = optimizeIrrigationSlots({ ...pump, volumeLitres: 80000 });
  assert.equal(tooLong.status, "review_required");
  assert.equal(tooLong.slots.length, 0);
  assert.match(tooLong.message, /12-hour safety limit/);

  for (const [pumpStatus, flowLpm] of [["invalid", null], ["not_configured", null], ["ok", 0]]) {
    const result = optimizeIrrigationSlots({ ...pump, pumpStatus, flowLpm });
    assert.equal(result.status, "review_required");
    assert.equal(result.slots.length, 0);
  }
});

test("slots preserve agronomy water volume, calculate measured-flow duration, and rank clearer weather first", () => {
  const result = optimizeIrrigationSlots({
    ...pump,
    forecast: [
      { date: "2026-12-01", rainProbability: 90, expectedRainMm: 8, rainAmount: 10, tempMax: 34, condition: "Rain" },
      { date: "2026-12-02", rainProbability: 5, expectedRainMm: 0, rainAmount: 0, tempMax: 28, condition: "Clear" }
    ]
  });
  assert.equal(result.status, "optimized");
  assert.equal(result.volumeLitres, 12000);
  assert.equal(result.durationMinutes, 120);
  assert.ok(result.slots.length > 1);
  assert.equal(result.recommendedSlot.date, "2026-12-02");
  assert.equal(result.recommendedSlot.waterLitres, 12000);
  assert.match(result.recommendedSlot.reason, /cooler morning|evening window/);
  assert.match(result.recommendedSlot.weatherSummary, /Clear/);
  assert.ok(result.slots.every((slot) => new Date(slot.endAt) - new Date(slot.startAt) === 120 * 60000));
});

test("forecast wind lowers slot rank, especially for sprinkler irrigation", () => {
  const conditions = { date: "2026-12-01", rainProbability: 0, expectedRainMm: 0, rainAmount: 0, tempMax: 28 };
  const windy = optimizeIrrigationSlots({ ...pump, forecast: [{ ...conditions, windSpeed: 8 }], irrigationMethod: "sprinkler" });
  const calm = optimizeIrrigationSlots({ ...pump, forecast: [{ ...conditions, windSpeed: 0 }], irrigationMethod: "sprinkler" });
  const windyMorning = windy.slots.find((slot) => slot.date === "2026-12-01" && slot.name === "Morning");
  const calmMorning = calm.slots.find((slot) => slot.date === "2026-12-01" && slot.name === "Morning");
  assert.ok(calmMorning.score > windyMorning.score);
  assert.match(windyMorning.reason, /wind/i);
});

test("existing irrigations are avoided and no full-window fit is reported explicitly", () => {
  const first = optimizeIrrigationSlots(pump).recommendedSlot;
  const conflict = optimizeIrrigationSlots({
    ...pump,
    existingSessions: [{ startAt: first.startAt, durationMinutes: 120 }]
  });
  assert.equal(conflict.status, "optimized");
  assert.ok(conflict.slots.every((slot) => slot.startAt !== first.startAt));

  const tooLongForCoolWindows = optimizeIrrigationSlots({ ...pump, volumeLitres: 40000 });
  assert.equal(tooLongForCoolWindows.status, "no_suitable_slot");
  assert.equal(tooLongForCoolWindows.slots.length, 0);
  assert.match(tooLongForCoolWindows.message, /No available morning or evening window/);
});

test("farmer-selected time must be future, fit a practical window, stay within five days, and avoid conflicts", () => {
  const valid = "2026-12-01T00:30:00.000Z";
  assert.equal(validateSelectedStart({ startAt: valid, durationMinutes: 120, now: NOW }).ok, true);

  const overlap = validateSelectedStart({
    startAt: valid,
    durationMinutes: 120,
    now: NOW,
    existingSessions: [{ startAt: valid, durationMinutes: 60 }]
  });
  assert.equal(overlap.ok, false);
  assert.match(overlap.reason, /conflicts/);

  const outsideWindow = validateSelectedStart({ startAt: "2026-12-01T06:00:00.000Z", durationMinutes: 30, now: NOW });
  assert.equal(outsideWindow.ok, false);
  assert.match(outsideWindow.reason, /morning|evening/);

  const tooFar = validateSelectedStart({ startAt: "2026-12-08T00:30:00.000Z", durationMinutes: 30, now: NOW });
  assert.equal(tooFar.ok, false);
  assert.match(tooFar.reason, /next 5 days/);
});
