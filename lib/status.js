// Shared status vocabulary so every screen colours things the same way: green = healthy, amber = caution, red = critical.
export const MOISTURE = {
  OPTIMAL: { tone: "good", label: "Healthy moisture" }, HIGH: { tone: "good", label: "Well watered" },
  LOW: { tone: "warn", label: "Getting dry" }, CRITICAL_LOW: { tone: "bad", label: "Very dry" },
  WATERLOGGED: { tone: "warn", label: "Too wet" }, UNCLASSIFIED: { tone: "neutral", label: "Complete field details" }
};
export const moistureMeta = (s) => MOISTURE[s] || { tone: "neutral", label: "No reading yet" };
export const TONE_COLOR = { good: "#2f9e5b", warn: "#e0a21b", bad: "#d64541", neutral: "#7b8a93", info: "#3b82c4" };
export const worstTone = (...tones) => (tones.includes("bad") ? "bad" : tones.includes("warn") ? "warn" : tones.includes("good") ? "good" : "neutral");

/** Overall tone of a dashboard field card: dry/stale/danger alert beat everything else. */
export function fieldTone(f) {
  if (!f.latestReading) return "neutral";
  const alerts = f.alerts || [];
  return worstTone(
    moistureMeta(f.moistureStatus).tone,
    f.freshness?.state === "stale" ? "warn" : "good",
    alerts.some((a) => a.type === "danger") ? "bad" : alerts.some((a) => a.type === "warning") ? "warn" : "good");
}

export const FARMER_STATUS = {
  recommended: { tone: "warn", label: "Waiting for your confirmation" },
  scheduled: { tone: "info", label: "You confirmed: you will irrigate" },
  skipped: { tone: "neutral", label: "You chose to skip this" },
  farmer_confirmed_done: { tone: "good", label: "Irrigation done (reported by you)" }
};
export const SOURCE_LABEL = (s) => (String(s).startsWith("manual") ? "Manual entry" : String(s).startsWith("simulated") ? "Test reading" : "IoT sensor");
export const fieldTitle = (f) => f.nickname ? `${f.nickname}` : f.fieldName;
