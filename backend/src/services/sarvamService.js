const LANGUAGE_CODES = { en: "en-IN", hi: "hi-IN", kn: "kn-IN" };
const LANGUAGE_NAMES = { en: "English", hi: "Hindi", kn: "Kannada" };
const DEFAULT_TIMEOUT_MS = 10000;

function timeoutSignal() {
  const timeoutMs = Math.min(Math.max(Number(process.env.SARVAM_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS, 1000), 30000);
  return AbortSignal.timeout(timeoutMs);
}

function failed(status, error, provider = "failed") {
  return { status, body: { error, provider } };
}

export async function translateText({
  text,
  language,
  sourceLanguage = "auto",
  apiKey = process.env.SARVAM_API_KEY,
  apiUrl = process.env.SARVAM_TRANSLATE_API_URL || "https://api.sarvam.ai/translate",
  model = process.env.SARVAM_TRANSLATE_MODEL || "sarvam-translate:v1",
  fetchImpl = globalThis.fetch
}) {
  if (!LANGUAGE_CODES[language] || (sourceLanguage !== "auto" && !LANGUAGE_CODES[sourceLanguage])) {
    return failed(400, "Choose English, Hindi or Kannada.");
  }
  if (typeof text !== "string" || !text.trim()) return failed(400, "Text is required.");
  if (sourceLanguage === language) {
    return { status: 200, body: { text: text.trim(), language, provider: "not_required" } };
  }
  if (!apiKey) return failed(503, "Sarvam AI credentials are not configured.", "awaiting_credentials");

  const sourceCode = sourceLanguage === "auto" ? "auto" : LANGUAGE_CODES[sourceLanguage];
  const translationModel = sourceLanguage === "auto" ? "mayura:v1" : model;
  const maxInputLength = translationModel === "mayura:v1" ? 1000 : 2000;
  if (text.trim().length > maxInputLength) {
    return failed(413, `Text must be ${maxInputLength} characters or fewer for ${translationModel}.`);
  }
  const translationBody = {
    input: text.trim(),
    source_language_code: sourceCode,
    target_language_code: LANGUAGE_CODES[language],
    model: translationModel,
    numerals_format: "international"
  };
  if (translationModel === "mayura:v1") translationBody.mode = "modern-colloquial";
  try {
    const response = await fetchImpl(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "api-subscription-key": apiKey },
      body: JSON.stringify(translationBody),
      signal: timeoutSignal()
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return failed(502, data?.error?.message || "Sarvam AI rejected the translation request.");
    }

    const translated = data?.translated_text;
    if (typeof translated !== "string" || !translated.trim()) {
      return failed(502, "Sarvam AI returned no translated text.");
    }
    return {
      status: 200,
      body: { text: translated.trim(), language, sourceLanguage: data.source_language_code || sourceCode, provider: "sarvam" }
    };
  } catch {
    return failed(502, "Could not reach Sarvam AI.");
  }
}

export async function answerWithSarvam({ message, context, apiKey = process.env.SARVAM_API_KEY, fetchImpl = globalThis.fetch }) {
  if (!apiKey) return null;
  const endpoint = process.env.SARVAM_CHAT_API_URL || "https://api.sarvam.ai/v2/chat/completions";
  const model = process.env.SARVAM_CHAT_MODEL || "sarvam-105b";
  const system = `You are AgriSense, a practical agricultural assistant. Answer clearly and briefly for farmers. Use the user's saved data only as context, never invent readings, weather, diagnoses, or irrigation schedules. Do not prescribe pesticide or fertilizer doses; follow product labels and local agricultural guidance. Never authorize or calculate irrigation independently: AgriSense's saved safety recommendation is authoritative. Context: ${JSON.stringify(context)}`;
  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "api-subscription-key": apiKey },
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: system }, { role: "user", content: message }],
        temperature: 0.3,
        max_tokens: 500
      }),
      signal: timeoutSignal()
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.warn("Sarvam assistant request failed:", response.status, data?.error?.message || "provider error");
      return null;
    }
    const answer = data?.choices?.[0]?.message?.content;
    return typeof answer === "string" && answer.trim() ? answer.trim() : null;
  } catch (error) {
    console.warn("Sarvam assistant unavailable:", error.message);
    return null;
  }
}

export async function transcribeAudio({
  audio,
  mimeType,
  language = "en",
  apiKey = process.env.SARVAM_API_KEY,
  apiUrl = process.env.SARVAM_STT_API_URL || "https://api.sarvam.ai/speech-to-text",
  model = process.env.SARVAM_STT_MODEL || "saaras:v4",
  fetchImpl = globalThis.fetch
}) {
  if (!LANGUAGE_CODES[language]) return failed(400, "Choose English, Hindi or Kannada.");
  if (!Buffer.isBuffer(audio) || audio.length === 0) return failed(400, "Audio recording is required.");
  if (audio.length > 6 * 1024 * 1024) return failed(413, "Audio must be 6 MB or smaller.");
  if (!apiKey) return failed(503, "Sarvam AI credentials are not configured.", "awaiting_credentials");

  const safeMime = /^audio\/[a-z0-9.+-]+$/i.test(mimeType || "") ? mimeType : "audio/webm";
  const extension = safeMime.split("/")[1].split(";")[0].replace(/^x-/, "");
  const form = new FormData();
  form.append("file", new Blob([audio], { type: safeMime }), `question.${extension}`);
  form.append("model", model);
  form.append("language_code", LANGUAGE_CODES[language]);
  form.append("mode", "transcribe");

  try {
    const response = await fetchImpl(apiUrl, {
      method: "POST",
      headers: { "api-subscription-key": apiKey },
      body: form,
      signal: timeoutSignal()
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return failed(502, data?.error?.message || "Sarvam AI could not transcribe the audio.");
    if (typeof data?.transcript !== "string" || !data.transcript.trim()) {
      return failed(502, "Sarvam AI returned no recognized speech.");
    }
    return { status: 200, body: { transcript: data.transcript.trim(), language: data.language_code || LANGUAGE_CODES[language], provider: "sarvam" } };
  } catch {
    return failed(502, "Could not reach Sarvam AI speech recognition.");
  }
}

export async function synthesizeSpeech({
  text,
  language,
  apiKey = process.env.SARVAM_API_KEY,
  apiUrl = process.env.SARVAM_TTS_API_URL || "https://api.sarvam.ai/text-to-speech",
  model = process.env.SARVAM_TTS_MODEL || "bulbul:v3",
  fetchImpl = globalThis.fetch
}) {
  if (!LANGUAGE_CODES[language]) return failed(400, "Choose English, Hindi or Kannada.");
  if (typeof text !== "string" || !text.trim()) return failed(400, "Text is required.");
  if (text.trim().length > 2500) return failed(413, "Text must be 2500 characters or fewer.");
  if (!apiKey) return failed(503, "Sarvam AI credentials are not configured.", "awaiting_credentials");

  try {
    const response = await fetchImpl(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "api-subscription-key": apiKey },
      body: JSON.stringify({ text: text.trim(), language_code: LANGUAGE_CODES[language], model }),
      signal: timeoutSignal()
    });
    const data = await response.json().catch(() => ({}));
    const audio = data?.audios?.[0];
    if (!response.ok) return failed(502, data?.error?.message || "Sarvam AI rejected the speech request.");
    if (typeof audio !== "string" || !audio.trim()) return failed(502, "Sarvam AI returned no audio.");
    return { status: 200, body: { audio, contentType: "audio/wav", language, provider: "sarvam" } };
  } catch {
    return failed(502, "Could not reach Sarvam AI speech generation.");
  }
}

export { LANGUAGE_CODES, LANGUAGE_NAMES };
