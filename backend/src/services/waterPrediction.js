import { PARAMS, dayOfYear, hargreavesET0 } from "./agronomy.js";

const DAY_MS = 86400000;
const round = (value, places = 1) => Number.isFinite(value) ? Number(value.toFixed(places)) : null;
const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const localDate = (date, timezone) => new Intl.DateTimeFormat("en-CA", {
  timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit"
}).format(date);
const localMorningIso = (date, timezone) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date).map((part) => [part.type, part.value]));
  const target = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), 5, 30);
  const guess = new Date(target);
  const local = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
  }).formatToParts(guess).map((part) => [part.type, part.value]));
  const actual = Date.UTC(Number(local.year), Number(local.month) - 1, Number(local.day), Number(local.hour), Number(local.minute));
  return new Date(target + target - actual).toISOString();
};
const nextPredictionMorning = (now, days, timezone) => {
  let date = new Date(now.getTime() + days * DAY_MS);
  let at = new Date(localMorningIso(date, timezone));
  if (at.getTime() <= now.getTime()) {
    date = new Date(date.getTime() + DAY_MS);
    at = new Date(localMorningIso(date, timezone));
  }
  return at;
};

function historyTrend(readings = [], irrigationEvents = [], now = new Date(), timezone = "Asia/Kolkata", {
  valueKey = "soilMoisture", measurementType = null, dryingDirection = "decrease"
} = {}) {
  const since = now.getTime() - 90 * DAY_MS;
  const events = irrigationEvents.map((event) => new Date(event).getTime()).filter(Number.isFinite);
  const eventDates = new Set(events.map((event) => localDate(new Date(event), timezone)));
  const samples = readings.map((reading) => ({
    at: new Date(reading.recordedAt).getTime(),
    value: Number(reading[valueKey]),
    rain: Number(reading.rainfall || 0),
    source: String(reading.source || "").toLowerCase(),
    measurementType: reading.fieldWaterMeasurementType
  })).filter((sample) => (measurementType === null || sample.measurementType === measurementType) &&
    !["simulated_test", "simulation", "demo"].includes(sample.source) &&
    Number.isFinite(sample.at) && sample.at >= since && sample.at <= now.getTime() &&
    Number.isFinite(sample.value) && sample.value >= 0 && sample.value <= 100);

  const days = new Map();
  for (const sample of samples) {
    const date = localDate(new Date(sample.at), timezone);
    const values = days.get(date) || { values: [], rain: 0, timestamp: Date.parse(`${date}T00:00:00Z`) };
    values.values.push(sample.value);
    values.rain = Math.max(values.rain, sample.rain);
    days.set(date, values);
  }
  const daily = [...days.entries()].map(([date, value]) => ({
    date, at: value.timestamp, value: median(value.values), rain: value.rain
  })).sort((a, b) => a.at - b.at);
  const clean = daily.filter((day) => day.rain < PARAMS.safety.minRainEventMm && !eventDates.has(day.date));
  const slopes = [];
  for (let index = 1; index < clean.length; index += 1) {
    const previous = clean[index - 1], current = clean[index];
    const gapDays = (current.at - previous.at) / DAY_MS;
    if (gapDays < 1 || gapDays > 3) continue;
    if ([...eventDates].some((date) => date > previous.date && date <= current.date)) continue;
    slopes.push((current.value - previous.value) / gapDays);
  }
  const dryingSlopes = slopes.filter((slope) => dryingDirection === "increase" ? slope > 0.1 : slope < -0.1);
  const sufficient = samples.length >= 6 && daily.length >= 4 && clean.length >= 4 &&
    slopes.length >= 3 && dryingSlopes.length >= 3 &&
    (daily[daily.length - 1].at - daily[0].at) >= 3 * DAY_MS;
  return {
    sufficient,
    sampleCount: samples.length,
    observedDays: daily.length,
    cleanIntervals: slopes.length,
    ratePerDay: sufficient ? round(Math.abs(median(dryingSlopes)), 3) : null,
    rateUnit: valueKey === "soilMoisture" ? "percentage_points_per_day" : "cm_per_day",
    dryingRatePctPerDay: sufficient && valueKey === "soilMoisture" ? round(Math.abs(median(dryingSlopes)), 3) : null,
    limitation: sufficient ? null
      : "There are not enough clean, rain- and irrigation-adjusted daily readings to estimate a dependable drying trend."
  };
}

function expectedEffectiveRain(day) {
  const amount = Number(day?.rainAmount);
  const probability = Number(day?.rainProbability);
  if (!Number.isFinite(amount) || !Number.isFinite(probability) || amount < PARAMS.safety.minRainEventMm) return 0;
  const expected = day?.expectedRainMm == null || day.expectedRainMm === "" ? NaN : Number(day.expectedRainMm);
  const expectedMm = Number.isFinite(expected) && expected >= 0 ? expected : amount * Math.max(0, Math.min(100, probability)) / 100;
  return expectedMm * PARAMS.safety.rainEffectiveness;
}

function forecastETc(field, day, kc, fallback) {
  const date = new Date(`${day.date}T12:00:00Z`);
  const et0 = Number.isFinite(date.getTime()) && field.latitude != null
    ? hargreavesET0(day.tempMax, day.tempMin, field.latitude, dayOfYear(date))
    : null;
  return et0 === null ? fallback : et0 * kc;
}

function simulateWaterBalance({ field, reading, recommendation, weather, now, timezone, rootDepthMm, fcPct }) {
  const soil = recommendation?.soil;
  const crop = recommendation?.crop;
  const rawMm = Number(soil?.rawMm);
  const configuredEtc = Number(recommendation?.etcMm);
  const fallbackEtc = Number.isFinite(configuredEtc) && configuredEtc > 0 ? configuredEtc : null;
  const observedRateMmPerDay = recommendation?.historyTrend?.sufficient
    ? Number(recommendation.historyTrend.dryingRatePctPerDay) * rootDepthMm / 100
    : null;
  if (![rawMm, rootDepthMm, fcPct, Number(reading.soilMoisture)].every(Number.isFinite) ||
      !(rawMm > 0) || !(rootDepthMm > 0) || (!(observedRateMmPerDay > 0) && !(fallbackEtc > 0))) return null;

  let depletion = Math.max(0, ((fcPct - Number(reading.soilMoisture)) / 100) * rootDepthMm);
  let elapsedDays = 0;
  const forecast = Array.isArray(weather?.forecast) ? weather.forecast : [];
  const forecastEtc = [];
  const today = localDate(now, timezone);
  const localHour = Number(new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "2-digit", hourCycle: "h23" }).format(now));
  for (const day of forecast) {
    if (!day?.date) continue;
    if (day.date < today) continue;
    const dayFraction = day.date === today ? Math.max(0, (24 - localHour) / 24) : 1;
    if (dayFraction <= 0) continue;
    const etc = forecastETc(field, day, Number(crop?.kc), fallbackEtc ?? observedRateMmPerDay) * dayFraction;
    if (!(Number.isFinite(etc) && etc > 0)) return null;
    forecastEtc.push(etc);
    depletion = Math.max(0, depletion + etc - expectedEffectiveRain(day));
    elapsedDays += dayFraction;
    if (depletion >= rawMm) return { days: elapsedDays, forecastDays: forecastEtc.length, etc: forecastEtc, extrapolated: false };
  }

  const kc = Number(crop?.kc);
  const postForecastRate = observedRateMmPerDay > 0 ? observedRateMmPerDay : fallbackEtc;
  if (!(postForecastRate > 0)) return null;
  const remaining = Math.max(0, rawMm - depletion);
  return {
    days: elapsedDays + remaining / postForecastRate,
    forecastDays: forecastEtc.length,
    etc: forecastEtc,
    extrapolated: remaining > 0,
    postForecastRateMmPerDay: postForecastRate,
    postForecastRateSource: observedRateMmPerDay > 0 ? "historical_sensor_drying_trend" : "latest_crop_water_use"
  };
}

function riceTimingPrediction({ field, reading, readings, irrigationEvents, weather, recommendation, now, timezone }) {
  const management = recommendation.riceWaterManagement;
  const strategy = management?.strategy;
  const measurementType = strategy === "continuous_flooding"
    ? "standing_water_above_soil_surface"
    : strategy === "alternate_wetting_drying" ? "water_table_below_soil_surface" : null;
  const currentDepth = Number(management?.fieldWaterDepthCm);
  const triggerDepth = Number(management?.triggerDepthCm);
  if (!management?.localTargetConfigured || !measurementType || !Number.isFinite(currentDepth) || !Number.isFinite(triggerDepth)) {
    return { status: "unavailable", reason: "Rice strategy, locally approved trigger/target and a matching current field-water measurement are required for a timing estimate." };
  }
  const trend = historyTrend(readings, irrigationEvents, now, timezone, {
    valueKey: "fieldWaterDepthCm", measurementType,
    dryingDirection: strategy === "continuous_flooding" ? "decrease" : "increase"
  });
  const forecast = Array.isArray(weather?.forecast) ? weather.forecast : [];
  const today = localDate(now, timezone);
  const localHour = Number(new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "2-digit", hourCycle: "h23" }).format(now));
  const kc = Number(recommendation.crop?.kc);
  const fallbackEtc = Number(recommendation.etcMm);
  let waterDepthCm = currentDepth, elapsedDays = 0, forecastDaysUsed = 0, forecastCrossing = null;
  for (const day of forecast) {
    if (!day?.date || day.date < today) continue;
    const fraction = day.date === today ? Math.max(0, (24 - localHour) / 24) : 1;
    if (fraction <= 0) continue;
    const etcMm = forecastETc(field, day, kc, Number.isFinite(fallbackEtc) ? fallbackEtc : 0) * fraction;
    if (strategy === "continuous_flooding") {
      waterDepthCm += (expectedEffectiveRain(day) - etcMm) / 10;
      elapsedDays += fraction;
      forecastDaysUsed += 1;
      if (waterDepthCm <= triggerDepth) {
        forecastCrossing = Math.max(0, (Date.parse(`${day.date}T12:00:00Z`) - now.getTime()) / DAY_MS);
        break;
      }
    } else {
      elapsedDays += fraction;
      forecastDaysUsed += 1;
    }
  }

  let daysUntilTrigger = forecastCrossing;
  let method = "rice_field_water_balance";
  if (daysUntilTrigger === null && trend.sufficient && trend.ratePerDay > 0) {
    const distance = strategy === "continuous_flooding"
      ? Math.max(0, waterDepthCm - triggerDepth)
      : Math.max(0, triggerDepth - currentDepth);
    daysUntilTrigger = elapsedDays + distance / trend.ratePerDay;
    method = "historical_rice_field_water_trend";
  }
  if (daysUntilTrigger === null || !Number.isFinite(daysUntilTrigger)) {
    return {
      status: "insufficient_rice_water_history",
      reason: strategy === "continuous_flooding"
        ? "The configured standing-water level is currently safe, but there is not enough clean, strategy-matched field-water history to predict when it may reach the trigger."
        : "The configured AWD trigger is currently safe, but there is not enough clean water-table history to predict when it may reach the trigger. Soil-moisture ET alone cannot safely predict water-table depth.",
      historicalTrend: trend,
      forecastDaysUsed
    };
  }
  const rainExpected = forecast.some((day) => expectedEffectiveRain(day) > 0);
  const days = Math.max(0, daysUntilTrigger);
  const predictedAt = nextPredictionMorning(now, days, timezone).toISOString();
  const uncertaintyDays = trend.sufficient && !(strategy === "alternate_wetting_drying" && rainExpected)
    ? Math.max(1, days * 0.25)
    : Math.max(2, days * 0.6);
  const reason = strategy === "alternate_wetting_drying" && rainExpected
    ? "This low-confidence AWD estimate uses the observed water-table trend. Forecast rain may change the water table, but its local recharge effect is not configured."
    : trend.sufficient
      ? "The estimate uses fresh field-water readings, removes rain- and irrigation-affected history, and considers the crop-water and forecast-rain balance."
      : "This low-confidence date is reached within the available forecast using the configured standing-water target; longer-range local field-water history is insufficient.";
  return {
    status: "estimated",
    predictedAt,
    predictedDate: localDate(new Date(predictedAt), timezone),
    estimatedDays: round(days),
    uncertaintyDays: round(uncertaintyDays),
    earliestDate: localDate(new Date(now.getTime() + Math.max(0, days - uncertaintyDays) * DAY_MS), timezone),
    latestDate: localDate(new Date(now.getTime() + (days + uncertaintyDays) * DAY_MS), timezone),
    confidence: trend.sufficient && !(strategy === "alternate_wetting_drying" && rainExpected) ? "moderate" : "low",
    method,
    forecastDaysUsed,
    historicalTrend: trend,
    riceWaterManagement: {
      strategy,
      measurementMeaning: measurementType,
      currentDepthCm: currentDepth,
      triggerDepthCm: triggerDepth
    },
    reason
  };
}

/**
 * Predicts when the soil-water trigger may be reached. This is advisory only:
 * the current agronomic recommendation remains the authority for scheduling.
 */
export function predictIrrigationTiming({
  field = {}, reading = null, readings = [], irrigationEvents = [], weather = null,
  recommendation = null, now = new Date(), timezone = "Asia/Kolkata"
} = {}) {
  if (!reading || recommendation?.freshness?.state !== "fresh" || !recommendation?.soil) {
    return { status: "unavailable", reason: "A current, valid sensor reading and complete agronomic calculation are required for a timing estimate." };
  }
  if (recommendation.action === "blocked" || recommendation.status === "needs_info" || recommendation.status === "invalid_data" || recommendation.status === "stale_data" || recommendation.status === "review_required") {
    return { status: "unavailable", reason: "The current agronomic calculation is incomplete or blocked, so no future irrigation date is estimated." };
  }
  if (recommendation.needsIrrigation) {
    return { status: "irrigation_due_now", predictedAt: null, reason: "The current safety calculation already says irrigation is needed; confirm only a currently approved schedule." };
  }
  if (String(field.crop || "").toLowerCase() === "rice") {
    return riceTimingPrediction({ field, reading, readings, irrigationEvents, weather, recommendation, now, timezone });
  }

  const trend = historyTrend(readings, irrigationEvents, now, timezone);
  const soil = recommendation.soil;
  const fcPct = Number(soil.fcPct), wpPct = Number(soil.wpPct);
  const rootDepthMm = Number(soil.rootDepthMm);
  const triggerPct = Number(soil.triggerPct);
  const theta = Number(reading.soilMoisture);
  if (![fcPct, wpPct, rootDepthMm, triggerPct, theta].every(Number.isFinite) || !(rootDepthMm > 0)) {
    return { status: "unavailable", reason: "Required soil and root-zone values are missing; no timing estimate is available.", historicalTrend: trend };
  }

  const historicalDays = trend.sufficient && trend.dryingRatePctPerDay > 0
    ? Math.max(0, (theta - triggerPct) / trend.dryingRatePctPerDay)
    : null;
  const projected = simulateWaterBalance({
    field, reading, recommendation: { ...recommendation, historyTrend: trend },
    weather, now, timezone, rootDepthMm, fcPct
  });
  if (!projected || !Number.isFinite(projected.days)) {
    return {
      status: "insufficient_weather_or_crop_data",
      reason: "There is not enough weather and crop-water information to project a future trigger date.",
      historicalTrend: trend,
      historicalDaysUntilTrigger: round(historicalDays)
    };
  }

  const days = Math.max(0, projected.days);
  const predictedAt = nextPredictionMorning(now, days, timezone).toISOString();
  const balanceDays = round(days);
  const comparisonGap = historicalDays === null ? null : Math.abs(historicalDays - days);
  const divergent = comparisonGap !== null && comparisonGap > Math.max(3, days * 0.5);
  let uncertaintyDays;
  if (trend.sufficient && !divergent) uncertaintyDays = Math.max(1, days * 0.2);
  else uncertaintyDays = Math.max(2, days * (trend.sufficient ? 0.5 : 0.6));
  const forecastDays = projected.forecastDays || 0;
  const reason = !trend.sufficient
    ? `This is a low-confidence estimate: only ${trend.sampleCount} sensor readings across ${trend.observedDays} days were available, so the drying trend could not be established.`
    : divergent
      ? "The sensor drying trend and crop-water balance disagree substantially; treat the date as uncertain and keep checking the field."
      : "The estimate uses the field's clean historical drying trend together with crop water use and forecast rain.";
  const assumptions = projected.extrapolated
    ? ` Beyond the ${forecastDays}-day forecast, it assumes ${projected.postForecastRateSource === "historical_sensor_drying_trend" ? "the measured drying trend continues" : "current crop water use continues"} and no further rain.`
    : "";

  return {
    status: "estimated",
    predictedAt,
    predictedDate: localDate(new Date(predictedAt), timezone),
    estimatedDays: balanceDays,
    uncertaintyDays: round(uncertaintyDays),
    earliestDate: localDate(new Date(now.getTime() + Math.max(0, days - uncertaintyDays) * DAY_MS), timezone),
    latestDate: localDate(new Date(now.getTime() + (days + uncertaintyDays) * DAY_MS), timezone),
    confidence: trend.sufficient && !divergent ? "moderate" : "low",
    method: projected.postForecastRateSource === "historical_sensor_drying_trend"
      ? "forecast_water_balance_then_historical_sensor_drying_trend"
      : "forecast_water_balance_then_latest_crop_water_use",
    forecastDaysUsed: forecastDays,
    historicalTrend: {
      ...trend,
      estimatedDaysUntilTrigger: round(historicalDays),
      dryingRateMmPerDay: trend.sufficient ? round(trend.dryingRatePctPerDay * rootDepthMm / 100, 2) : null
    },
    cropWaterBalance: {
      estimatedDaysUntilTrigger: balanceDays,
      postForecastDailyLossMm: round(projected.postForecastRateMmPerDay, 2),
      postForecastRateSource: projected.postForecastRateSource,
      extrapolatedBeyondForecast: projected.extrapolated
    },
    comparison: {
      historicalDaysUntilTrigger: round(historicalDays),
      cropWaterBalanceDaysUntilTrigger: balanceDays,
      differenceDays: round(comparisonGap),
      materiallyDifferent: divergent
    },
    reason: `${reason}${assumptions}`
  };
}
