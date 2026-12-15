import jwt from "jsonwebtoken";
import { createHash, timingSafeEqual } from "node:crypto";
import pool from "../services/db.js";

export const JWT_ISSUER = "agrisense-api";
export const JWT_AUDIENCE = "agrisense-app";

export function assertAuthConfig() {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("JWT_SECRET is missing or shorter than 32 characters. Set a long random value in the project .env (never commit it).");
  }
}

export function signToken(user, { remember = false } = {}) {
  return jwt.sign(
    { tv: user.token_version ?? 0 },
    process.env.JWT_SECRET,
    { algorithm: "HS256", subject: String(user.id), issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn: remember ? "7d" : "8h" }
  );
}

export function verifyToken(token) {
  // Algorithm is pinned: "alg: none" and algorithm-confusion tokens are rejected.
  return jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"], issuer: JWT_ISSUER, audience: JWT_AUDIENCE });
}

function bearer(req) {
  const h = req.headers.authorization || "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

/** Validates the JWT, then re-checks the account in the database. req.user comes ONLY from the token. */
export async function requireAuth(req, res, next) {
  const token = bearer(req);
  if (!token) return res.status(401).json({ error: "Please log in to continue.", code: "NO_TOKEN" });
  try {
    const claims = verifyToken(token);
    const result = await pool.query(
      "SELECT id, name, email, mobile, preferred_language, is_active, token_version FROM users WHERE id = $1",
      [claims.sub]
    );
    const user = result.rows[0];
    if (!user || !user.is_active) return res.status(401).json({ error: "This account is not available.", code: "ACCOUNT_INACTIVE" });
    if (Number(claims.tv) !== Number(user.token_version)) {
      return res.status(401).json({ error: "You were logged out. Please log in again.", code: "TOKEN_REVOKED" });
    }
    req.user = { id: user.id, name: user.name, email: user.email, mobile: user.mobile, preferredLanguage: user.preferred_language || "en" };
    return next();
  } catch (err) {
    if (err?.name === "TokenExpiredError") return res.status(401).json({ error: "Your session has expired. Please log in again.", code: "TOKEN_EXPIRED" });
    if (err?.name === "JsonWebTokenError" || err?.name === "NotBeforeError") return res.status(401).json({ error: "Invalid session. Please log in again.", code: "TOKEN_INVALID" });
    console.error("Auth check failed:", err.message); // never log the token
    return res.status(503).json({ error: "Could not verify your session right now.", code: "AUTH_UNAVAILABLE" });
  }
}

/** Training / model administration is limited to emails in ADMIN_EMAILS (comma separated). */
export function requireAdmin(req, res, next) {
  const admins = String(process.env.ADMIN_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!admins.length) return res.status(403).json({ error: "Model training is disabled: no administrator is configured (set ADMIN_EMAILS in .env).", code: "NO_ADMIN_CONFIGURED" });
  if (!admins.includes(String(req.user?.email || "").toLowerCase())) return res.status(403).json({ error: "Only an administrator can do this.", code: "NOT_ADMIN" });
  return next();
}

export const isAdminEmail = (email) =>
  String(process.env.ADMIN_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean).includes(String(email || "").toLowerCase());

export const hashKey = (key) => createHash("sha256").update(String(key)).digest("hex");
export function safeEqualHex(a, b) {
  try { const x = Buffer.from(a, "hex"), y = Buffer.from(b, "hex"); return x.length === y.length && timingSafeEqual(x, y); } catch { return false; }
}

/** Tiny in-memory limiter (per key). Adequate for a single backend process. */
export function rateLimit({ windowMs, max, key = (req) => req.ip }) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now(); const k = key(req);
    const entry = (hits.get(k) || []).filter((t) => now - t < windowMs);
    if (entry.length >= max) return res.status(429).json({ error: "Too many attempts. Please wait a few minutes and try again." });
    entry.push(now); hits.set(k, entry);
    if (hits.size > 5000) for (const [kk, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(kk);
    return next();
  };
}
