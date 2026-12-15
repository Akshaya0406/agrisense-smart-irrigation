/**
 * Calls the separate FastAPI model service. Returns { available:false, reason }
 * on ANY problem -- it never fabricates a prediction.
 */
const base = () => (process.env.ML_API_URL || "").replace(/\/$/, "");
const headers = () => ({ "Content-Type": "application/json", "X-Service-Token": process.env.ML_SERVICE_TOKEN || "" });

export async function mlFetch(path, { method = "GET", body, timeoutMs = 5000, raw = false } = {}) {
  if (!base()) { const e = new Error("ML_API_URL is not configured."); e.code = "ML_NOT_CONFIGURED"; throw e; }
  const res = await fetch(`${base()}${path}`, { method, headers: headers(), body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
  if (raw) return res;
  const json = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(json?.detail || json?.error || `ML service HTTP ${res.status}`); e.status = res.status; throw e; }
  return json;
}

export function buildMlInput(field, reading, weather, now = new Date(), history = []) {
  const f0 = weather?.available ? weather.forecast?.[0] : null;
  const rain2d = weather?.available ? (weather.forecast || []).slice(0, 2) : [];
  return {
    soilMoisture: reading.soilMoisture, soilTemperature: reading.soilTemperature ?? null, airTemperature: reading.airTemperature ?? null,
    humidity: reading.humidity ?? null, rainfall24h: reading.rainfall ?? null,
    forecastRainMm: weather?.available ? rain2d.reduce((s, d) => s + (Number(d.rainAmount) || 0), 0) : null,
    forecastRainProb: weather?.available ? Math.max(0, ...rain2d.map((d) => Number(d.rainProbability) || 0)) : null,
    tmax: f0?.tempMax ?? null, tmin: f0?.tempMin ?? null,
    latitude: field.latitude ?? null, dayOfYear: Math.floor((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - Date.UTC(now.getUTCFullYear(), 0, 0)) / 86400000),
    crop: field.crop, soilType: field.soilType, growthStage: field.growthStage, irrigationMethod: field.irrigationMethod,
    ...(history?.length ? { history } : {})
  };
}

export async function predictAdvisory(field, reading, weather, now = new Date(), history = []) {
  try {
    const out = await mlFetch("/predict", { method: "POST", body: buildMlInput(field, reading, weather, now, history), timeoutMs: 6000 });
    if (out.unit !== "mm") return { available: false, reason: "The model returned an unsupported prediction unit; the agronomy calculation was used." };
    if (out.predictedGrossMm === null || out.predictedGrossMm === undefined || out.predictedGrossMm === "" ||
        !Number.isFinite(Number(out.predictedGrossMm)) || Number(out.predictedGrossMm) < 0) {
      return { available: false, reason: "The model returned no valid non-negative depth." };
    }
    return { available: true, unit: out.unit, predictedGrossMm: Number(out.predictedGrossMm), modelVersion: out.modelVersion, modelName: out.modelName, algorithm: out.algorithm,
      trainedOn: out.trainedOn, validation: out.validation ?? null, predictions: out.predictions ?? null, lstm: out.lstm ?? null };
  } catch (e) {
    const reason = e.code === "ML_NOT_CONFIGURED" ? "The model service is not configured."
      : e.status === 503 ? "No trained model is available yet. Train the models first (see the README)."
      : e.name === "TimeoutError" || e.cause?.code === "ECONNREFUSED" || e.cause?.code === "UND_ERR_CONNECT_TIMEOUT" ? "The model service is not running."
      : `The model service could not give a prediction (${e.message}).`;
    return { available: false, reason };
  }
}
