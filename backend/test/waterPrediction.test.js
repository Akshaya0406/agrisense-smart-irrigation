import test from "node:test";
import assert from "node:assert/strict";
import { computeRecommendation } from "../src/services/agronomy.js";
import { predictIrrigationTiming } from "../src/services/waterPrediction.js";

const now = new Date("2026-12-01T15:00:00Z");
const field = {
  fieldId: "south-field", area: 5, areaUnit: "acre", crop: "wheat", soilType: "clay_loam",
  growthStage: "initial", irrigationMethod: "drip", pumpFlowRate: 100, pumpFlowUnit: "L/min", latitude: 17.4
};
const weather = (rain = 0) => ({
  available: true, source: "fixture",
  forecast: Array.from({ length: 5 }, (_, index) => {
    const date = new Date(now.getTime() + index * 86400000).toISOString().slice(0, 10);
    return { date, tempMax: 29, tempMin: 17, rainAmount: rain, expectedRainMm: rain, rainProbability: rain ? 100 : 0 };
  })
});
const current = (moisture = 32, forecast = weather()) => {
  const reading = { soilMoisture: moisture, rainfall: 0, recordedAt: new Date(now.getTime() - 3600000).toISOString() };
  const recommendation = computeRecommendation({ field, reading, weather: forecast, now });
  return { reading, recommendation };
};
const history = (values) => values.map((soilMoisture, index) => ({
  soilMoisture, rainfall: 0, source: "manual",
  recordedAt: new Date(Date.UTC(2026, 10, 25 + index, 12)).toISOString()
}));

test("short, irregular sensor history is disclosed and never presented as a measured drying rate", () => {
  const { reading, recommendation } = current();
  const readings = [
    { soilMoisture: 45, rainfall: 0, recordedAt: "2026-11-25T13:00:00Z" },
    { soilMoisture: 17, rainfall: 0, recordedAt: "2026-11-25T17:00:00Z" },
    { soilMoisture: 45, rainfall: 0, recordedAt: "2026-11-27T12:00:00Z" },
    { soilMoisture: 23, rainfall: 0, recordedAt: "2026-12-01T03:46:00Z" },
    { soilMoisture: 32, rainfall: 0, recordedAt: reading.recordedAt }
  ];
  const prediction = predictIrrigationTiming({
    field, reading, readings, weather: weather(), recommendation, now
  });
  assert.equal(prediction.status, "estimated");
  assert.equal(prediction.confidence, "low");
  assert.equal(prediction.historicalTrend.sufficient, false);
  assert.equal(prediction.historicalTrend.dryingRatePctPerDay, null);
  assert.match(prediction.reason, /low-confidence/);
  assert.equal(prediction.cropWaterBalance.postForecastRateSource, "latest_crop_water_use");
  assert.ok(prediction.predictedAt);
  assert.ok(prediction.latestDate >= prediction.earliestDate);
});

test("clean daily drying history is compared with the crop-water-balance estimate", () => {
  const dryHistory = history([38, 37, 36, 35, 34, 33, 32]);
  const reading = { soilMoisture: 32, rainfall: 0, recordedAt: new Date(now.getTime() - 3600000).toISOString() };
  const recommendation = computeRecommendation({ field, reading, weather: weather(), now });
  const prediction = predictIrrigationTiming({
    field, reading, readings: dryHistory, weather: weather(), recommendation, now
  });
  assert.equal(prediction.historicalTrend.sufficient, true);
  assert.equal(prediction.historicalTrend.dryingRatePctPerDay, 1);
  assert.ok(prediction.historicalTrend.estimatedDaysUntilTrigger > 0);
  assert.ok(prediction.comparison.cropWaterBalanceDaysUntilTrigger > 0);
  assert.ok(["moderate", "low"].includes(prediction.confidence));
});

test("rainfall and completed irrigation events remove affected sensor days from trend analysis", () => {
  const rainyHistory = history([38, 37, 36, 35, 34, 33, 32]).map((sample, index) => ({
    ...sample, rainfall: index === 3 ? 5 : 0
  }));
  const { reading, recommendation } = current();
  const prediction = predictIrrigationTiming({
    field, reading, readings: rainyHistory, irrigationEvents: ["2026-11-26T11:00:00Z", "2026-11-29T11:00:00Z"],
    weather: weather(5), recommendation, now
  });
  assert.equal(prediction.historicalTrend.sufficient, false);
  assert.equal(prediction.historicalTrend.dryingRatePctPerDay, null);
  assert.equal(prediction.status, "estimated");
});

test("simulated test readings are not counted as real drying-history evidence", () => {
  const { reading, recommendation } = current();
  const simulated = history([38, 37, 36, 35, 34, 33, 32]).map((sample) => ({ ...sample, source: "simulated_test" }));
  const prediction = predictIrrigationTiming({ field, reading, readings: simulated, weather: weather(), recommendation, now });
  assert.equal(prediction.historicalTrend.sampleCount, 0);
  assert.equal(prediction.historicalTrend.sufficient, false);
});

test("future timing is blocked when the agronomic safety calculation is incomplete", () => {
  const { reading, recommendation } = current();
  const blocked = { ...recommendation, action: "blocked", status: "needs_info" };
  const prediction = predictIrrigationTiming({ field, reading, readings: [], weather: weather(), recommendation: blocked, now });
  assert.equal(prediction.status, "unavailable");
});

test("configured rice predicts from its strategy-specific field-water measurement, not upland soil depletion", () => {
  const riceField = {
    fieldId: "rice-field", area: 0.1, areaUnit: "acre", crop: "rice", soilType: "sandy_loam",
    growthStage: "vegetative", irrigationMethod: "surface", pumpFlowRate: 100, pumpFlowUnit: "L/min",
    latitude: 17.4, riceManagementStrategy: "continuous_flooding", riceTriggerDepthCm: 0.5, riceTargetDepthCm: 2
  };
  const reading = {
    soilMoisture: 28, fieldWaterDepthCm: 1, fieldWaterMeasurementType: "standing_water_above_soil_surface",
    recordedAt: new Date(now.getTime() - 3600000).toISOString()
  };
  const forecast = weather();
  const recommendation = computeRecommendation({ field: riceField, reading, weather: forecast, now });
  assert.equal(recommendation.status, "not_needed");
  const prediction = predictIrrigationTiming({ field: riceField, reading, readings: [], weather: forecast, recommendation, now });
  assert.equal(prediction.status, "estimated");
  assert.equal(prediction.method, "rice_field_water_balance");
  assert.equal(prediction.riceWaterManagement.measurementMeaning, "standing_water_above_soil_surface");

  const awdField = {
    ...riceField, riceManagementStrategy: "alternate_wetting_drying", riceTriggerDepthCm: 15, riceTargetDepthCm: 2
  };
  const awdReading = {
    ...reading, fieldWaterDepthCm: 10, fieldWaterMeasurementType: "water_table_below_soil_surface"
  };
  const awdRecommendation = computeRecommendation({ field: awdField, reading: awdReading, weather: forecast, now });
  const awdPrediction = predictIrrigationTiming({ field: awdField, reading: awdReading, readings: [], weather: forecast, recommendation: awdRecommendation, now });
  assert.equal(awdPrediction.status, "insufficient_rice_water_history");
  assert.equal(awdPrediction.predictedAt, undefined);
  assert.match(awdPrediction.reason, /water-table history/);
});
