import { PARAMS } from "./agronomy.js";

const num = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const round = (value, places = 1) =>
  Number.isFinite(value) ? Number(value.toFixed(places)) : null;

const localParts = (date, timezone) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return { year: Number(values.year), month: Number(values.month), day: Number(values.day) };
};

const localDate = (date, timezone) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date);

function localTimeToUtc(year, month, day, hour, minute, timezone) {
  const guess = new Date(Date.UTC(year, month - 1, day, hour, minute));
  const formatted = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).formatToParts(guess);
  const values = Object.fromEntries(formatted.map((part) => [part.type, part.value]));
  const localAsUtc = Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day), Number(values.hour), Number(values.minute));
  return new Date(guess.getTime() + Date.UTC(year, month - 1, day, hour, minute) - localAsUtc);
}

function reviewResult({ volumeLitres, flowLpm, maxRuntimeHours, reason, durationMinutes = null }) {
  const maxRuntimeMinutes = maxRuntimeHours * 60;
  const maxSessionLitres = flowLpm > 0 ? flowLpm * maxRuntimeMinutes : null;
  return {
    status: "review_required",
    volumeLitres,
    durationMinutes: round(durationMinutes),
    flowLpm: flowLpm > 0 ? flowLpm : null,
    maxRuntimeHours,
    maxSessionLitres: round(maxSessionLitres, 0),
    pendingVolumeLitres: maxSessionLitres === null ? null : Math.max(0, Math.round(volumeLitres - maxSessionLitres)),
    slots: [],
    sessions: [],
    sessionCount: 0,
    recommendedSlot: null,
    message: reason
  };
}

function overlaps(startAt, durationMinutes, existingSessions) {
  const start = startAt.getTime();
  const end = start + durationMinutes * 60000;
  return existingSessions.some((session) => {
    const otherStart = new Date(session.startAt).getTime();
    const otherDuration = num(session.durationMinutes);
    if (!Number.isFinite(otherStart) || otherDuration === null || otherDuration <= 0) return false;
    return start < otherStart + otherDuration * 60000 && otherStart < end;
  });
}

function slotReason({ windowName, forecast, rainProbability, forecastRainMm, temperature, windSpeed }) {
  const reasons = [windowName === "morning" ? "A cooler morning window can reduce water loss." : "An evening window avoids the hottest part of the day."];
  if (!forecast) reasons.push("Weather forecast is unavailable, so check local conditions before starting.");
  else if (rainProbability >= 60 || forecastRainMm >= 3) reasons.push("Rain is possible; check the forecast again before pumping.");
  else reasons.push("Little forecast rain is expected.");
  if (temperature !== null && temperature >= 35) reasons.push("The forecast is hot, so use the earliest suitable time.");
  if (windSpeed !== null && windSpeed >= 3) reasons.push(`Forecast wind is ${round(windSpeed, 1)} m/s; lower-wind times are ranked higher.`);
  return reasons.join(" ");
}

/**
 * Ranks practical time slots using the exact water requirement from agronomy.
 * The optimizer may choose timing, but never changes the required volume.
 */
export function optimizeIrrigationSlots(input = {}) {
  const volumeLitres = num(input.volumeLitres);
  const flowLpm = num(input.flowLpm);
  const maxRuntimeHours = num(PARAMS?.safety?.maxRuntimeHours) ?? 12;

  if (volumeLitres === null || volumeLitres <= 0) {
    return {
      status: "not_scheduled",
      volumeLitres: Math.max(0, volumeLitres || 0),
      durationMinutes: null,
      flowLpm: flowLpm > 0 ? flowLpm : null,
      maxRuntimeHours,
      slots: [],
      sessions: [],
      sessionCount: 0,
      recommendedSlot: null,
      message: "A positive agronomy-calculated water requirement is required."
    };
  }

  if (input.waterAvailable === false) {
    return reviewResult({ volumeLitres, flowLpm, maxRuntimeHours, reason: "Water availability is insufficient. Confirm the water supply before scheduling." });
  }

  if (!["ok", "unrealistic"].includes(input.pumpStatus) || flowLpm === null || flowLpm <= 0) {
    const reason = input.pumpStatus === "invalid"
      ? "The measured pump flow or its unit is invalid. Correct it and recalculate before scheduling."
      : "A valid measured pump flow rate is required before scheduling.";
    return reviewResult({ volumeLitres, flowLpm: null, maxRuntimeHours, reason });
  }

  const durationMinutes = volumeLitres / flowLpm;
  if (!Number.isFinite(durationMinutes) || durationMinutes > maxRuntimeHours * 60) {
    return reviewResult({
      volumeLitres,
      flowLpm,
      maxRuntimeHours,
      durationMinutes,
      reason: `Required pump time exceeds the ${maxRuntimeHours}-hour safety limit. No irrigation session is approved; verify the measured pump flow and field configuration.`
    });
  }

  const timezone = input.timezone || "Asia/Kolkata";
  const now = input.now ? new Date(input.now) : new Date();
  if (!Number.isFinite(now.getTime())) {
    return reviewResult({ volumeLitres, flowLpm, maxRuntimeHours, durationMinutes, reason: "Current time is invalid; recalculate before scheduling." });
  }
  const forecast = Array.isArray(input.forecast) ? input.forecast : [];
  const forecastByDate = new Map(forecast.filter((day) => day?.date).map((day) => [day.date, day]));
  const existingSessions = Array.isArray(input.existingSessions) ? input.existingSessions : [];
  const days = localParts(now, timezone);
  const slots = [];

  for (let dayOffset = 0; dayOffset < 5; dayOffset += 1) {
    const date = new Date(Date.UTC(days.year, days.month - 1, days.day + dayOffset));
    const year = date.getUTCFullYear(), month = date.getUTCMonth() + 1, day = date.getUTCDate();
    const dateKey = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const dayForecast = forecastByDate.get(dateKey) || null;
    const rainProbability = Math.min(100, Math.max(0, num(dayForecast?.rainProbability) ?? 0));
    const forecastRainMm = Math.max(0, num(dayForecast?.expectedRainMm) ?? num(dayForecast?.rainAmount) ?? 0);
    const temperature = num(dayForecast?.tempMax) ?? num(dayForecast?.temperature);
    const windSpeed = num(dayForecast?.windSpeed);
    const windPenalty = windSpeed === null ? 0 : Math.min(20, windSpeed * (input.irrigationMethod === "sprinkler" ? 2 : 0.5));

    for (const window of [
      { name: "morning", startMinute: 330, endMinute: 660 },
      { name: "evening", startMinute: 1020, endMinute: 1320 }
    ]) {
      for (let minute = window.startMinute; minute + durationMinutes <= window.endMinute; minute += 60) {
        const startAt = localTimeToUtc(year, month, day, Math.floor(minute / 60), minute % 60, timezone);
        const endAt = new Date(startAt.getTime() + durationMinutes * 60000);
        if (startAt.getTime() < now.getTime() + 10 * 60000 || overlaps(startAt, durationMinutes, existingSessions)) continue;

        const heatPenalty = temperature === null ? 0 : Math.max(0, temperature - 30) * 1.5;
        const rainPenalty = rainProbability * 0.45 + forecastRainMm * 4;
        const unknownWeatherPenalty = dayForecast ? 0 : 12;
        const distancePenalty = dayOffset * 2;
        const windowBonus = window.name === "morning" ? 2 : 0;
        const score = Math.max(0, Math.min(100, 100 - heatPenalty - rainPenalty - windPenalty - unknownWeatherPenalty - distancePenalty + windowBonus));
        const weatherSummary = dayForecast
          ? `${dayForecast.condition || "Forecast"}; ${rainProbability}% rain chance; about ${round(forecastRainMm, 1)} mm expected${temperature === null ? "" : `; high ${round(temperature, 1)}°C`}`
          : "Forecast unavailable";
        const completeWeatherSummary = dayForecast && windSpeed !== null
          ? `${weatherSummary}; wind ${round(windSpeed, 1)} m/s`
          : weatherSummary;
        const name = window.name === "morning" ? "Morning" : "Evening";
        slots.push({
          name,
          date: dateKey,
          startAt: startAt.toISOString(),
          endAt: endAt.toISOString(),
          durationMinutes: round(durationMinutes),
          waterLitres: Math.round(volumeLitres),
          score: round(score),
          rainProbability,
          forecastRainMm: round(forecastRainMm),
          temperature,
          weatherSummary: completeWeatherSummary,
          reason: slotReason({ windowName: window.name, forecast: dayForecast, rainProbability, forecastRainMm, temperature, windSpeed }),
          status: "suggested"
        });
      }
    }
  }

  slots.sort((a, b) => b.score - a.score || new Date(a.startAt) - new Date(b.startAt));
  const rankedSlots = slots.slice(0, 6).map((slot, index) => ({ ...slot, rank: index + 1 }));
  if (!rankedSlots.length) {
    return {
      status: "no_suitable_slot",
      volumeLitres: Math.round(volumeLitres),
      durationMinutes: round(durationMinutes),
      flowLpm,
      maxRuntimeHours,
      slots: [],
      sessions: [],
      sessionCount: 0,
      recommendedSlot: null,
      message: "No available morning or evening window can fit this pump session without conflicting with another scheduled irrigation. Check existing plans and pump runtime."
    };
  }

  const recommendedSlot = rankedSlots[0];
  const sessions = rankedSlots.map((slot, index) => ({
    sessionNumber: index + 1,
    volumeLitres: Math.round(volumeLitres),
    durationMinutes: slot.durationMinutes,
    durationHours: round(durationMinutes / 60, 2),
    startTime: slot.startAt,
    endTime: slot.endAt,
    windowName: slot.name,
    score: slot.score,
    status: "proposed"
  }));
  return {
    status: "optimized",
    volumeLitres: Math.round(volumeLitres),
    durationMinutes: round(durationMinutes),
    flowLpm,
    maxRuntimeHours,
    urgency: num(input.triggerMoisture) !== null && num(input.soilMoisture) !== null
      ? Math.round(Math.max(0, Math.min(1, (num(input.triggerMoisture) - num(input.soilMoisture)) / num(input.triggerMoisture))) * 100)
      : null,
    slots: rankedSlots,
    sessions,
    sessionCount: rankedSlots.length,
    recommendedSlot,
    method: "agronomy-approved volume with weather-ranked, conflict-checked time windows",
    waterAvailability: input.waterAvailable === true ? "confirmed" : "not_reported",
    safetyNote: "The agronomy engine determines water demand. Slots only select a time and are offered only when measured-flow runtime is within the configured limit."
  };
}

export function validateSelectedStart({ startAt, durationMinutes, timezone = "Asia/Kolkata", now = new Date(), existingSessions = [] } = {}) {
  const start = new Date(startAt);
  const current = new Date(now);
  const duration = num(durationMinutes);
  if (!startAt || !Number.isFinite(start.getTime())) return { ok: false, reason: "Choose a valid irrigation date and time." };
  if (!Number.isFinite(current.getTime()) || start.getTime() < current.getTime() + 10 * 60000) return { ok: false, reason: "Choose a start time at least 10 minutes from now." };
  if (start.getTime() > current.getTime() + 5 * 86400000) return { ok: false, reason: "Choose a date within the next 5 days so the forecast remains useful." };
  if (duration === null || duration <= 0 || duration > (num(PARAMS?.safety?.maxRuntimeHours) ?? 12) * 60) return { ok: false, reason: "This irrigation duration is not within the pump safety limit." };
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" })
    .formatToParts(start);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const minute = Number(values.hour) * 60 + Number(values.minute);
  const windowEnd = minute < 720 ? 660 : 1320;
  const inWindow = (minute >= 330 && minute < 660) || (minute >= 1020 && minute < 1320);
  if (!inWindow || minute + duration > windowEnd) return { ok: false, reason: "Choose a morning (05:30-11:00) or evening (17:00-22:00) time that can fit the full pump duration." };
  if (overlaps(start, duration, existingSessions)) return { ok: false, reason: "This time conflicts with another scheduled irrigation for this field." };
  return { ok: true, startAt: start.toISOString(), endAt: new Date(start.getTime() + duration * 60000).toISOString() };
}

