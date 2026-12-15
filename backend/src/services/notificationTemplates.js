const TIME_ZONE = "Asia/Kolkata";
const ACTIONS = {
  edit_field: "Review field details",
  enter_reading: "Add a fresh sensor reading",
  schedule_irrigation: "Review the irrigation schedule",
  irrigate_now: "Review irrigation advice now",
  inspect_drainage: "Check drainage; do not irrigate",
  refill_water: "Refill the water storage",
  review_schedule: "Review the irrigation schedule"
};

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

export function formatNotificationTime(value) {
  if (!value || !Number.isFinite(new Date(value).getTime())) return "Timestamp unavailable";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: TIME_ZONE, day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: true, timeZoneName: "short"
  }).format(new Date(value));
}

function severityLabel(alert) {
  const severity = String(alert.severity || "").toLowerCase();
  if (severity === "critical" || severity === "high" || alert.type === "danger") return "Critical";
  if (severity === "medium" || severity === "warning" || alert.type === "warning") return "Warning";
  return "Information";
}

function alertDetails(alert) {
  const reading = alert.soilMoisture == null || !Number.isFinite(Number(alert.soilMoisture))
    ? "Reading unavailable"
    : `${Number(alert.soilMoisture)}%`;
  const threshold = alert.thresholdValue == null ? "" : `${alert.thresholdLabel || "Relevant threshold"}: ${alert.thresholdValue}%`;
  const recordedAt = alert.recordedAt ? formatNotificationTime(alert.recordedAt) : "Timestamp unavailable";
  const alertAt = formatNotificationTime(alert.alertGeneratedAt || alert.createdAt);
  const action = ACTIONS[alert.action] || "Review the alert and current field conditions";
  return {
    project: "AgriSense Smart Irrigation",
    farm: alert.farmName || "Farm name unavailable",
    field: alert.fieldName || "Field name unavailable",
    crop: alert.crop || "",
    title: alert.title || "Field alert",
    description: alert.message || "Review this field alert in AgriSense.",
    severity: severityLabel(alert), reading, threshold, recordedAt, alertAt, action,
    fieldId: alert.fieldId || "", alertId: alert.id || ""
  };
}

export function buildAlertEmail(alert) {
  const d = alertDetails(alert);
  const subject = `[AgriSense ${d.severity}] ${d.title}`.slice(0, 180);
  const text = [
    d.project, `Severity: ${d.severity}`, `Farm: ${d.farm}`, `Field: ${d.field}`,
    d.crop ? `Crop: ${d.crop}` : "", `Alert: ${d.title}`, `Details: ${d.description}`,
    `Soil moisture: ${d.reading}`, d.threshold, `Sensor reading time: ${d.recordedAt}`,
    `Alert generated: ${d.alertAt}`, `Recommended action: ${d.action}`,
    "Times shown in Asia/Kolkata. Review the latest field data in AgriSense."
  ].filter(Boolean).join("\n");
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
    body{margin:0;background:#f3f7f3;font-family:Arial,sans-serif;color:#263d31}.wrap{max-width:620px;margin:0 auto;padding:20px 12px}.card{background:#fff;border:1px solid #dce8de;border-radius:14px;overflow:hidden}.brand{padding:20px 22px;background:#354f52;color:#fff}.brand strong{font-size:19px}.body{padding:20px 22px}.severity{display:inline-block;padding:6px 10px;border-radius:99px;background:${d.severity === "Critical" ? "#fce8e5" : d.severity === "Warning" ? "#fff3dc" : "#e7f1ea"};color:#263d31;font-weight:bold}.title{font-size:20px;line-height:1.35;margin:14px 0 8px}.copy{line-height:1.55;color:#485b50}.details{width:100%;border-collapse:collapse;margin:16px 0}.details td{padding:9px 4px;border-bottom:1px solid #edf1ed;vertical-align:top;line-height:1.4}.details td:first-child{width:38%;color:#64756a}.action{padding:12px 14px;background:#edf5ee;border-radius:9px;line-height:1.5}.foot{padding:0 22px 20px;color:#66756b;font-size:12px;line-height:1.5}@media(max-width:480px){.wrap{padding:10px 6px}.brand,.body{padding:17px}.title{font-size:18px}.details td{display:block;width:auto!important;padding:5px 0;border:0}.details tr{display:block;padding:8px 0;border-bottom:1px solid #edf1ed}}
    </style></head><body><div class="wrap"><div class="card"><div class="brand"><strong>AgriSense Smart Irrigation</strong></div><div class="body"><span class="severity">${escapeHtml(d.severity)}</span><h1 class="title">${escapeHtml(d.title)}</h1><p class="copy">${escapeHtml(d.description)}</p><table class="details" role="presentation">
    <tr><td>Farm</td><td>${escapeHtml(d.farm)}</td></tr><tr><td>Field</td><td>${escapeHtml(d.field)}</td></tr>${d.crop ? `<tr><td>Crop</td><td>${escapeHtml(d.crop)}</td></tr>` : ""}<tr><td>Soil moisture</td><td>${escapeHtml(d.reading)}</td></tr>${d.threshold ? `<tr><td>Threshold</td><td>${escapeHtml(d.threshold)}</td></tr>` : ""}<tr><td>Sensor reading time</td><td>${escapeHtml(d.recordedAt)}</td></tr><tr><td>Alert generated</td><td>${escapeHtml(d.alertAt)}</td></tr></table><p class="action"><strong>Recommended action:</strong> ${escapeHtml(d.action)}</p></div><div class="foot">Times shown in Asia/Kolkata. Please review the latest field reading and irrigation advice in AgriSense.</div></div></div></body></html>`;
  return { subject, text, html };
}

function short(value, max) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

export function buildAlertPush(alert) {
  const d = alertDetails(alert);
  const title = `AgriSense – ${short(d.title, 90)}`;
  const body = `${d.field} · ${d.reading} · ${short(d.description, 150)} · ${d.severity} · ${d.alertAt}`.slice(0, 260);
  const query = new URLSearchParams({ view: "alerts", fieldId: d.fieldId, alertId: d.alertId });
  return {
    title, body,
    url: `/dashboard?${query.toString()}`,
    data: {
      alertId: d.alertId,
      fieldId: d.fieldId,
      severity: d.severity,
      reading: d.reading,
      readingAt: alert.recordedAt || null,
      alertAt: alert.alertGeneratedAt || alert.createdAt || null
    }
  };
}
