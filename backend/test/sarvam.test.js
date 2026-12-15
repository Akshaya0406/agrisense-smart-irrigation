import test from "node:test";
import assert from "node:assert/strict";
import { answerWithSarvam, synthesizeSpeech, transcribeAudio, translateText } from "../src/services/sarvamService.js";

test("Sarvam translation reports missing credentials without making a request", async () => {
  let called = false;
  const result = await translateText({
    text: "Check soil moisture before irrigation.",
    language: "hi",
    apiKey: "",
    fetchImpl: async () => { called = true; }
  });

  assert.equal(result.status, 503);
  assert.equal(result.body.provider, "awaiting_credentials");
  assert.equal(called, false);
});

test("Sarvam translation preserves the requested target language and returns provider text", async () => {
  let request;
  const result = await translateText({
    text: "Check soil moisture before irrigation.",
    language: "kn",
    sourceLanguage: "en",
    apiKey: "test-key",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({ translated_text: "ನೀರಾವರಿಗೆ ಮೊದಲು ಮಣ್ಣಿನ ತೇವಾಂಶ ಪರಿಶೀಲಿಸಿ.", source_language_code: "en-IN" }) };
    }
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.language, "kn");
  assert.equal(result.body.provider, "sarvam");
  assert.equal(request.url, "https://api.sarvam.ai/translate");
  assert.equal(request.options.headers["api-subscription-key"], "test-key");
  assert.equal(JSON.parse(request.options.body).input, "Check soil moisture before irrigation.");
  assert.equal(JSON.parse(request.options.body).source_language_code, "en-IN");
  assert.equal(JSON.parse(request.options.body).target_language_code, "kn-IN");
  assert.equal(JSON.parse(request.options.body).model, "sarvam-translate:v1");
});

test("Sarvam translation reports rejected or empty provider responses", async () => {
  const rejected = await translateText({
    text: "Text",
    language: "hi",
    apiKey: "test-key",
    fetchImpl: async () => ({ ok: false, json: async () => ({}) })
  });
  const empty = await translateText({
    text: "Text",
    language: "hi",
    apiKey: "test-key",
    fetchImpl: async () => ({ ok: true, json: async () => ({}) })
  });

  assert.equal(rejected.status, 502);
  assert.equal(empty.status, 502);
});

test("Sarvam translation uses Mayura for automatic language detection and rejects overlong input", async () => {
  let payload;
  const detected = await translateText({
    text: "ನಮಸ್ಕಾರ",
    language: "en",
    apiKey: "test-key",
    fetchImpl: async (_url, options) => {
      payload = JSON.parse(options.body);
      return { ok: true, json: async () => ({ translated_text: "Hello" }) };
    }
  });
  assert.equal(detected.status, 200);
  assert.equal(payload.source_language_code, "auto");
  assert.equal(payload.model, "mayura:v1");
  assert.equal(payload.mode, "modern-colloquial");

  const tooLong = await translateText({ text: "x".repeat(2001), language: "hi", apiKey: "test-key" });
  assert.equal(tooLong.status, 413);
});

test("Sarvam speech recognition submits multipart audio and returns a transcript", async () => {
  let request;
  const result = await transcribeAudio({
    audio: Buffer.from("audio bytes"),
    mimeType: "audio/webm;codecs=opus",
    language: "kn",
    apiKey: "test-key",
    fetchImpl: async (url, options) => {
      request = { url, options };
      const file = options.body.get("file");
      assert.equal(file.type, "audio/webm");
      assert.equal(options.body.get("model"), "saaras:v4");
      assert.equal(options.body.get("language_code"), "kn-IN");
      return { ok: true, json: async () => ({ transcript: "ಮಣ್ಣಿನ ತೇವಾಂಶ ಪರಿಶೀಲಿಸಿ", language_code: "kn-IN" }) };
    }
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.transcript, "ಮಣ್ಣಿನ ತೇವಾಂಶ ಪರಿಶೀಲಿಸಿ");
  assert.equal(request.url, "https://api.sarvam.ai/speech-to-text");
  assert.equal(request.options.headers["api-subscription-key"], "test-key");
});

test("Sarvam speech generation returns base64 audio for the selected language", async () => {
  let payload;
  const result = await synthesizeSpeech({
    text: "ನಮಸ್ಕಾರ",
    language: "kn",
    apiKey: "test-key",
    fetchImpl: async (_url, options) => {
      payload = JSON.parse(options.body);
      return { ok: true, json: async () => ({ audios: ["UklGRg=="] }) };
    }
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.audio, "UklGRg==");
  assert.equal(payload.language_code, "kn-IN");
  assert.equal(payload.model, "bulbul:v3");
});

test("Sarvam assistant uses the supported chat-completions endpoint", async () => {
  let request;
  const answer = await answerWithSarvam({
    message: "How do I protect soil moisture?",
    context: { crop: "cotton" },
    apiKey: "test-key",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({ choices: [{ message: { content: "Use mulch and check soil moisture." } }] }) };
    }
  });
  assert.equal(answer, "Use mulch and check soil moisture.");
  assert.equal(request.url, "https://api.sarvam.ai/v2/chat/completions");
  assert.equal(request.options.headers["api-subscription-key"], "test-key");
  assert.equal(JSON.parse(request.options.body).model, "sarvam-105b");
});
