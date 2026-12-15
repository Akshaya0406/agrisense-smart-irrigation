# AgriSense audit report (verified against the uploaded code)

Scope note: the uploaded archive contained the Next.js frontend, the Express backend, and a *dataset + preprocessor only* for ML.
It did **not** contain a FastAPI service, ML training scripts, MLflow, tests, auth middleware, or any pump-runtime/water-balance code
(`backend/src/middleware/` was empty). Items below are marked **Confirmed** only where I read or measured them in these files.

| # | Category | File | Finding / root cause | Severity | Status |
|---|---|---|---|---|---|
| 1 | Security | backend/src/server.js, all routes | JWT was issued at login but **no route verified it**; `middleware/` empty. Every API was open. | Critical | Confirmed, **fixed** (`middleware/auth.js`, `requireAuth` on all private routes) |
| 2 | Security/AuthZ | controllers/farmsController.js | Farms listed by `?email=` / name in the query string: anyone could read any farmer's farms (IDOR). | Critical | Confirmed, **fixed** (scoped to `farms.user_id` from the token) |
| 3 | Security/AuthZ | farmsController.updateProfile | Profile update trusted an email sent in the request body. | Critical | Confirmed, **fixed** |
| 4 | Security | routes/sensors (ingest) | REST ingestion needed no credentials; any caller knowing a sensor ID could write history. | Critical | Confirmed, **fixed** (per-field device key, hashed; or farmer JWT) |
| 5 | Security | server.js | Permissive CORS (`*`). | High | Confirmed, **fixed** (allow-list `FRONTEND_URL`, security headers) |
| 6 | Auth | authController.js | Token carried only `userId`, fixed 7 d, no issuer/audience, no revocation, no secret-strength check; reset flow returned 503 without email provider so it could not be tested locally. | High | Confirmed, **fixed** (HS256 pinned, iss/aud/exp/sub, `token_version` revocation on logout/password reset, 8 h or 7 d with remember-me, dev reset link printed in backend console only) |
| 7 | Auth (frontend) | app/dashboard/page.js | "Logged in" = a value in localStorage; dashboard calls sent **no Authorization header**. | High | Confirmed, **fixed** (`lib/api.js`, `/api/auth/me` check, 401 → login) |
| 8 | Registration | farmsController.registerFarm | Farms were tied to an email string, not to a user id; fabricated `name@example.com` emails were possible; no soil type / growth stage / irrigation method / pump flow captured. | High | Confirmed, **fixed** (new columns, validation, edit endpoint, ownership) |
| 9 | Data | services/migrate.js | Hard-coded "bongloor" coordinates update (hidden location assumption). | Medium | Confirmed, removed |
| 10 | Sensor | components/FarmSensorModule.js | "Simulated IoT sender" generated random numbers and stored them as real `iot_gateway_rest` readings (pollutes history and any future training data). | High | Confirmed, **fixed** (REST test button sends the farmer's own typed values, source `simulated_test`) |
| 11 | Sensor | readingsController.js | No check that the sensor ID belongs to the selected field; no active/inactive status; no duplicate guard; moisture status used universal 20/35/70/85 % thresholds. | High | Confirmed, **fixed** (`sensorValidation.js` shared by manual + REST; per-field thresholds) |
| 12 | ML data | ml/data/agrisense_irrigation_dataset.csv | `irrigation_volume_liters` mean 1,023,574 L, max 13,483,185 L per event (≈ 340 mm of water). Unit error; this is the most likely origin of absurd pump runtimes. | Critical | Confirmed by measurement; replaced (archived in `ml/legacy_unit_error/`) |
| 13 | ML data | same | Target = f(soil_moisture, target_fc, area); humidity/soil temp/water level uncorrelated (decorative); `moisture_deficit`/`target_fc` leak the target. | High | Confirmed |
| 14 | ML data | same | Timestamps run to 2027-09 (future); documentation had unrendered `{datetime…}` placeholders. | Medium | Confirmed |
| 15 | ML | project | No trained model, no training script, no FastAPI service, no MLflow, no ML tests (only `preprocessor.joblib`). | High | Confirmed, **built** |
| 16 | Irrigation | app/dashboard/page.js | Schedule computed in the browser with hard-coded thresholds, "06:00–08:00", "45–50 minutes". | High | Confirmed, **replaced** by `services/agronomy.js` |
| 17 | Pump runtime | (not in archive) | The "hundreds of days" runtime code is not present in these files; I could not inspect it. Dataset unit error (#12) would produce it. New runtime = litres ÷ configured flow, converted L/min·L/h·m³/h, refused if > 12 h or flow missing/invalid. | High | Not directly confirmed; **new implementation tested** |
| 18 | Weather | controllers/weatherController.js | `weather_history` INSERT used `farm_id, latitude, longitude`, columns the table never had (failed silently). | High | Confirmed, **fixed** (additive columns) |
| 19 | Weather | same | On API failure it returned a **fabricated forecast** (e.g., 14.5 mm rain) and a hard-coded location (17.385, 78.4867); parser used only the first 3-hour slot per day; client-supplied coordinates. | High | Confirmed, **fixed** (honest "unavailable", daily aggregation, coordinates from the saved field) |
| 20 | Database | migrate.js | One transaction for everything; `ALTER COLUMN recorded_at TYPE TIMESTAMPTZ USING recorded_at AT TIME ZONE 'UTC'` re-run **at every start**: on an existing timestamptz column it shifts times by the session offset, and on a hypertable it fails and rolls back every later step. | High | Confirmed by reading; **fixed** (guarded, per-step transactions) |
| 21 | Alerts | alertsController.js | `!field.soilMoisture` treated a real 0 % as "no data"; name-OR-email filter could mix farmers. | Medium | Confirmed, **fixed** |
| 22 | History | readingsController.js | No hourly/daily aggregation; unauthenticated, email-filtered; day labels from server locale. | High | Confirmed defects; **rewritten**. I could not reproduce the original "not working" symptom without your database (see limitations) |
| 23 | UI | dashboard/page.js | 20 mojibake sequences ("â€”", "Â°C"); only `farms[0]` shown, no field selector. | Medium | Confirmed, **fixed** |
| 24 | AI assistant | — | None existed. | — | **Built** (rule-based, grounded in saved data) |
| 25 | Tests | — | No tests existed. | — | **Added** (27 JS + 9 Python) |
