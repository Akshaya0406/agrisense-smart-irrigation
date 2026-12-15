
const OWM = "https://api.openweathermap.org";
const cache = new Map(); // key -> { at, data }
const TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8000;

const key = () => process.env.OPENWEATHER_API_KEY?.trim();
async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(body?.message || `HTTP ${res.status}`); e.status = res.status; throw e; }
  return body;
}

/** Resolve a place name to coordinates (used once, at farm registration). */
export async function geocode(location) {
  if (!key() || !String(location || "").trim()) return null;
  try {
    const u = new URL(`${OWM}/geo/1.0/direct`);
    u.searchParams.set("q", String(location).trim()); u.searchParams.set("limit", "1"); u.searchParams.set("appid", key());
    const rows = await getJson(u);
    if (Array.isArray(rows) && rows[0] && Number.isFinite(rows[0].lat)) return { latitude: rows[0].lat, longitude: rows[0].lon, matched: [rows[0].name, rows[0].state, rows[0].country].filter(Boolean).join(", ") };
  } catch (e) { console.error("Geocoding failed:", e.message); }
  return null;
}

/** Manual location search: up to 5 candidates {name, state, country, latitude, longitude, label}. */
export async function searchPlaces(q) {
  if (!key()) return { available: false, places: [], reason: "Place search needs the weather service key (OPENWEATHER_API_KEY). You can still type latitude and longitude." };
  try {
    const u = new URL(`${OWM}/geo/1.0/direct`);
    u.searchParams.set("q", String(q).trim()); u.searchParams.set("limit", "5"); u.searchParams.set("appid", key());
    const rows = await getJson(u);
    const places = (Array.isArray(rows) ? rows : []).filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lon))
      .map((x) => ({ name: x.name, state: x.state || null, country: x.country || null, latitude: x.lat, longitude: x.lon, label: [x.name, x.state, x.country].filter(Boolean).join(", ") }));
    return { available: true, places };
  } catch (e) { console.error("Place search failed:", e.message); return { available: false, places: [], reason: "Place search is not available right now. You can type latitude and longitude instead." }; }
}

/** Reverse lookup for the device's GPS position. */
export async function reversePlace(lat, lon) {
  if (!key()) return { available: false, label: null, reason: "Place names need the weather service key; the coordinates are still saved." };
  try {
    const u = new URL(`${OWM}/geo/1.0/reverse`);
    u.searchParams.set("lat", String(lat)); u.searchParams.set("lon", String(lon)); u.searchParams.set("limit", "1"); u.searchParams.set("appid", key());
    const rows = await getJson(u);
    const x = Array.isArray(rows) ? rows[0] : null;
    return { available: true, label: x ? [x.name, x.state, x.country].filter(Boolean).join(", ") : null };
  } catch (e) { console.error("Reverse lookup failed:", e.message); return { available: false, label: null, reason: "Could not look up a place name; the coordinates are still saved." }; }
}

/** Group 3-hourly OpenWeatherMap entries into real per-day totals (local date of the place). */
export function aggregateDaily(list = [], tzOffsetSec = 0, maxDays = 5) {
  const days = new Map();
  for (const item of list) {
    const local = new Date((item.dt + tzOffsetSec) * 1000);
    const date = local.toISOString().slice(0, 10);
    const d = days.get(date) || { date, tempMax: -Infinity, tempMin: Infinity, rainAmount: 0, expectedRainMm: 0, rainProbability: 0,
      windSpeedTotal: 0, humidityTotal: 0, windSamples: 0, humiditySamples: 0, slots: 0, conditions: {} };
    const t = item.main?.temp;
    if (Number.isFinite(t)) { d.tempMax = Math.max(d.tempMax, item.main.temp_max ?? t); d.tempMin = Math.min(d.tempMin, item.main.temp_min ?? t); }
    const rainMm = Number(item.rain?.["3h"] || 0);
    const probability = Math.min(1, Math.max(0, Number(item.pop) || 0));
    d.rainAmount += rainMm;
    d.expectedRainMm += rainMm * probability;
    d.rainProbability = Math.max(d.rainProbability, Math.round(probability * 100));
    if (Number.isFinite(Number(item.wind?.speed))) { d.windSpeedTotal += Number(item.wind.speed); d.windSamples += 1; }
    if (Number.isFinite(Number(item.main?.humidity))) { d.humidityTotal += Number(item.main.humidity); d.humiditySamples += 1; }
    const c = item.weather?.[0]?.main; if (c) d.conditions[c] = (d.conditions[c] || 0) + 1;
    d.slots += 1; days.set(date, d);
  }
  return [...days.values()].slice(0, maxDays).map((d) => ({
    date: d.date,
    day: new Date(d.date + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }),
    tempMax: Number.isFinite(d.tempMax) ? Math.round(d.tempMax * 10) / 10 : null,
    tempMin: Number.isFinite(d.tempMin) ? Math.round(d.tempMin * 10) / 10 : null,
    rainAmount: Math.round(d.rainAmount * 10) / 10, expectedRainMm: Math.round(d.expectedRainMm * 10) / 10,
    rainProbability: d.rainProbability,
    windSpeed: d.windSamples ? Math.round((d.windSpeedTotal / d.windSamples) * 10) / 10 : null,
    humidity: d.humiditySamples ? Math.round(d.humidityTotal / d.humiditySamples) : null,
    condition: Object.entries(d.conditions).sort((a, b) => b[1] - a[1])[0]?.[0] || null,
    partial: d.slots < 8   // first/last day may cover only part of the day
  }));
}

/**
 * Live weather for coordinates. Never fabricates: on any failure returns
 * { available:false, reason } so callers can show an honest unavailable state.
 */
export async function getWeather(latitude, longitude) {
  const lat = Number(latitude), lon = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return { available: false, reason: "This field has no valid GPS coordinates. Edit the farm and add its location or coordinates." };
  }
  if (!key()) return { available: false, reason: "No weather API key is configured on the server (OPENWEATHER_API_KEY)." };
  const ck = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.at < TTL_MS) return { ...hit.data, cached: true };
  try {
    const mk = (path) => { const u = new URL(`${OWM}/data/2.5/${path}`); u.searchParams.set("lat", lat); u.searchParams.set("lon", lon); u.searchParams.set("units", "metric"); u.searchParams.set("appid", key()); return u; };
    const [cur, fc] = await Promise.all([getJson(mk("weather")), getJson(mk("forecast"))]);
    const tz = fc.city?.timezone ?? cur.timezone ?? 0;
    const data = {
      available: true, source: "live", provider: "OpenWeatherMap",
      fetchedAt: new Date().toISOString(), observedAt: cur.dt ? new Date(cur.dt * 1000).toISOString() : null,
      place: cur.name || fc.city?.name || null, coordinates: { lat, lon },
      current: {
        temp: cur.main?.temp ?? null, feelsLike: cur.main?.feels_like ?? null, humidity: cur.main?.humidity ?? null,
        windSpeed: cur.wind?.speed ?? null, condition: cur.weather?.[0]?.main ?? null, description: cur.weather?.[0]?.description ?? null,
        rainLastHourMm: cur.rain?.["1h"] ?? 0,
        rainProbabilityNext3h: Math.round(((fc.list?.[0]?.pop) || 0) * 100)
      },
      forecast: aggregateDaily(fc.list, tz, 5)
    };
    cache.set(ck, { at: Date.now(), data });
    return data;
  } catch (e) {
    console.error("OpenWeatherMap request failed:", e.status || "", e.message);
    const reason = e.status === 401 ? "The weather API key was rejected (OpenWeatherMap returned 401). Check OPENWEATHER_API_KEY; newly created keys can take up to a few hours to activate."
      : e.name === "TimeoutError" ? "The weather service did not respond in time." : "The weather service could not be reached.";
    return { available: false, reason };
  }
}

export async function saveWeatherSnapshot({ farmId, fieldId, userScoped = true }, w) {
  if (!w?.available || w.cached) return;
  try {
    const { default: pool } = await import("./db.js");
    await pool.query(
      `INSERT INTO weather_history (farm_id, field_id, latitude, longitude, location, provider, temperature, humidity, rainfall_mm, rain_probability, condition, payload)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)`,
      [farmId || null, fieldId || null, w.coordinates.lat, w.coordinates.lon, w.place || `${w.coordinates.lat},${w.coordinates.lon}`, w.provider,
        w.current.temp, w.current.humidity, w.current.rainLastHourMm, w.current.rainProbabilityNext3h, w.current.condition,
        JSON.stringify({ current: w.current, forecast: w.forecast })]
    );
  } catch (e) { console.error("Weather history save failed:", e.message); }
}
