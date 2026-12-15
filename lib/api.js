// Authenticated API client. The JWT is attached to every request; a 401 clears the session and returns the farmer to /login.
const configuredApiBase = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000").replace(/\/$/, "");
// Use Next's same-origin backend proxy on HTTPS pages when the configured API is HTTP.
// Browsers block HTTP API calls from HTTPS tunnels/sites as mixed content.
export const API_BASE = typeof window !== "undefined" && window.location.protocol === "https:" && /^http:\/\//i.test(configuredApiBase)
  ? ""
  : configuredApiBase;
const TOKEN_KEY = "agrisense_token";
const USER_KEY = "agrisense_user";

export class ApiError extends Error {
  constructor(message, status, details, code, data) { super(message); this.status = status; this.details = details; this.code = code; this.data = data; }
}

const safe = (fn) => { try { return fn(); } catch { return null; } };
export const getToken = () => (typeof window === "undefined" ? null : safe(() => sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY)));
export const getUser = () => safe(() => JSON.parse(sessionStorage.getItem(USER_KEY) || localStorage.getItem(USER_KEY) || "null"));

/** remember=true -> survives closing the browser (localStorage); otherwise only this tab session (sessionStorage). */
export function saveSession(token, user, remember) {
  clearSession();
  const store = remember ? localStorage : sessionStorage;
  store.setItem(TOKEN_KEY, token);
  store.setItem(USER_KEY, JSON.stringify(user));
}
export function clearSession() {
  for (const s of [sessionStorage, localStorage]) safe(() => { s.removeItem(TOKEN_KEY); s.removeItem(USER_KEY); s.removeItem("agrisense_remember"); });
}

function authFailed(data) {
  clearSession();
  if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
    window.location.href = `/login?reason=${encodeURIComponent(data?.code === "TOKEN_EXPIRED" ? "expired" : "signin")}`;
  }
}

export async function api(path, { method = "GET", body, signal, headers = {} } = {}) {
  const token = getToken();
  const isBlob = typeof Blob !== "undefined" && body instanceof Blob;
  const isFormData = typeof FormData !== "undefined" && body instanceof FormData;
  const hasBody = body !== undefined && body !== null;
  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method, signal,
      headers: { ...(hasBody && !isBlob && !isFormData ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: hasBody ? (isBlob || isFormData ? body : JSON.stringify(body)) : undefined
    });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new ApiError("Cannot reach the AgriSense server. Check that the backend is running.", 0);
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { authFailed(data); throw new ApiError(data.error || "Please log in again.", 401, null, data.code); }
  if (!res.ok) throw new ApiError(data.error || data.reason || `Request failed (${res.status}).`, res.status, data.details, data.code, data);
  return data;
}

/** Download a protected file (CSV, report) using the JWT. */
export async function downloadFile(path, fallbackName) {
  const token = getToken();
  const res = await fetch(`${API_BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (res.status === 401) { authFailed({}); throw new ApiError("Please log in again.", 401); }
  if (!res.ok) { const d = await res.json().catch(() => ({})); throw new ApiError(d.error || "Download failed.", res.status); }
  const cd = res.headers.get("Content-Disposition") || "";
  const name = /filename="?([^";]+)"?/.exec(cd)?.[1] || fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
}

export const fmtDateTime = (v, opts = {}) => {
  if (!v) return "—";
  const appLanguage = typeof document !== "undefined" ? document.documentElement.lang : "en";
  const locale = { en: "en-IN", hi: "hi-IN", kn: "kn-IN" }[appLanguage] || "en-IN";
  return new Date(v).toLocaleString(locale, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", ...opts });
};
export const fmtNum = (v, d = 1, unit = "") => (v === null || v === undefined || Number.isNaN(Number(v)) ? "—" : `${Number(v).toLocaleString("en-IN", { maximumFractionDigits: d })}${unit}`);
export function freshness(recordedAt) {
  if (!recordedAt) return { state: "missing", label: "No reading", hours: null };
  const h = (Date.now() - new Date(recordedAt).getTime()) / 3600000;
  return h <= 6 ? { state: "fresh", label: "Fresh", hours: h } : h <= 24 ? { state: "aging", label: "Getting old", hours: h } : { state: "stale", label: "Old data", hours: h };
}
export function minutesToText(m) {
  if (m === null || m === undefined) return null;
  const h = Math.floor(m / 60), r = Math.round(m % 60);
  return h ? `${h} h ${r} min` : `${r} min`;
}
