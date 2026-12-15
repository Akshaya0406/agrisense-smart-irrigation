import { Readable } from "node:stream";
import pool from "../services/db.js";
import { mlFetch } from "../services/mlClient.js";

const unavailable = (res, e) => {
  const reason = e.code === "ML_NOT_CONFIGURED" ? "ML_API_URL is not set in backend/.env."
    : e.name === "TimeoutError" || e.cause?.code === "ECONNREFUSED" || e.cause?.code === "UND_ERR_CONNECT_TIMEOUT" ? "The model service (FastAPI) is not running. Start it with the command in the README."
    : e.message;
  return res.status(e.status && e.status < 500 ? e.status : 503).json({ available: false, error: reason });
};
const passthrough = (path, opts = {}) => async (req, res) => {
  try { res.json({ available: true, ...(await mlFetch(path, opts)) }); } catch (e) { unavailable(res, e); }
};
export const modelInfo = passthrough("/model/info");
export const datasetStatus = passthrough("/dataset/status");
const lastRuns = async (n = 5) => {
  try { return (await pool.query(`SELECT id, status, stage, percent, message, error, model_version AS "modelVersion", options, started_at AS "startedAt", finished_at AS "finishedAt" FROM ml_training_runs ORDER BY started_at DESC LIMIT $1`, [n])).rows; }
  catch { return []; }
};

/** Live status from the model service, mirrored into the database so the result and any error survive a restart of that service. */
export async function trainStatus(_req, res) {
  try {
    const st = await mlFetch("/train/status");
    try {
      const status = st.stage === "done" ? "done" : st.stage === "failed" ? "failed" : "running";
      await pool.query(
        `UPDATE ml_training_runs SET status = $1, stage = $2, percent = $3, message = $4, error = $5, model_version = COALESCE($6, model_version), updated_at = NOW(),
         finished_at = CASE WHEN $7::boolean THEN COALESCE(finished_at, NOW()) ELSE NULL END
         WHERE id = (SELECT id FROM ml_training_runs ORDER BY started_at DESC LIMIT 1) AND status IN ('started','running') `,
         [status, st.stage ?? null, Math.round(st.percent ?? 0), st.message ?? null, st.error ?? null, st.version ?? null, status === "done" || status === "failed"]);    } catch (e) { console.error("Could not mirror training status:", e.message); }
    res.json({ available: true, ...st, runs: await lastRuns() });
  } catch (e) {
    const runs = await lastRuns();
    const reason = e.code === "ML_NOT_CONFIGURED" ? "ML_API_URL is not set in backend/.env." : "The model service (FastAPI) is not running. Start it with the command in the README.";
    res.status(e.status && e.status < 500 ? e.status : 503).json({ available: false, error: reason, lastRun: runs[0] || null, runs });
  }
}
export const startTraining = async (req, res) => {
  const options = { includeLstm: req.body?.includeLstm !== false, includeReal: Boolean(req.body?.includeReal) };
  try {
    const out = await mlFetch("/train", { method: "POST", body: options, timeoutMs: 15000 });
    let runId = null;
    try { runId = (await pool.query("INSERT INTO ml_training_runs (requested_by, options, status, stage, percent, message) VALUES ($1,$2::jsonb,'started','starting',1,'Training started') RETURNING id", [req.user.id, JSON.stringify(options)])).rows[0]?.id ?? null; }
    catch (e) { console.error("Could not record training run:", e.message); }
    res.status(202).json({ available: true, runId, ...out });
  } catch (e) { unavailable(res, e); }
};
export const prepareDataset = passthrough("/dataset/prepare", { method: "POST", timeoutMs: 120000 });
const download = (path, filename, type) => async (_req, res) => {
  try {
    const r = await mlFetch(path, { raw: true, timeoutMs: 60000 });
    if (!r.ok) return res.status(r.status === 404 ? 404 : 502).json({ error: r.status === 404 ? "This file has not been created yet. Prepare the dataset / train a model first." : "The model service could not provide the file." });
    res.setHeader("Content-Type", type); res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    Readable.fromWeb(r.body).pipe(res);
  } catch (e) { unavailable(res, e); }
};
export const downloadDataset = download("/dataset/download", "agrisense_irrigation_dataset.csv", "text/csv");
export const downloadReport = download("/model/report", "agrisense_model_evaluation_report.md", "text/markdown");
