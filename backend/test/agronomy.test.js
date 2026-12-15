import test from "node:test";
import assert from "node:assert/strict";
import {
  computeRecommendation, flowToLpm, areaToM2, hargreavesET0, readingFreshness, effectiveRain, suggestStart, resolveSoil
} from "../src/services/agronomy.js";

const NOW = new Date("2026-11-21T03:00:00Z"); // 08:30 IST
const field = {
  area: 2, areaUnit: "acre", crop: "Cotton", soilType: "Loamy", growthStage: "Mid-Season",
  irrigationMethod: "drip", pumpFlowRate: 300, pumpFlowUnit: "L/min", latitude: 17.4
};
const fcast = (rain = 0, pop = 0) => ({ available: true, source: "live", forecast: [
  { tempMax: 32, tempMin: 20, rainAmount: rain, rainProbability: pop },
  { tempMax: 32, tempMin: 20, rainAmount: 0, rainProbability: 0 }] });
const reading = (m, hoursAgo = 1, extra = {}) => ({ soilMoisture: m, recordedAt: new Date(NOW - hoursAgo * 3600000).toISOString(), ...extra });

test("unit conversions", () => {
  assert.equal(flowToLpm(600, "L/h"), 10);
  assert.equal(flowToLpm(6, "m3/h"), 100);
  assert.equal(flowToLpm(25, "L/min"), 25);
  assert.equal(flowToLpm(0, "L/min"), null);
  assert.equal(flowToLpm(-5, "L/min"), null);
  assert.equal(flowToLpm(10, "gallons"), null);
  assert.ok(Math.abs(areaToM2(1, "acre") - 4046.86) < 0.01);
  assert.equal(areaToM2(1, "hectare"), 10000);
  assert.equal(areaToM2(-1, "acre"), null);
});

test("ET0 Hargreaves is in a realistic range and rejects bad input", () => {
  const et0 = hargreavesET0(33, 24, 17.4, 180); // Hyderabad-like, June/July
  assert.ok(et0 > 3.5 && et0 < 7, `ET0 ${et0}`);
  assert.equal(hargreavesET0(20, 30, 17, 100), null); // tmax < tmin
  assert.equal(hargreavesET0(null, 20, 17, 100), null);
  assert.equal(hargreavesET0(30, null, 17, 100), null);
});

test("dry soil -> sensible volume and runtime (not millions of litres)", () => {
  const r = computeRecommendation({ field: { ...field, area: 0.5 }, reading: reading(15), weather: fcast(), now: NOW });
  assert.equal(r.status, "irrigate");
  // 0.5 acre = 2023 m2. Deficit to FC at 1.1 m root * 31% FC ... must stay within the 60 mm cap.
  assert.ok(r.grossMm > 0 && r.grossMm <= 60);
  assert.ok(r.volumeLitres > 0 && r.volumeLitres <= 60 * 2024);
  // runtime = volume / flow and must be consistent
  const expected = Math.round(r.volumeLitres / 300);
  assert.ok(Math.abs(r.durationMinutes - expected) <= 1);
  assert.ok(r.startAt);
});

test("runtime consistent across L/h and L/min", () => {
  const a = computeRecommendation({ field: { ...field, pumpFlowRate: 6000, pumpFlowUnit: "L/h" }, reading: reading(15), weather: fcast(), now: NOW });
  const b = computeRecommendation({ field: { ...field, pumpFlowRate: 100, pumpFlowUnit: "L/min" }, reading: reading(15), weather: fcast(), now: NOW });
  assert.equal(a.durationMinutes, b.durationMinutes);
});

test("absurd runtime is displayed for review but never given a start time", () => {
  const r = computeRecommendation({ field: { ...field, pumpFlowRate: 0.5, pumpFlowUnit: "L/min" }, reading: reading(15), weather: fcast(), now: NOW });
  assert.ok(r.durationMinutes > 12 * 60);
  assert.equal(r.pump.status, "unrealistic");
  assert.equal(r.status, "review_required");
  assert.equal(r.action, "blocked");
  assert.equal(r.startAt, null);
  assert.ok(r.warnings.some((w) => /limit/.test(w)));
});

test("missing / zero / negative pump flow: no fabricated runtime", () => {
  for (const f of [undefined, null, 0, -4]) {
    const r = computeRecommendation({ field: { ...field, pumpFlowRate: f }, reading: reading(15), weather: fcast(), now: NOW });
    assert.equal(r.durationMinutes, null);
    assert.notEqual(r.pump.status, "ok");
    assert.equal(r.status, "review_required");
    assert.equal(r.startAt, null);
    assert.ok(r.volumeLitres > 0);
  }
});

test("wet soil -> no irrigation", () => {
  const r = computeRecommendation({ field, reading: reading(45), weather: fcast(), now: NOW });
  assert.equal(r.status, "saturated");
  assert.equal(r.volumeLitres, 0);
  assert.equal(r.durationMinutes, null);
});

test("heavy forecast rain defers irrigation", () => {
  const r = computeRecommendation({ field, reading: reading(20), weather: fcast(60, 95), now: NOW });
  assert.equal(r.status, "defer_rain");
  assert.equal(r.volumeLitres, 0);
});

test("rain subtracts from volume when not enough to defer", () => {
  const f = { ...field, growthStage: "Initial" };
  const dry = computeRecommendation({ field: f, reading: reading(20), weather: fcast(), now: NOW });
  const some = computeRecommendation({ field: f, reading: reading(20), weather: fcast(8, 70), now: NOW });
  assert.equal(dry.status, "irrigate");
  assert.ok(some.volumeLitres < dry.volumeLitres);
});

test("root-zone depletion is capped at available water below wilting point", () => {
  const f = { ...field, crop: "tomato", growthStage: "initial", area: 0.1, areaUnit: "acre" };
  const r = computeRecommendation({ field: f, reading: reading(0), weather: { available: false }, now: NOW });
  assert.equal(r.soil.depletionMm, r.soil.tawMm);
  assert.equal(r.soil.availableWaterRemainingMm, 0);
  assert.ok(r.netMm <= r.soil.tawMm);
  assert.equal(r.soil.wpPct, 15);
});

test("maximum event depth uses the shared configured cap and leaves recheck advice", () => {
  const r = computeRecommendation({
    field: { ...field, area: 0.5, pumpFlowRate: 1000, pumpFlowUnit: "L/min" },
    reading: reading(0),
    weather: fcast(),
    now: NOW
  });
  assert.equal(r.grossMm, 60);
  assert.equal(r.netMm, 54);
  assert.ok(r.warnings.some((warning) => /limited to 60 mm per irrigation/.test(warning)));
  assert.ok(r.needsIrrigation && r.pump.status === "ok");
});

test("rainfall uses the forecast's slot-weighted expected amount when available", () => {
  assert.equal(effectiveRain([{ rainAmount: 10, rainProbability: 80, expectedRainMm: 4 }]), 3);
});

test("near-term rain risk shifts non-critical irrigation out of the current cool window", () => {
  const r = computeRecommendation({
    field: { ...field, area: 1, areaUnit: "acre" },
    reading: reading(20),
    weather: { ...fcast(), current: { rainProbabilityNext3h: 80 } },
    now: NOW
  });
  assert.equal(r.startAt, "2026-11-21T11:30:00.000Z");
  assert.match(r.startNote, /rain risk/i);
});

test("stale / missing / invalid readings are blocked", () => {
  const barelyOld = computeRecommendation({ field, reading: reading(20, 6.01), weather: fcast(), now: NOW });
  assert.equal(barelyOld.status, "stale_data");
  assert.match(barelyOld.reasons[0], /6\.01 hours old/);
  assert.equal(computeRecommendation({ field, reading: reading(20, 200), weather: fcast(), now: NOW }).status, "stale_data");
  assert.equal(computeRecommendation({ field, reading: null, weather: fcast(), now: NOW }).status, "needs_info");
  assert.equal(computeRecommendation({ field, reading: reading(140), weather: fcast(), now: NOW }).status, "invalid_data");
  assert.equal(computeRecommendation({ field, reading: reading(20, 1, { soilMoisture: null }), weather: fcast(), now: NOW }).status, "invalid_data");
  assert.equal(computeRecommendation({ field, reading: { soilMoisture: 20, recordedAt: "2030-01-01T00:00:00Z" }, weather: fcast(), now: NOW }).status, "invalid_data");
});

test("missing field data is reported, never guessed", () => {
  const r = computeRecommendation({ field: { ...field, soilType: "", growthStage: null, crop: "Dragonfruit" }, reading: reading(20), weather: fcast(), now: NOW });
  assert.equal(r.status, "needs_info");
  assert.ok(r.missing.length >= 3);
  assert.equal(r.volumeLitres, 0);
});

test("weather unavailable is disclosed and not fabricated", () => {
  const r = computeRecommendation({ field, reading: reading(15), weather: { available: false }, now: NOW });
  assert.ok(r.warnings.some((w) => /unavailable/i.test(w)));
  assert.equal(r.et0Mm, null);
  assert.equal(r.weatherSource, "unavailable");
});

test("ML never overrides the safety layer", () => {
  const ml = { available: true, unit: "mm", predictedGrossMm: 500, modelVersion: "t" };
  const r = computeRecommendation({ field, reading: reading(45), weather: fcast(), now: NOW, ml });
  assert.equal(r.volumeLitres, 0);
  assert.equal(r.mlCrossCheck.status, "differs");
  const r2 = computeRecommendation({ field, reading: reading(15), weather: fcast(), now: NOW, ml: { available: false, reason: "down" } });
  assert.equal(r2.mlCrossCheck.status, "unavailable");
  const invalidUnit = computeRecommendation({ field, reading: reading(15), weather: fcast(), now: NOW, ml: { available: true, unit: "litres", predictedGrossMm: 20 } });
  assert.equal(invalidUnit.mlCrossCheck.status, "unavailable");
  assert.equal(invalidUnit.mlCrossCheck.used, false);
});

test("South Field wheat example uses the available-water threshold, exact area, and refuses the unsafe pump runtime", () => {
  const now = new Date("2026-12-01T07:05:00Z");
  const south = {
    area: 5, areaUnit: "acre", crop: "wheat", soilType: "clay_loam", growthStage: "initial",
    irrigationMethod: "drip", pumpFlowRate: 1000, pumpFlowUnit: "L/h", latitude: 17.4
  };
  // The example provides ET0 but not its source temperatures; this explicit test-only forecast reproduces the displayed 3.05 mm/day.
  const result = computeRecommendation({
    field: south,
    reading: { soilMoisture: 23, recordedAt: new Date(now.getTime() - 3600000).toISOString(), rainfall: 0 },
    weather: { available: true, source: "fixture", forecast: [{ date: "2026-12-01", tempMax: 24.8, tempMin: 15.1, rainAmount: 0, expectedRainMm: 0, rainProbability: 0 }] },
    now
  });

  assert.equal(result.soil.fcPct, 34);
  assert.equal(result.soil.wpPct, 20);
  assert.equal(result.soil.rootDepthMm, 450);
  assert.equal(result.soil.tawMm, 63);
  assert.equal(result.soil.rawMm, 34.7);
  assert.equal(result.soil.triggerPct, 26.3);
  assert.equal(result.soil.depletionMm, 49.5);
  assert.equal(result.soil.availableWaterRemainingMm, 13.5);
  assert.equal(result.crop.kc, 0.3);
  assert.equal(result.et0Mm, 3.05);
  assert.equal(result.etcMm, 0.92);
  assert.equal(result.effectiveRainMm, 0);
  assert.equal(result.netMm, 14.9);
  assert.equal(result.grossMm, 16.5);
  assert.equal(result.areaM2, 20234.28);
  assert.equal(result.volumeLitres, Math.round(result.grossMm * result.areaM2));
  assert.equal(result.pump.flowLpm, 1000 / 60);
  assert.equal(result.pump.runtimeHours, 333.9);
  assert.ok(result.durationMinutes > 12 * 60);
  assert.equal(result.status, "review_required");
  assert.equal(result.startAt, null);
  assert.equal(result.needsIrrigation, true);
});

test("North Rice Field requires fresh readings and rice water-management inputs instead of soil-only approval", () => {
  const now = new Date("2026-12-01T07:05:00Z");
  const north = {
    area: 5, areaUnit: "acre", crop: "rice", soilType: "sandy_loam", growthStage: "vegetative",
    irrigationMethod: "surface", pumpFlowRate: 1000, pumpFlowUnit: "L/h", latitude: 17.4
  };
  const weather = { available: true, source: "fixture", forecast: [{ date: "2026-12-01", tempMax: 24.8, tempMin: 15.1, rainAmount: 0, expectedRainMm: 0, rainProbability: 0 }] };
  const fresh = computeRecommendation({
    field: north, reading: { soilMoisture: 34, recordedAt: new Date(now.getTime() - 3600000).toISOString() }, weather, now
  });
  assert.equal(fresh.status, "needs_info");
  assert.equal(fresh.needsIrrigation, false);
  assert.equal(fresh.crop.kc, 1.13);
  assert.equal(fresh.soil.rootDepthMm, 300);
  assert.equal(fresh.soil.tawMm, 39);
  assert.equal(fresh.soil.triggerPct, 20.4);
  assert.equal(fresh.soil.depletionMm, 0);
  assert.equal(fresh.soilAssessment.status, "wet");
  assert.ok(fresh.missing.some((value) => /water-table/.test(value)));
  assert.ok(fresh.missing.some((value) => /target/.test(value)));
  assert.equal(fresh.volumeLitres, 0);

  const measuredWater = computeRecommendation({
    field: north,
    reading: { soilMoisture: 34, fieldWaterDepthCm: 5, recordedAt: new Date(now.getTime() - 3600000).toISOString() },
    weather,
    now
  });
  assert.equal(measuredWater.riceWaterManagement.fieldWaterDepthCm, 5);
  assert.ok(measuredWater.missing.some((value) => /locally used rice-water strategy/.test(value)));
  assert.ok(measuredWater.missing.some((value) => /trigger depth/.test(value)));
  assert.ok(measuredWater.missing.some((value) => /refill target/.test(value)));
  assert.equal(measuredWater.needsIrrigation, false);
  const dripRice = computeRecommendation({
    field: { ...north, irrigationMethod: "drip" },
    reading: { soilMoisture: 34, recordedAt: new Date(now.getTime() - 3600000).toISOString() },
    weather,
    now
  });
  assert.equal(dripRice.status, "needs_info");
  assert.equal(dripRice.needsIrrigation, false);
  assert.equal(dripRice.volumeLitres, 0);

  const stale = computeRecommendation({
    field: north,
    reading: { soilMoisture: 34, recordedAt: new Date(now.getTime() - 138.2 * 3600000).toISOString() },
    weather,
    now
  });
  assert.equal(stale.status, "stale_data");
  assert.equal(stale.needsIrrigation, false);
  assert.equal(stale.sensorComparison.aboveFieldCapacity, true);
  assert.match(stale.reasons[0], /exceeds the configured field capacity/);
  assert.equal(stale.volumeLitres, 0);
});

test("configured flooded rice uses the local standing-water trigger and target", () => {
  const now = new Date("2026-12-01T07:05:00Z");
  const rice = {
    area: 0.1, areaUnit: "acre", crop: "rice", soilType: "sandy_loam", growthStage: "vegetative",
    irrigationMethod: "surface", pumpFlowRate: 100, pumpFlowUnit: "L/min", latitude: 17.4,
    riceManagementStrategy: "continuous_flooding", riceTriggerDepthCm: 1, riceTargetDepthCm: 2
  };
  const weather = { available: true, source: "fixture", forecast: [
    { date: "2026-12-01", tempMax: 24.8, tempMin: 15.1, rainAmount: 0, expectedRainMm: 0, rainProbability: 0 }
  ] };
  const needsWater = computeRecommendation({
    field: rice,
    reading: { soilMoisture: 28, fieldWaterDepthCm: 0.5, fieldWaterMeasurementType: "standing_water_above_soil_surface", waterLevel: 100, recordedAt: new Date(now.getTime() - 3600000).toISOString() },
    weather, now
  });
  assert.equal(needsWater.status, "irrigate");
  assert.equal(needsWater.riceWaterManagement.measurementMeaning, "standing_water_above_soil_surface");
  assert.equal(needsWater.needsIrrigation, true);
  assert.ok(needsWater.volumeLitres > 0);
  assert.ok(needsWater.durationMinutes > 0);
  assert.equal(needsWater.startAt, null); // the schedule optimizer supplies time slots

  const enoughWater = computeRecommendation({
    field: rice,
    reading: { soilMoisture: 28, fieldWaterDepthCm: 1.5, fieldWaterMeasurementType: "standing_water_above_soil_surface", waterLevel: 100, recordedAt: new Date(now.getTime() - 3600000).toISOString() },
    weather, now
  });
  assert.equal(enoughWater.status, "not_needed");
  assert.equal(enoughWater.volumeLitres, 0);

  const unsafe = computeRecommendation({
    field: { ...rice, riceTriggerDepthCm: 2, riceTargetDepthCm: 1 },
    reading: { soilMoisture: 28, fieldWaterDepthCm: 0.5, fieldWaterMeasurementType: "standing_water_above_soil_surface", recordedAt: new Date(now.getTime() - 3600000).toISOString() },
    weather, now
  });
  assert.equal(unsafe.status, "needs_info");
  assert.equal(unsafe.needsIrrigation, false);
  assert.ok(unsafe.missing.some((value) => /target depth greater than the trigger/.test(value)));

  const oldMeasurement = computeRecommendation({
    field: rice,
    reading: { soilMoisture: 28, fieldWaterDepthCm: 0.5, recordedAt: new Date(now.getTime() - 3600000).toISOString() },
    weather, now
  });
  assert.equal(oldMeasurement.status, "needs_info");
  assert.ok(oldMeasurement.missing.some((value) => /new field-water measurement recorded after selecting/.test(value)));
});

test("AWD interprets water-table depth below soil as the rice trigger", () => {
  const now = new Date("2026-12-01T07:05:00Z");
  const rice = {
    area: 0.1, areaUnit: "acre", crop: "rice", soilType: "sandy_loam", growthStage: "vegetative",
    irrigationMethod: "surface", pumpFlowRate: 100, pumpFlowUnit: "L/min", latitude: 17.4,
    riceManagementStrategy: "alternate_wetting_drying", riceTriggerDepthCm: 15, riceTargetDepthCm: 0.5
  };
  const result = computeRecommendation({
    field: rice,
    reading: { soilMoisture: 21, fieldWaterDepthCm: 18, fieldWaterMeasurementType: "water_table_below_soil_surface", waterLevel: 100, recordedAt: new Date(now.getTime() - 3600000).toISOString() },
    weather: { available: false }, now
  });
  assert.equal(result.riceWaterManagement.measurementMeaning, "water_table_below_soil_surface");
  assert.equal(result.needsIrrigation, true);
  assert.ok(result.volumeLitres > 0);
  assert.ok(result.warnings.some((warning) => /seepage and percolation/.test(warning)));
});

test("freshness, rain and start-time helpers", () => {
  assert.equal(readingFreshness(new Date(NOW - 3600e3), NOW).state, "fresh");
  assert.equal(readingFreshness(new Date(NOW - 10 * 3600e3), NOW).state, "aging");
  assert.equal(readingFreshness(new Date(NOW - 30 * 3600e3), NOW).state, "aging");
  assert.equal(effectiveRain([{ rainAmount: 1, rainProbability: 100 }]), 0); // below min event
  assert.ok(effectiveRain([{ rainAmount: 10, rainProbability: 50 }]) > 0);
  // midday (13:00 IST = 07:30Z) -> evening window 17:00 IST = 11:30Z
  const s = suggestStart(new Date("2026-11-21T07:30:00Z"), "Asia/Kolkata");
  assert.equal(s.at.toISOString(), "2026-11-21T11:30:00.000Z");
  assert.equal(suggestStart(new Date("2026-11-21T03:25:00Z"), "Asia/Kolkata").at.toISOString(), "2026-11-21T11:30:00.000Z", "do not push a 09:00 start outside the morning window");
  assert.equal(suggestStart(new Date("2026-11-21T13:55:00Z"), "Asia/Kolkata").at.toISOString(), "2026-11-22T00:00:00.000Z", "do not push a 19:30 start outside the evening window");
  // night (23:00 IST) -> next 05:30 IST = 00:00Z next day
  assert.equal(suggestStart(new Date("2026-11-21T17:30:00Z"), "Asia/Kolkata").at.toISOString(), "2026-11-22T00:00:00.000Z");
  assert.equal(resolveSoil("Black Cotton").key, "black_cotton");
});
