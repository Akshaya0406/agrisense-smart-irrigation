import { PARAMS, resolveSoil } from "./agronomy.js";

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const r1 = (x) => Math.round(x * 10) / 10;
export const SCENARIOS = ["normal", "dry", "wet"];

/**
 * Builds ONE realistic simulated sensor reading so the farmer can test the system without hardware.
 * It continues from the field's previous reading (if any) so charts look natural; the result is stored with source "simulated_test"
 * and is clearly labelled "Test reading" in the app. `rng` is injectable so tests are deterministic.
 */
export function simulateReading(field, prev, scenario = "normal", rng = Math.random, now = new Date()) {
  if (!SCENARIOS.includes(scenario)) scenario = "normal";
  const soil = resolveSoil(field.soilType);
  const fc = soil?.fc ?? 30, wp = soil?.wp ?? 14;
  const start = prev?.soilMoisture != null ? Number(prev.soilMoisture) : (fc + wp) / 2 + 3;
  let m = scenario === "dry" ? Math.min(start - (4 + rng() * 4), wp + 2 + rng() * 3)
    : scenario === "wet" ? Math.max(start, fc - 4) + 6 + rng() * 6
      : start - (0.4 + rng() * 1.8) + (rng() - 0.5);
  m = clamp(m, 4, 55);
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: process.env.APP_TIMEZONE || "Asia/Kolkata" }).format(now));
  const dayHeat = 27 + 6 * Math.sin(((hour - 8) / 24) * 2 * Math.PI);
  const air = clamp(dayHeat + (rng() - 0.5) * 3 + (scenario === "dry" ? 3 : 0), 12, 44);
  const rain = scenario === "wet" ? r1(4 + rng() * 10) : 0;
  const prevWater = prev?.waterLevel != null ? Number(prev.waterLevel) : 75;
  return {
    soilMoisture: r1(m), soilTemperature: r1(air - 2 - rng() * 2), airTemperature: r1(air),
    humidity: r1(clamp(scenario === "wet" ? 82 + rng() * 10 : 70 - (air - 25) * 1.4 + (rng() - 0.5) * 8, 25, 98)),
    waterLevel: r1(clamp(prevWater - rng() * 1.5, 20, 100)), rainfall: rain, notes: `Test reading (${scenario}); not from a physical sensor.`
  };
}
export const _params = PARAMS; // (kept so tests can confirm the soil table is the one used)
