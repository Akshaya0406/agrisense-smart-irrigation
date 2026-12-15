/**
 * AgriSense irrigation decision engine (FAO-56 water balance + safety layer).
 *
 * This module is the ONLY place that decides irrigation volume, timing and
 * pump runtime. The ML model is advisory: it is cross-checked here but never
 * authorises irrigation on its own.
 *
 * Units: moisture %, depth mm, area m2, volume litres (1 mm over 1 m2 = 1 L),
 * pump flow normalised to L/min.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const PARAMS = JSON.parse(
  fs.readFileSync(path.resolve(here, "../../../shared/agronomy_params.json"), "utf8")
);
const S = PARAMS.safety;

const round = (v, d = 1) => {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const factor = 10 ** d;
  const scaled = v * factor;
  const tolerance = Number.EPSILON * Math.max(1, Math.abs(scaled)) * 4;
  return Number((Math.round(scaled + Math.sign(v || 1) * tolerance) / factor).toFixed(d));
};
const clean = (s) => String(s ?? "").trim().toLowerCase().replace(/[_]+/g, " ").replace(/\s+/g, " ");
const validMlDepth = (value) => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)) && Number(value) >= 0;

export function resolveSoil(soilType) {
  const key = PARAMS.soilAliases[clean(soilType)];
  return key ? { key, ...PARAMS.soils[key] } : null;
}
export function resolveCrop(crop) {
  const c = clean(crop);
  const key = Object.keys(PARAMS.crops).find((k) => c === k || c.startsWith(k) || c.includes(k));
  return key ? { key, ...PARAMS.crops[key] } : null;
}
export function resolveStage(stage) {
  const key = PARAMS.stageAliases[clean(stage)];
  return key ? { key, ...PARAMS.stages[key] } : null;
}
export function resolveMethod(method) {
  const m = clean(method);
  const key = PARAMS.irrigationMethods[m] ? m : m.includes("drip") ? "drip" : m.includes("sprink") ? "sprinkler"
    : (m.includes("surface") || m.includes("flood") || m.includes("furrow")) ? "surface" : null;
  return key ? { key, ...PARAMS.irrigationMethods[key] } : null;
}

export function cropKc(crop, stageKey) {
  const k = crop.kc;
  if (stageKey === "vegetative") return (k.initial + k.mid) / 2;
  if (stageKey === "initial") return k.initial;
  if (stageKey === "mid") return k.mid;
  return k.end;
}

export function areaToM2(value, unit) {
  const v = Number(value);
  if (!Number.isFinite(v) || v <= 0) return null;
  const u = clean(unit);
  if (u.startsWith("hect")) return v * PARAMS.units.hectareM2;
  if (u.startsWith("acre")) return v * PARAMS.units.acreM2;
  if (u.startsWith("gunta") || u.startsWith("guntha")) return v * PARAMS.units.guntaM2; // 1 acre = 40 guntas
  if (u === "m2" || u === "sqm") return v;
  return null;
}

/** Convert a pump flow to litres per minute. Returns null if invalid. */
export function flowToLpm(value, unit) {
  const v = Number(value);
  if (!Number.isFinite(v) || v <= 0) return null;

  const u = String(unit ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/³/g, "3")
    .replace(/\^3/g, "3");

  if (["l/min", "lpm"].includes(u)) return v;
  if (["l/h", "l/hr", "lph"].includes(u)) return v / 60;
  if (["m3/h", "m3/hr"].includes(u)) return (v * 1000) / 60;

  return null;
}
/** Extra-terrestrial radiation (mm/day equivalent), FAO-56 eq. 21. */
export function extraterrestrialRadiationMm(latDeg, dayOfYear) {
  const phi = (latDeg * Math.PI) / 180;
  const dr = 1 + 0.033 * Math.cos((2 * Math.PI * dayOfYear) / 365);
  const delta = 0.409 * Math.sin((2 * Math.PI * dayOfYear) / 365 - 1.39);
  const x = Math.min(1, Math.max(-1, -Math.tan(phi) * Math.tan(delta)));
  const ws = Math.acos(x);
  const ra = ((24 * 60) / Math.PI) * 0.082 * dr *
    (ws * Math.sin(phi) * Math.sin(delta) + Math.cos(phi) * Math.cos(delta) * Math.sin(ws));
  return ra * 0.408;
}

/**
 * Hargreaves-Samani reference ET (mm/day). Chosen because the weather feed
 * only provides daily Tmax/Tmin (no wind/radiation, which Penman-Monteith needs).
 * Returns null when inputs are insufficient instead of guessing.
 */
export function hargreavesET0(tmax, tmin, latDeg, dayOfYear) {
  if ([tmax, tmin, latDeg].some((value) => value === null || value === undefined || value === "")) return null;
  const tx = Number(tmax), tn = Number(tmin), lat = Number(latDeg);
  if (![tx, tn, lat].every(Number.isFinite) || tx < tn || Math.abs(lat) > 66) return null;
  const ra = extraterrestrialRadiationMm(lat, dayOfYear);
  const et0 = 0.0023 * ((tx + tn) / 2 + 17.8) * Math.sqrt(Math.max(tx - tn, 0)) * ra;
  return Number.isFinite(et0) && et0 >= 0 ? et0 : null;
}

export function dayOfYear(date) {
  const start = Date.UTC(date.getUTCFullYear(), 0, 0);
  return Math.floor((date.getTime() - start) / 86400000);
}

/** Freshness of a reading: fresh / aging / stale / missing. */
export function readingFreshness(recordedAt, now = new Date()) {
  if (!recordedAt) return { state: "missing", ageHours: null };
  const t = new Date(recordedAt).getTime();
  if (!Number.isFinite(t)) return { state: "missing", ageHours: null };
  const ageHours = (now.getTime() - t) / 3600000;
  if (ageHours < -0.25) return { state: "invalid", ageHours };
  const state = ageHours <= S.freshHours ? "fresh" : ageHours <= S.staleHours ? "aging" : "stale";
  return { state, ageHours: round(ageHours, 2) };
}

// ---- local-time helpers (no extra dependencies) ----
function localParts(date, tz) {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
  });
  const o = Object.fromEntries(f.formatToParts(date).map((p) => [p.type, p.value]));
  return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour, mi: +o.minute };
}
function zonedToUtc(y, m, d, h, mi, tz) {
  const guess = new Date(Date.UTC(y, m - 1, d, h, mi));
  const p = localParts(guess, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi);
  return new Date(guess.getTime() - (asUtc - guess.getTime()));
}

/**
 * Pick a start time that avoids the hot, high-evaporation part of the day.
 * Windows: 05:30-09:00 and 17:00-19:30 (local). Critical stress => start soon.
 */
export function suggestStart(now, tz, { critical = false, forTomorrow = false, avoidImmediate = false } = {}) {
  const lp = localParts(now, tz);
  const minutes = lp.h * 60 + lp.mi;
  const inMorning = minutes >= 330 && minutes < 540;
  const inEvening = minutes >= 1020 && minutes < 1170;
  const canStartSoon = (inMorning && minutes + 15 < 540) || (inEvening && minutes + 15 < 1170);
  if (!forTomorrow && (critical || (!avoidImmediate && canStartSoon))) {
    return { at: new Date(now.getTime() + 15 * 60000), note: critical ? "Soon: crop is under stress" : "Within the cool part of the day" };
  }
  const nextLocal = (dayOffset, h, mi) => {
    const base = new Date(Date.UTC(lp.y, lp.m - 1, lp.d + dayOffset));
    return zonedToUtc(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), h, mi, tz);
  };
  let at;
  if (!forTomorrow && minutes < 330 && !avoidImmediate) at = nextLocal(0, 5, 30);
  else if (!forTomorrow && minutes < 1020) at = nextLocal(0, 17, 0);
  else at = nextLocal(1, 5, 30);
  return { at, note: avoidImmediate ? "Next cool window after near-term rain risk" : "Cool part of the day, less water lost to evaporation" };
}

/** Expected effective rain over the next `days` forecast days (mm). */
export function effectiveRain(forecast = [], days = 2) {
  let mm = 0;
  for (const d of forecast.slice(0, days)) {
    const amt = Number(d?.rainAmount), pop = Number(d?.rainProbability);
    if (!Number.isFinite(amt) || !Number.isFinite(pop) || amt < S.minRainEventMm) continue;
    const expected = d?.expectedRainMm == null || d.expectedRainMm === "" ? NaN : Number(d.expectedRainMm);
    const expectedMm = Number.isFinite(expected) && expected >= 0
      ? expected
      : amt * (Math.min(Math.max(pop, 0), 100) / 100);
    mm += expectedMm * S.rainEffectiveness;
  }
  return mm;
}

/**
 * Main entry. `input` = { field, reading, weather, ml, now, timezone }.
 * Never throws for bad data: returns status 'needs_info' | 'invalid_data' |
 * 'stale_data' so the UI can explain instead of showing a made-up number.
 */
export function computeRecommendation(input) {
  const now = input.now ? new Date(input.now) : new Date();
  const tz = input.timezone || "Asia/Kolkata";
  const { field = {}, reading = null, weather = null, ml = null } = input;
  const warnings = [];
  const reasons = [];
  const base = {
    method: "FAO-56 water balance with safety layer",
    generatedAt: now.toISOString(),
    needsIrrigation: false, volumeLitres: 0, pendingVolumeLitres: 0, grossMm: 0, netMm: 0,
    durationMinutes: null, startAt: null, maxRuntimeHours: S.maxRuntimeHours,
    pump: { flowLpm: null, status: "not_configured" }
  };
  const fail = (status, label, msg, missing = [], extra = {}) => ({
    ...base, ...extra, status, statusLabel: label, action: "blocked", reasons: [msg], warnings, missing, mlCrossCheck: mlCheck(ml, null)
  });

  // 1) Required field information -- no guessing.
  const soil = resolveSoil(field.soilType);
  const crop = resolveCrop(field.crop);
  const stage = resolveStage(field.growthStage);
  const method = resolveMethod(field.irrigationMethod);
  const areaM2 = areaToM2(field.area, field.areaUnit);
  const missing = [];
  if (!areaM2) missing.push("field area and unit");
  if (!crop) missing.push(`a supported crop (got "${field.crop ?? ""}")`);
  if (!soil) missing.push("soil type");
  if (!stage) missing.push("crop growth stage");
  if (!method) missing.push("irrigation method (drip, sprinkler or surface)");
  if (missing.length) {
    return fail("needs_info", "More field details needed",
      `Please update this field and add: ${missing.join(", ")}. A recommendation without these would be a guess.`, missing);
  }

  // 2) Sensor reading must exist, be valid and not stale.
  if (!reading) return fail("needs_info", "No sensor reading yet", "No sensor reading has been saved for this field. Enter a reading or wait for the sensor.", ["sensor reading"]);
  if (reading.soilMoisture === null || reading.soilMoisture === undefined || reading.soilMoisture === "") {
    return fail("invalid_data", "Missing soil moisture", "The latest sensor reading has no soil-moisture value.");
  }
  const theta = Number(reading.soilMoisture);
  if (!Number.isFinite(theta) || theta < 0 || theta > 100) return fail("invalid_data", "Invalid soil moisture", "The latest soil-moisture value is not a valid percentage (0-100).");
  const fresh = readingFreshness(reading.recordedAt, now);
  if (fresh.state === "invalid" || fresh.state === "missing") {
    return fail("invalid_data", "Invalid reading time", "The reading time is missing or in the future.", [], { freshness: fresh });
  }
  if (fresh.state !== "fresh") {
    const sensorComparison = soil ? {
      lastMoisturePct: theta,
      configuredFieldCapacityPct: soil.fc,
      configuredWiltingPointPct: soil.wp,
      aboveFieldCapacity: theta > soil.fc
    } : null;
    const mismatchNote = sensorComparison?.aboveFieldCapacity
      ? ` The last recorded moisture (${theta}%) exceeds the configured field capacity (${soil.fc}%); this can reflect a saturated/flooded field, a soil-parameter mismatch, or sensor calibration and must be checked with a fresh reading.`
      : "";
    return fail("stale_data", "Fresh sensor reading required",
      `The latest reading is ${fresh.ageHours} hours old. Irrigation advice requires a reading no older than ${S.freshHours} hours.${mismatchNote}`,
      [], { freshness: fresh, sensorComparison });
  }


  // 3) Root-zone water balance.
  const rootDepthMm = crop.rootMaxM * stage.rootFraction * 1000;
  const fc = soil.fc, wp = soil.wp;
  const taw = ((fc - wp) / 100) * rootDepthMm;
  const raw = crop.mad * taw;
  const thetaTrigger = fc - crop.mad * (fc - wp);
  const depletion = Math.min(taw, Math.max(0, ((fc - theta) / 100) * rootDepthMm));
  const kc = cropKc(crop, stage.kc);
  const soilInfo = {
    fcPct: fc, wpPct: wp, thetaPct: theta, triggerPct: round(thetaTrigger),
    tawMm: round(taw), availableWaterRemainingMm: round(taw - depletion),
    rawMm: round(raw), depletionMm: round(depletion), rootDepthMm: round(rootDepthMm, 0)
  };
  const cropInfo = { key: crop.key, kc: round(kc, 2), mad: crop.mad, stage: stage.key };

  // 4) Weather: ET0 + effective rain.
  const forecast = Array.isArray(weather?.forecast) ? weather.forecast : [];
  let et0 = null;
  if (weather?.available && forecast.length && field.latitude != null && field.latitude !== "" && Number.isFinite(Number(field.latitude))) {
    const forecastDate = typeof forecast[0].date === "string" ? new Date(`${forecast[0].date}T12:00:00Z`) : now;
    et0 = hargreavesET0(forecast[0].tempMax, forecast[0].tempMin, field.latitude, dayOfYear(Number.isFinite(forecastDate.getTime()) ? forecastDate : now));
  }
  const etc = et0 === null ? null : round(et0, 2) * kc;
  if (!weather?.available) warnings.push("Weather forecast unavailable: rain and evaporation were NOT considered.");
  else if (et0 === null) warnings.push("Not enough weather data to estimate crop water use; decision uses soil moisture and rain only.");
  if (weather?.available && weather.source && weather.source !== "live") warnings.push("Weather is not live data; treat the rain estimate with caution.");
  const rainMm = weather?.available ? effectiveRain(forecast, 2) : 0;

  if (crop.key === "rice") {
    const strategy = field.riceManagementStrategy;
    const triggerCm = field.riceTriggerDepthCm === null || field.riceTriggerDepthCm === undefined || field.riceTriggerDepthCm === ""
      ? null : Number(field.riceTriggerDepthCm);
    const targetCm = field.riceTargetDepthCm === null || field.riceTargetDepthCm === undefined || field.riceTargetDepthCm === ""
      ? null : Number(field.riceTargetDepthCm);
    const measuredWaterDepthCm = reading.fieldWaterDepthCm === null || reading.fieldWaterDepthCm === undefined || reading.fieldWaterDepthCm === ""
      ? null
      : Number(reading.fieldWaterDepthCm);
    const validWaterDepthCm = Number.isFinite(measuredWaterDepthCm) && measuredWaterDepthCm >= 0 && measuredWaterDepthCm <= 100
      ? measuredWaterDepthCm
      : null;
    const missingRiceData = [];
    if (!["continuous_flooding", "alternate_wetting_drying"].includes(strategy)) {
      missingRiceData.push("choose the locally used rice-water strategy (continuous flooding or alternate wetting and drying)");
    }
    if (method.key !== "surface") missingRiceData.push("configure a suitable surface/flood irrigation method for flooded-rice water management");
    if (validWaterDepthCm === null) {
      missingRiceData.push(strategy === "continuous_flooding"
        ? "a current standing-water depth measured above the soil surface"
        : "a current water-table depth measured below the soil surface");
    }
    if (triggerCm === null || !Number.isFinite(triggerCm) || triggerCm <= 0) {
      missingRiceData.push(strategy === "alternate_wetting_drying"
        ? "the locally approved water-table trigger depth below soil"
        : "the locally approved minimum standing-water trigger depth");
    }
    if (targetCm === null || !Number.isFinite(targetCm) || targetCm <= 0) {
      missingRiceData.push("the locally approved standing-water refill target depth");
    }
    if (strategy === "continuous_flooding" && triggerCm != null && targetCm != null && targetCm <= triggerCm) {
      missingRiceData.push("a standing-water target depth greater than the trigger depth");
    }
    if (strategy === "alternate_wetting_drying" && triggerCm != null && triggerCm <= 0) {
      missingRiceData.push("a water-table trigger depth greater than 0 cm below soil");
    }

    const soilAssessment = theta > fc + S.saturationMarginPct
      ? { status: "wet", message: `Soil moisture (${theta}%) is above field capacity (${fc}%).` }
      : theta <= thetaTrigger
        ? { status: "below_threshold", message: `Soil moisture (${theta}%) is below the root-zone threshold (${round(thetaTrigger)}%), but rice irrigation is decided from the configured field-water measurement.` }
        : { status: "within_range", message: `Soil moisture (${theta}%) is above the root-zone threshold (${round(thetaTrigger)}%).` };
    const measurementMeaning = strategy === "continuous_flooding"
      ? "standing_water_above_soil_surface"
      : strategy === "alternate_wetting_drying" ? "water_table_below_soil_surface" : null;
    if (validWaterDepthCm !== null && !measurementMeaning) {
      missingRiceData.push("identify whether the current field-water reading is standing water above the soil or a water table below it; select a strategy and record a new measurement");
    } else if (validWaterDepthCm !== null && reading.fieldWaterMeasurementType !== measurementMeaning) {
      missingRiceData.push("a new field-water measurement recorded after selecting this rice strategy");
    }
    const riceWaterManagement = {
      strategy: strategy || null, measurementMeaning, fieldWaterDepthCm: validWaterDepthCm,
      triggerDepthCm: Number.isFinite(triggerCm) ? triggerCm : null,
      targetStandingWaterDepthCm: Number.isFinite(targetCm) ? targetCm : null,
      localTargetConfigured: missingRiceData.length === 0
    };
    if (missingRiceData.length) {
      return {
        ...base, status: "needs_info", statusLabel: "Rice water-management information required", action: "blocked",
        needsIrrigation: false, areaM2: round(areaM2, 2), efficiency: method.efficiency, irrigationMethod: method.key,
        et0Mm: round(et0, 2), etcMm: round(etc, 2), effectiveRainMm: round(rainMm),
        observedRainMm: Number.isFinite(Number(reading.rainfall)) ? round(Number(reading.rainfall)) : 0,
        soil: soilInfo, soilAssessment, crop: cropInfo, riceWaterManagement, freshness: fresh,
        missing: missingRiceData,
        reasons: [soilAssessment.message, `Safe rice irrigation advice needs: ${missingRiceData.join("; ")}. No irrigation amount or schedule can be approved until this is provided.`],
        warnings, timezone: tz, weatherSource: weather?.available ? (weather.source || "unknown") : "unavailable",
        mlCrossCheck: mlCheck(ml, null)
      };
    }

    const observedRain = Number.isFinite(Number(reading.rainfall)) ? Number(reading.rainfall) : 0;
    const forecastLoss = (etc ?? 0) - rainMm;
    let triggered, netNeedMm;
    if (strategy === "continuous_flooding") {
      triggered = validWaterDepthCm <= triggerCm;
      netNeedMm = Math.max(0, (targetCm - validWaterDepthCm) * 10 + forecastLoss);
    } else {
      triggered = validWaterDepthCm >= triggerCm;
      const soilRefillMm = Math.max(0, ((fc - theta) / 100) * rootDepthMm);
      netNeedMm = Math.max(0, soilRefillMm + targetCm * 10 + forecastLoss);
    }
    let status, label, action, needsIrrigation = false, netMm = 0, grossMm = 0;
    const riceReasons = [];
    if (!triggered) {
      status = "not_needed"; label = "No irrigation needed"; action = "wait";
      riceReasons.push(strategy === "continuous_flooding"
        ? `Standing water is ${validWaterDepthCm} cm, above the configured ${triggerCm} cm irrigation trigger.`
        : `The water table is ${validWaterDepthCm} cm below soil, shallower than the configured ${triggerCm} cm trigger.`);
    } else if (netNeedMm <= 0) {
      status = "defer_rain"; label = "Rain expected: wait"; action = "defer";
      riceReasons.push("Expected effective rain and crop water use do not leave a refill requirement; recheck the field-water measurement after rain.");
    } else {
      status = "irrigate"; label = "Irrigation needed"; action = "irrigate"; netMm = netNeedMm;
      riceReasons.push(strategy === "continuous_flooding"
        ? `Field water reached the locally configured trigger of ${triggerCm} cm; refill toward ${targetCm} cm standing water.`
        : `The water table reached the locally configured ${triggerCm} cm trigger; refill the root zone to field capacity and establish ${targetCm} cm standing water.`);
      if (rainMm > 0) riceReasons.push(`About ${round(rainMm)} mm of effective forecast rain was subtracted.`);
    }
    grossMm = netMm / method.efficiency;
    if (grossMm > S.maxGrossMmPerEvent) {
      status = "review_required"; label = "Rice water amount needs review"; action = "blocked";
      riceReasons.push(`The calculated refill (${round(grossMm)} mm) exceeds the ${S.maxGrossMmPerEvent} mm per-event safety limit; no partial rice irrigation is approved.`);
      netMm = 0; grossMm = 0;
    } else if (grossMm > 0 && grossMm < S.minGrossMm) {
      status = "not_needed"; label = "No irrigation needed"; action = "wait"; netMm = 0; grossMm = 0;
      riceReasons.push("The calculated refill is below the minimum useful irrigation cycle.");
    }
    grossMm = round(grossMm) ?? 0;
    netMm = round(netMm) ?? 0;
    let volumeLitres = grossMm > 0 ? Math.round(grossMm * areaM2) : 0;
    if (grossMm > 0 && reading.waterLevel != null && Number(reading.waterLevel) <= S.emptyReservoirPct) {
      status = "water_unavailable"; label = "Refill water storage first"; action = "blocked";
      riceReasons.push(`Water storage is almost empty (${reading.waterLevel}%). Refill it and update the reading before scheduling.`);
      grossMm = 0; netMm = 0; volumeLitres = 0;
    }
    if (weather?.available && etc === null) warnings.push("Crop water use could not be estimated from the available weather; only configured field-water depth was used.");
    if (!weather?.available) warnings.push("Weather forecast unavailable: rainfall and crop-water use were not included in the rice refill estimate.");
    warnings.push("Rice refill estimate covers configured field-water depth and root-zone refill to field capacity; local seepage and percolation losses are not estimated.");
    const flowLpm = flowToLpm(field.pumpFlowRate, field.pumpFlowUnit);
    const pump = { flowLpm, status: flowLpm === null ? "not_configured" : "ok", maxRuntimeHours: S.maxRuntimeHours, runtimeHours: null };
    let durationMinutes = null;
    if (grossMm > 0) {
      if (flowLpm === null) {
        status = "review_required"; label = "Pump validation requires review"; action = "blocked";
        riceReasons.push("A valid measured pump flow rate is required before this rice irrigation can be scheduled.");
      } else {
        durationMinutes = Math.max(1, Math.round(volumeLitres / flowLpm));
        pump.runtimeHours = round(durationMinutes / 60, 1);
        if (durationMinutes > S.maxRuntimeHours * 60) {
          pump.status = "unrealistic"; status = "review_required"; label = "Pump validation requires review"; action = "blocked";
          riceReasons.push(`The required pump runtime exceeds the ${S.maxRuntimeHours}-hour safety limit. Check the measured pump flow and field configuration; no irrigation session is approved.`);
        }
      }
    }
    if (grossMm > 0 && observedRain >= S.observedRainDeferMm) {
      status = "defer_rain"; label = "Recent rain recorded: recheck field water"; action = "defer";
      riceReasons.push(`The sensor recorded ${round(observedRain)} mm of rain. Check the field-water measurement again before scheduling.`);
      grossMm = 0; netMm = 0; volumeLitres = 0; durationMinutes = null;
    }
    const result = {
      ...base, status, statusLabel: label, action, needsIrrigation: grossMm > 0 && action !== "blocked" && action !== "defer",
      netMm, grossMm, volumeLitres, pendingVolumeLitres: 0, engineGrossMm: grossMm, areaM2: round(areaM2, 2),
      efficiency: method.efficiency, irrigationMethod: method.key, durationMinutes, pump,
      startAt: null, startNote: null, critical: false, maxRuntimeHours: S.maxRuntimeHours,
      et0Mm: round(et0, 2), etcMm: round(etc, 2), effectiveRainMm: round(rainMm), observedRainMm: round(observedRain),
      soil: soilInfo, soilAssessment, crop: cropInfo, riceWaterManagement, freshness: fresh,
      reasons: riceReasons, warnings, timezone: tz,
      weatherSource: weather?.available ? (weather.source || "unknown") : "unavailable"
    };
    result.mlCrossCheck = mlCheck(ml, result);
    return result;
  }

  // 5) Decision.
  let status, label, action, netMm = 0, forTomorrow = false;
  const critical = theta <= wp + 0.25 * (fc - wp);
  if (theta > fc + S.saturationMarginPct) {
    status = "saturated"; label = "Soil is already wet"; action = "wait";
    reasons.push(`Soil moisture (${theta}%) is above field capacity (${fc}%). Do not irrigate.`);
  } else if (depletion > raw) {
    const netNeed = Math.max(0, depletion - raw - rainMm);
    if (netNeed <= 0) {
      status = "defer_rain"; label = "Rain expected: wait"; action = "defer";
      reasons.push(`Forecast rain (about ${round(rainMm)} mm effective) should bring root-zone depletion back toward the readily available water limit.`);
    } else {
      status = "irrigate"; label = critical ? "Irrigate soon (crop stressed)" : "Irrigation needed"; action = "irrigate";
      netMm = netNeed;
      reasons.push(`Soil moisture (${theta}%) is below the level where ${crop.key} should be watered (${round(thetaTrigger)}%).`);
      reasons.push(`Apply only the depletion beyond readily available water (${round(raw)} mm) to bring the root zone back toward its trigger, not to field capacity.`);
      if (rainMm > 0) reasons.push(`About ${round(rainMm)} mm of forecast rain was subtracted.`);
    }
  } else {
    const nextDep = etc === null ? null : Math.min(taw, depletion + etc);
    if (nextDep !== null && nextDep >= raw) {
      const need = Math.max(0, nextDep - raw - rainMm);
      if (need <= 0.2 * raw) {
        status = "not_needed"; label = "No irrigation needed"; action = "wait";
        reasons.push("Projected root-zone depletion is only slightly beyond the readily available water limit; take another reading before planning an irrigation cycle.");
      } else {
        status = "plan_tomorrow"; label = "Irrigation due by tomorrow"; action = "plan"; forTomorrow = true;
        netMm = need;
        reasons.push(`At about ${round(etc)} mm/day crop water use, projected depletion will exceed the readily available water limit. The planned net depth restores only the amount beyond that limit.`);
        if (rainMm > 0) reasons.push(`About ${round(rainMm)} mm of forecast rain was subtracted.`);
      }
    } else {
      status = "not_needed"; label = "No irrigation needed"; action = "wait";
      reasons.push(`Soil moisture (${theta}%) is above the watering level (${round(thetaTrigger)}%).`);
    }
  }

  // 6) Gross depth, volume, caps (engine value first; ML may only fine-tune it inside a bounded band, step 6c).
  let grossMm = netMm / method.efficiency;
  if (grossMm > 0 && grossMm < S.minGrossMm) {
    reasons.push(`Calculated need (${round(grossMm)} mm) is too small to be worth a cycle.`);
    status = "not_needed"; label = "No irrigation needed"; action = "wait"; grossMm = 0; netMm = 0;
  }
  if (grossMm > S.maxGrossMmPerEvent) {
    warnings.push(`Calculated need was ${round(grossMm)} mm; limited to ${S.maxGrossMmPerEvent} mm per irrigation as a safety limit. Re-check after this cycle.`);
    grossMm = S.maxGrossMmPerEvent;
    netMm = grossMm * method.efficiency;
  }

  // 6b) Rain that the field sensor itself recorded. A big recent shower defers non-critical irrigation.
  const observedRain = Number.isFinite(Number(reading.rainfall)) ? Number(reading.rainfall) : 0;
  if (grossMm > 0 && (action === "irrigate" || action === "plan") && !critical && observedRain >= S.observedRainDeferMm) {
    status = "defer_rain"; label = "Recent rain recorded: wait"; action = "defer";
    reasons.push(`The sensor recorded ${round(observedRain)} mm of rain. Wait and take a fresh reading once the soil has settled before irrigating.`);
    grossMm = 0; netMm = 0;
  } else if (grossMm > 0 && observedRain >= S.minRainEventMm) {
    warnings.push(`${round(observedRain)} mm of rain was recorded at this field; check that the soil-moisture reading already shows it.`);
  }

  // 6c) ML assist: bounded fine-tuning only. It can NEVER start or cancel irrigation and never exceeds what refills the root zone.
  const engineGrossMm = round(grossMm) ?? 0;
  const capGrossMm = Math.max(0, netMm) / method.efficiency;
  const assist = grossMm > 0 && (action === "irrigate" || action === "plan") ? mlAssist({ ml, engineGrossMm: grossMm, capGrossMm }) : null;
  if (assist) {
    grossMm = assist.grossMm;
    netMm = grossMm * method.efficiency;
  }
  grossMm = round(grossMm) ?? 0;
  netMm = round(netMm) ?? 0;
  let needsIrrigation = grossMm > 0;
  let volumeLitres = needsIrrigation ? Math.round(grossMm * areaM2) : 0;
  if (!Number.isFinite(volumeLitres)) return fail("invalid_data", "Calculation error", "The water quantity could not be calculated safely.");

  // 7) Water availability & other warnings.
  let pendingVolumeLitres = 0;
  if (needsIrrigation && reading.waterLevel != null && Number(reading.waterLevel) <= S.emptyReservoirPct) {
    pendingVolumeLitres = Math.round(volumeLitres);
    status = "water_unavailable"; label = "Refill water storage first"; action = "blocked";
    reasons.push(`Water storage is almost empty (${reading.waterLevel}%). About ${pendingVolumeLitres} litres are needed; refill and update the reading.`);
    needsIrrigation = false; grossMm = 0; netMm = 0; volumeLitres = 0;
  } else if (needsIrrigation && reading.waterLevel != null && Number(reading.waterLevel) <= S.lowReservoirPct) {
    warnings.push(`Water storage is low (${reading.waterLevel}%). Check you have about ${Math.round(volumeLitres)} L available.`);
  }
  if (reading.waterLevel == null && needsIrrigation) warnings.push("Water storage level not reported; availability was not checked.");

  // 8) Pump runtime.
  const flowLpm = flowToLpm(field.pumpFlowRate, field.pumpFlowUnit);
  let pump = { flowLpm: null, status: "not_configured", maxRuntimeHours: S.maxRuntimeHours, runtimeHours: null }, durationMinutes = null;
  if (field.pumpFlowRate != null && field.pumpFlowRate !== "" && flowLpm === null) {
    pump = { ...pump, status: "invalid" };
    warnings.push("The pump flow rate saved for this field is not valid. Please correct it.");
  } else if (flowLpm !== null) {
    pump = { ...pump, flowLpm, status: "ok" };
    if (needsIrrigation) {
      const minutes = volumeLitres / flowLpm;
      pump.runtimeHours = Number.isFinite(minutes) ? round(minutes / 60, 1) : null;
      if (!Number.isFinite(minutes) || minutes > S.maxRuntimeHours * 60) {
        pump.status = "unrealistic";
        durationMinutes = Number.isFinite(minutes) ? Math.round(minutes) : null;
        warnings.push(`The pump would need ${Number.isFinite(minutes) ? round(minutes / 60, 1) + " hours" : "an unknown time"} (limit ${S.maxRuntimeHours} h). Check the measured pump flow and field configuration; no irrigation session is approved.`);
      } else durationMinutes = Math.max(1, Math.round(minutes));
    }
  } else if (needsIrrigation) {
    warnings.push("Pump flow rate is not set for this field, so the running time cannot be calculated. Add it in Farm Registration.");
  }

  let reviewReason = null;
  if (needsIrrigation && pump.status !== "ok") {
    reviewReason = pump.status === "not_configured"
      ? "A measured pump flow rate is required before this irrigation can be scheduled."
      : pump.status === "invalid"
        ? "The saved pump flow or its unit is invalid. Correct it using the measured flow rate before scheduling."
        : `Calculated pump runtime exceeds the ${S.maxRuntimeHours}-hour safety limit. No irrigation session is approved.`;
    status = "review_required";
    label = "Pump validation requires review";
    action = "blocked";
    reasons.push(reviewReason);
  }

  // 9) Timing.
  let startAt = null, startNote = null;
  if (needsIrrigation && pump.status === "ok" && durationMinutes !== null && durationMinutes <= S.maxRuntimeHours * 60) {
    const rainProbability = Number(weather?.current?.rainProbabilityNext3h);
    const rainDelay = Number.isFinite(rainProbability) && rainProbability >= 50 && !(critical && action === "irrigate");
    const s = suggestStart(now, tz, {
      critical: critical && action === "irrigate",
      forTomorrow,
      avoidImmediate: rainDelay
    });
    startAt = s.at.toISOString(); startNote = s.note;
  }

  const result = {
    ...base, status, statusLabel: label, action, needsIrrigation,
    netMm, grossMm, volumeLitres: Math.round(volumeLitres), pendingVolumeLitres,
    engineGrossMm, areaM2: round(areaM2, 2), efficiency: method.efficiency, irrigationMethod: method.key,
    durationMinutes, pump, startAt, startNote, critical, maxRuntimeHours: S.maxRuntimeHours,
    et0Mm: round(et0, 2), etcMm: round(etc, 2), effectiveRainMm: round(rainMm), observedRainMm: round(observedRain),
    soil: soilInfo, crop: cropInfo, freshness: fresh, reasons, warnings, timezone: tz,
    weatherSource: weather?.available ? (weather.source || "unknown") : "unavailable"
  };
  result.mlCrossCheck = mlCheck(ml, result, { engineGrossMm, assist });
  if (assist) result.reasons.push(`The learning model was used to fine-tune the amount (${engineGrossMm} mm -> ${assist.grossMm} mm), within safe limits.`);
  if (result.mlCrossCheck.status === "differs") result.warnings.push(result.mlCrossCheck.message);
  return result;
}

/**
 * Bounded ML assist. Returns { grossMm, adjustmentMm } or null (engine value kept).
 * Rules: needs a validated model (R2 >= mlMinValidationR2); blend 70% engine / 30% model; result stays within +/- mlBandPct of the engine value,
 * never above the amount that refills the root zone, never above the per-event cap, and never below the minimum worthwhile cycle.
 */
export function mlAssist({ ml, engineGrossMm, capGrossMm }) {
  if (!ml || ml.available !== true || ml.unit !== "mm" || !validMlDepth(ml.predictedGrossMm) || !(engineGrossMm > 0)) return null;
  if (!(Number(ml.validation?.r2) >= S.mlMinValidationR2)) return null;
  const pred = Math.min(Math.max(Number(ml.predictedGrossMm), 0), S.maxGrossMmPerEvent);
  const blended = (1 - S.mlBlend) * engineGrossMm + S.mlBlend * pred;
  const lo = (1 - S.mlBandPct) * engineGrossMm;
  const hi = Math.min((1 + S.mlBandPct) * engineGrossMm, Number.isFinite(capGrossMm) ? capGrossMm : Infinity, S.maxGrossMmPerEvent);
  if (hi < lo) return null;
  const g = Math.min(Math.max(blended, lo), hi);
  if (g < S.minGrossMm || Math.abs(g - engineGrossMm) < 0.05) return null;
  return { grossMm: round(g), adjustmentMm: round(g - engineGrossMm) };
}

/** Compare ML advice with the water-balance answer. ML never overrides it. */
export function mlCheck(ml, result, { engineGrossMm = null, assist = null } = {}) {
  if (!ml || ml.available !== true || ml.unit !== "mm" || !validMlDepth(ml.predictedGrossMm)) {
    const invalidUnit = ml?.available === true && ml.unit !== "mm";
    const invalidDepth = ml?.available === true && ml.unit === "mm" && !validMlDepth(ml.predictedGrossMm);
    return { status: "unavailable", used: false, message: invalidUnit
      ? "The learning model returned an unsupported unit; the recommendation uses the water-balance calculation only."
      : invalidDepth ? "The learning model returned an invalid depth; the recommendation uses the water-balance calculation only."
      : ml?.reason || "The learning model was not available; the recommendation uses the water-balance calculation only." };
  }
  const predicted = Math.max(0, Number(ml.predictedGrossMm));
  const common = { modelVersion: ml.modelVersion ?? null, modelName: ml.modelName ?? null, algorithm: ml.algorithm ?? null, trainedOn: ml.trainedOn ?? null, validation: ml.validation ?? null, predictions: ml.predictions ?? null, lstmUsed: Boolean(ml.lstm?.used) };
  if (!result) return { status: "unchecked", used: false, predictedGrossMm: round(predicted), ...common, message: "Model result not compared because the field data was incomplete." };
  const engine = engineGrossMm ?? result.grossMm ?? 0;
  const diff = Math.abs(predicted - engine);
  const differs = diff > Math.max(5, 0.4 * engine);
  return {
    status: differs ? "differs" : "agrees", used: Boolean(assist), adjustmentMm: assist?.adjustmentMm ?? 0, predictedGrossMm: round(predicted), engineGrossMm: engine, ...common,
    message: differs
      ? `The learning model suggested ${round(predicted)} mm but the safety calculation gave ${engine} mm. The model is advisory; the final amount follows the safety calculation${assist ? " with only a small bounded adjustment" : ""}.`
      : `The learning model (${round(predicted)} mm) agrees with the safety calculation (${engine} mm).`
  };
}

