import pool from "../services/db.js";
import { loadOwnedField } from "./weatherController.js";
import { latestReading } from "../services/recommendationService.js";
import { readingFreshness } from "../services/agronomy.js";
import { answerWithSarvam, synthesizeSpeech, transcribeAudio, translateText } from "../services/sarvamService.js";

const L = (n) => Number(n ?? 0).toLocaleString("en-IN");
const has = (s, ...words) => words.some((w) => s.includes(w));

async function answerWithLLM(message, context) {
  // Supports local Ollama (/api/chat) without a paid API key, and OpenAI-compatible APIs.
  const apiKey = process.env.OPENAI_API_KEY;
  const configuredEndpoint = process.env.LLM_API_URL;
  // Prefer local Ollama whenever no cloud API key is supplied, even if an old
  // .env still contains a cloud URL. Never call a paid endpoint implicitly.
  const endpoint = (apiKey
    ? (configuredEndpoint || "https://api.openai.com/v1/chat/completions")
    : (configuredEndpoint && /^(https?:\/\/)?(127\.0\.0\.1|localhost)(:11434)?\//i.test(configuredEndpoint)
      ? configuredEndpoint
      : "http://127.0.0.1:11434/api/chat")).replace(/\/$/, "");
  const model = process.env.LLM_MODEL || (apiKey ? "gpt-4o-mini" : "llama3.2");
  const parsedEndpoint = new URL(endpoint);
  const localOllama = /\/(?:api\/)?chat$/i.test(parsedEndpoint.pathname) &&
    ["127.0.0.1", "localhost"].includes(parsedEndpoint.hostname) && /11434/.test(parsedEndpoint.port || "11434");
  // Do not silently call a paid cloud endpoint without an explicit API key.
  if (!localOllama && !apiKey) return null;

  const system = `You are AgriSense, a practical agricultural assistant. Answer in clear, farmer-friendly language across crop care, soil, pests, diseases, fertilizers, seeds, irrigation, weather, harvest, livestock, equipment and farm management. Clearly distinguish general guidance from the user's saved field data. Never invent readings, weather, diagnoses or irrigation schedules. For pesticides and fertilizers, advise following the product label and local agricultural guidance; do not invent exact doses. For irrigation, the saved water-balance safety recommendation is authoritative and any ML result is only a secondary check. Context: ${JSON.stringify(context)}`;
  try {
    const headers = { "Content-Type": "application/json" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const body = localOllama
      ? { model, stream: false,options: { temperature: 0.3, num_predict: 250 },messages: [{ role: "system", content: system }, { role: "user", content: message }] }
      : { model, temperature: 0.3, max_tokens: 700, messages: [{ role: "system", content: system }, { role: "user", content: message }] };
    const response = await fetch(endpoint, {
      method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(Number(process.env.LLM_TIMEOUT_MS) || 9000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.warn("AgriSense assistant model unavailable:", response.status, data?.error?.message || data?.error || "provider error");
      return null;
    }
    const answer = localOllama ? data?.message?.content : data?.choices?.[0]?.message?.content;
    return typeof answer === "string" && answer.trim() ? answer.trim() : null;
  } catch (error) {
    console.warn("AgriSense assistant model unavailable:", error.message);
    return null;
  }
}

function generalGuidance(message) {
  const q = message.toLowerCase();
  if (has(q, "pest", "insect", "aphid", "caterpillar", "worm")) return "For pest management, first identify the insect and check how much crop damage is present. Inspect both sides of leaves and several plants across the field. Remove badly affected plant parts where practical, encourage beneficial insects, and use an approved control only when needed. Follow the product label and local agricultural advice; do not spray in windy conditions or near people, livestock or water. Tell me the crop and describe the insect or damage for more targeted guidance.";
  if (has(q, "disease", "fungus", "fungal", "yellow", "spot", "rot", "wilt")) return "Yellowing, spots, wilting and rotting can have several causes, including disease, water stress and nutrient problems. Check whether symptoms occur on old or young leaves, whether they spread, and whether roots or stems are affected. Avoid applying a pesticide until the cause is reasonably identified. Share the crop, growth stage and a description or photo of the symptoms for more specific guidance.";
  if (has(q, "fertiliz", "nutrient", "urea", "npk", "manure", "compost")) return "Base fertilizer decisions on the crop, growth stage and preferably a soil test. Use the recommended product and local agricultural extension guidance; avoid applying extra fertilizer just because growth looks weak, since waterlogging, pests or disease can cause similar symptoms. Apply at the correct stage and keep fertilizer away from irrigation channels and water bodies. Tell me the crop, area and soil-test result if available.";
  if (has(q, "seed", "sow", "planting", "germinat")) return "Choose certified, locally suitable seed and follow the recommended sowing window for your area. Prepare a level seedbed, use the crop-specific seed rate and spacing recommended by your local agricultural department, and maintain enough moisture for germination without waterlogging. The best variety and sowing depth depend on crop, season and soil.";
  if (has(q, "harvest", "maturity", "ripen")) return "Harvest timing depends on the crop and variety. Look for crop-specific maturity signs, check a representative part of the field rather than one plant, and avoid harvesting when produce is wet if it can be safely delayed. Dry and store harvested produce properly to reduce mould and post-harvest losses.";
  if (has(q, "soil", "salinity", "ph", "erosion")) return "Good soil management starts with a soil test for pH, nutrients and salinity. Maintain organic matter with suitable compost or crop residues, avoid working very wet soil, and use drainage and erosion-control practices appropriate to the field. Soil amendments should be chosen from test results rather than guesswork.";
  if (has(q, "irrigat", "water", "dry", "drain", "watering")) return "Check soil moisture in the crop's active root zone before watering. Irrigate according to crop stage, soil type, recent rain and the field's water-holding capacity. Avoid both prolonged dryness and waterlogging. If you are asking about a registered AgriSense field, select that field so I can explain its latest saved reading and irrigation calculation.";
  if (has(q, "weather", "rain", "forecast")) return "Weather and rainfall can change irrigation needs. Check the Weather Forecast page for the live forecast linked to your registered farm location. Do not treat a general forecast as a measurement of rainfall received in your field; record actual field rainfall separately.";
  if (has(q, "livestock", "cow", "buffalo", "goat", "poultry", "cattle")) return "For livestock, provide clean drinking water, balanced feed, shade or shelter, and routine hygiene. Watch for changes in appetite, movement, breathing or milk production. Contact a qualified veterinarian promptly for illness; do not give medicines without veterinary advice. Tell me the animal type and the issue for more useful general guidance.";
  if (has(q, "pump", "motor", "equipment", "drip", "sprinkler")) return "For irrigation equipment, check the pump's rated flow and pressure, filters, leaks, valves and blocked emitters. Compare the actual flow with the manufacturer's rating and make sure the irrigation method suits the field. Do not run a pump using an AgriSense duration if the displayed flow rate or field area is uncertain.";
  return "I can help with crop selection, sowing, soil health, pests, diseases, fertilizer, irrigation, weather, harvesting, livestock and farm equipment. Tell me the crop, growth stage and what you are seeing, and I will give practical general guidance. For advice based on your own sensor readings or saved irrigation schedule, choose a registered field.";
}

export async function translate(req, res) {
  const text = String(req.body?.text || "").trim();
  const language = String(req.body?.language || "").toLowerCase();
  const sourceLanguage = String(req.body?.sourceLanguage || "auto").toLowerCase();
  if (text.length > 2000) return res.status(413).json({ error: "Text must be 2000 characters or fewer." });
  const result = await translateText({ text, language, sourceLanguage });
  return res.status(result.status).json(result.body);
}

export function sarvamStatus(_req, res) {
  const configured = Boolean(process.env.SARVAM_API_KEY);
  return res.json({
    configured,
    provider: configured ? "configured" : "awaiting_credentials",
    languages: ["English", "Hindi", "Kannada"],
    capabilities: { translation: configured, assistant: configured, speechToText: configured, textToSpeech: configured }
  });
}

export async function speechToText(req, res) {
  const result = await transcribeAudio({
    audio: req.body,
    mimeType: req.get("content-type"),
    language: String(req.query.language || "en").toLowerCase()
  });
  return res.status(result.status).json(result.body);
}

export async function textToSpeech(req, res) {
  const text = String(req.body?.text || "").trim();
  const language = String(req.body?.language || "").toLowerCase();
  const result = await synthesizeSpeech({ text, language });
  return res.status(result.status).json(result.body);
}

export async function chat(req, res) {
  try {
    const message = String(req.body?.message || "").trim().slice(0, 500);
    if (!message) return res.status(400).json({ error: "Type a question first." });

    let field = null, reading = null, schedule = null;
    let fieldIdToUse = req.body?.fieldId || null;
    if (!fieldIdToUse) { // no field chosen: use a field the farmer names in the question (or their only field for "my field/crop")
      try {
        const mine = (await pool.query(`SELECT fld.id, fld.field_name, fld.nickname FROM fields fld JOIN farms f ON f.id = fld.farm_id WHERE f.user_id = $1`, [req.user.id])).rows;
        const text = message.toLowerCase();
        const named = mine.filter((x) => [x.field_name, x.nickname].some((n) => n && n.length >= 3 && text.includes(String(n).toLowerCase())));
        if (named.length === 1) fieldIdToUse = named[0].id;
        else if (!named.length && mine.length === 1 && /\bmy (field|crop|soil|farm|plot)\b/.test(text)) fieldIdToUse = mine[0].id;
      } catch { /* field matching is a convenience only */ }
    }
    if (fieldIdToUse) {
      field = await loadOwnedField(req.user.id, fieldIdToUse);
      if (!field) return res.status(404).json({ error: "That field was not found in your account." });
      reading = await latestReading(field.fieldId);
      const saved = await pool.query(
        `SELECT created_at AS "createdAt", result FROM irrigation_schedules WHERE field_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 1`,
        [field.fieldId, req.user.id]
      );
      schedule = saved.rows[0] || null;
    }

    let answer = generalGuidance(message);
    let basis = "general";
    const sources = [];
    const q = message.toLowerCase();
    const rec = schedule?.result || null;

    if (field) {
      if (has(q, "moisture", "dry", "wet", "soil temperature", "humidity", "temperature", "water level")) {
        if (!reading) answer = `No sensor reading has been saved yet for ${field.fieldName}. Enter a manual reading or send a REST sensor reading first.`;
        else {
          const freshness = readingFreshness(reading.recordedAt);
          let measurement = "";
          if (has(q, "soil moisture", "moisture")) {
            measurement = `soil moisture is ${reading.soilMoisture ?? "not recorded"}%`;
          } else if (has(q, "soil temperature", "soil temp")) {
            measurement = `soil temperature is ${reading.soilTemperature ?? "not recorded"}°C`;
          } else if (has(q, "air temperature", "air temp")) {
            measurement = `air temperature is ${reading.airTemperature ?? "not recorded"}°C`;
          } else if (has(q, "humidity")) {
            measurement = `humidity is ${reading.humidity ?? "not recorded"}%`;
          } else if (has(q, "water level", "water depth")) {
            measurement = `water level is ${reading.waterLevel ?? "not recorded"}%`;
          } else if (has(q, "rainfall", "rain")) {
            measurement = `recorded rainfall is ${reading.rainfall ?? "not recorded"} mm`;
          } else {
            measurement = `soil moisture is ${reading.soilMoisture ?? "not recorded"}%, soil temperature is ${reading.soilTemperature ?? "not recorded"}°C, air temperature is ${reading.airTemperature ?? "not recorded"}°C, humidity is ${reading.humidity ?? "not recorded"}%, water level is ${reading.waterLevel ?? "not recorded"}% and rainfall is ${reading.rainfall ?? "not recorded"} mm`;
          }
          answer = `For ${field.fieldName}, the latest saved ${measurement}. It was recorded ${new Date(reading.recordedAt).toLocaleString()} (${freshness.state}).`;
          if (freshness.state !== "fresh") answer += " This reading may be outdated. Take a fresh sensor reading before making a watering decision.";
          sources.push("latest saved sensor reading"); basis = "your data";
        }
      } else if (has(q, "irrigat", "how much water", "litre", "liter", "pump time", "when should i water", "schedule")) {
        if (!rec) answer = `There is no saved irrigation recommendation yet for ${field.fieldName}. Save a current sensor reading, then update the Irrigation Schedule page.`;
        else {
          answer = `${rec.statusLabel}. ${(rec.reasons || []).join(" ")}`;
          if (rec.needsIrrigation) {
            answer += ` Saved recommendation: ${L(rec.volumeLitres)} litres (${rec.grossMm} mm).`;
            answer += rec.durationMinutes ? ` Estimated pump time: ${rec.durationMinutes} minutes at ${rec.pump?.flowLpm} L/min.` : " Pump running time is unavailable or unrealistic; check the pump flow rate and units before operating it.";
          }
          if (rec.warnings?.length) answer += ` Important notes: ${rec.warnings.join(" ")}`;
          answer += ` This recommendation was calculated ${new Date(schedule.createdAt).toLocaleString()}.`;
          sources.push("saved irrigation recommendation"); basis = "your data";
        }
      } else if (has(q, "sensor", "reading", "manual", "rest", "device")) {
        answer = `The registered sensor for ${field.fieldName} is ${field.sensorId} (${field.sensorStatus}). ` + (reading ? `Its latest reading was recorded ${new Date(reading.recordedAt).toLocaleString()} from ${reading.source}.` : "No reading has been received yet.");
        sources.push("registered field and sensor record"); basis = "your data";
      } else {
        const details = [
          `Field: ${field.fieldName}`,
          `Crop: ${field.crop || "not registered"}`,
          `Growth stage: ${field.growthStage || "not registered"}`,
          `Soil type: ${field.soilType || "not registered"}`,
          `Area: ${field.area ?? "not registered"} ${field.areaUnit || ""}`,
          `Irrigation method: ${field.irrigationMethod || "not registered"}`
        ];

        if (reading) {
          details.push(
            `Latest soil moisture: ${reading.soilMoisture ?? "not recorded"}%`,
            `Soil temperature: ${reading.soilTemperature ?? "not recorded"}°C`,
            `Air temperature: ${reading.airTemperature ?? "not recorded"}°C`,
            `Humidity: ${reading.humidity ?? "not recorded"}%`,
            `Water level: ${reading.waterLevel ?? "not recorded"}%`,
            `Field water depth: ${reading.fieldWaterDepthCm ?? "not recorded"} cm`,
            `Rainfall: ${reading.rainfall ?? "not recorded"} mm`,
            `Reading time: ${new Date(reading.recordedAt).toLocaleString()}`
          );
        } else {
          details.push("No sensor reading is currently saved for this field.");
        }

        answer = `${generalGuidance(message)}\n\nInformation for ${field.fieldName}:\n${details.join("\n")}`;
        sources.push("registered field profile and latest saved readings");
        basis = "your data";
      }
    }

    const context = {
      field: field ? { fieldName: field.fieldName, crop: field.crop, soilType: field.soilType, growthStage: field.growthStage, area: field.area, areaUnit: field.areaUnit } : null,
      latestReading: reading ? { soilMoisture: reading.soilMoisture, soilTemperature: reading.soilTemperature, airTemperature: reading.airTemperature, humidity: reading.humidity, waterLevel: reading.waterLevel, rainfall: reading.rainfall, recordedAt: reading.recordedAt, source: reading.source } : null,
      savedAdvice: rec ? { statusLabel: rec.statusLabel, needsIrrigation: rec.needsIrrigation, litres: rec.volumeLitres, mm: rec.grossMm, reasons: rec.reasons, warnings: rec.warnings } : null
    };
    // Data-specific irrigation and sensor answers remain authoritative; AI adds context only to general questions.
    const authoritativeAnswer = sources.some((source) => [
      "latest saved sensor reading",
      "saved irrigation recommendation",
      "registered field and sensor record"
    ].includes(source));
    const ai = authoritativeAnswer ? null : await answerWithSarvam({ message, context }) || await answerWithLLM(message, context);
    if (ai) {
      if (basis === "your data") answer += `\n\nAdditional farming guidance: ${ai}`;
      else { answer = ai; basis = "AI assistant"; }
      sources.push("AI assistant");
    }

    res.json({ answer, basis, sources, field: field ? { fieldId: field.fieldId, fieldName: field.fieldName } : null, aiUsed: Boolean(ai),
      note: ai ? "AI-generated guidance. Irrigation amounts remain governed by the AgriSense safety calculation." : "Local farming guidance is active. Field-specific answers use saved readings and schedules when a field is selected." });
  } catch (error) {
    console.error("Assistant error:", error.message);
    res.status(500).json({ error: "The assistant could not answer right now." });
  }
}
