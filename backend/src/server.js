import "./services/env.js";
import express from "express";
import { fileURLToPath } from "node:url";
import pool from "./services/db.js";
import { runMigrations } from "./services/migrate.js";
import { describeMigrationError } from "./services/migrationDiagnostics.js";
import { startPumpSimulationScheduler } from "./services/pumpSimulationScheduler.js";
import { assertAuthConfig, requireAuth } from "./middleware/auth.js";
import farmsRouter from "./routes/farms.js";
import readingsRouter from "./routes/readings.js";
import sensorsRouter from "./routes/sensors.js";
import weatherRouter from "./routes/weather.js";
import alertsRouter from "./routes/alerts.js";
import authRouter from "./routes/authRoutes.js";
import irrigationRouter from "./routes/irrigation.js";
import virtualIoTRouter from "./routes/virtualIoT.js";
import mlRouter from "./routes/ml.js";
import { getDashboard } from "./controllers/dashboardController.js";
import { acknowledgePushDisplay, sendgridWebhook, twilioStatusCallback } from "./controllers/notificationController.js";

assertAuthConfig(); // refuse to start without a strong JWT secret

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
const PORT = Number(process.env.PORT || 4000);
const allowedOrigins = String(process.env.FRONTEND_URL || "http://localhost:3000").split(",").map((s) => s.trim().replace(/\/$/, ""));

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.includes(origin)) {
    res.header("Access-Control-Allow-Origin", origin);
    res.header("Vary", "Origin");
    res.header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Sensor-Key");
  }
  res.header("X-Content-Type-Options", "nosniff");
  res.header("X-Frame-Options", "DENY");
  res.header("Referrer-Policy", "no-referrer");
  res.header("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
app.use(express.json({
  limit: "200kb",
  // Capture raw body for webhook signature verification before JSON parsing.
  verify: (req, _res, buf) => { req.rawBody = Buffer.from(buf); }
}));
app.use(express.urlencoded({ extended: false, limit: "200kb" }));

app.get("/api/health", (_req, res) => res.json({ status: "ok", service: "AgriSense Backend" }));
app.get("/api/db-check", requireAuth, async (_req, res) => {
  try { await pool.query("SELECT 1"); res.json({ status: "connected" }); }
  catch (error) { console.error("Database connection failed:", error.message); res.status(500).json({ error: "Database connection failed" }); }
});

// SendGrid calls this provider webhook without a farmer JWT; the controller verifies its signature.
app.post("/api/alerts/notifications/webhooks/sendgrid", sendgridWebhook);
// Browser and Twilio callbacks authenticate through their opaque delivery data/signature.
app.post("/api/alerts/notifications/push/ack", acknowledgePushDisplay);
app.post("/api/alerts/notifications/webhooks/twilio", twilioStatusCallback);

// Public: sign-up/login/reset and device ingestion (device key or JWT is checked inside).
app.use("/api/auth", authRouter);
app.use("/api/sensors", sensorsRouter);

// Everything below requires a valid JWT. The farmer is identified ONLY from the token.
app.use("/api/farms", requireAuth, farmsRouter);
app.use("/api/readings", requireAuth, readingsRouter);
app.use("/api/weather", requireAuth, weatherRouter);
app.use("/api/alerts", requireAuth, alertsRouter);
app.use("/api/irrigation", requireAuth, irrigationRouter);
app.use("/api/virtual-iot", requireAuth, virtualIoTRouter);
app.use("/api/ml", requireAuth, mlRouter);
app.get("/api/dashboard", requireAuth, getDashboard);

app.use("/api", (_req, res) => res.status(404).json({ error: "Not found." }));

app.use((error, _req, res, _next) => {
  console.error("Unhandled backend error:", error);
  if (error?.type === "entity.parse.failed") return res.status(400).json({ error: "The request body is not valid JSON." });
  if (error?.type === "entity.too.large") return res.status(413).json({ error: "The request body is too large." });
  res.status(500).json({ error: "Internal server error." });
});

async function startServer() {
  try {
    await runMigrations();
    console.log("Database migrations completed successfully.");
  } catch (err) {
    console.error("Database migrations failed. Backend will not start:", describeMigrationError(err));
    process.exit(1);
    return;
  }
  startPumpSimulationScheduler();
  app.listen(PORT, () => {
    console.log("====================================================");
    console.log(` AgriSense Backend listening at http://localhost:${PORT}`);
    console.log(` Model service URL: ${process.env.ML_API_URL || "(not set)"}`);
    console.log("====================================================");
  });
}
// Start listening only when run directly (`npm start`), so tests can import the app.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) startServer();
export { app };
