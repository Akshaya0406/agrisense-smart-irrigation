# Run & test

Ports: frontend **3000**, Express backend **4000**, FastAPI model service **8000**. Use three terminals.

## 0. Configuration
Copy `.env.example` to `.env` (project root) and fill it in. Required: `DATABASE_URL`, `JWT_SECRET` (>= 32 chars), `ML_SERVICE_TOKEN` (identical value visible to
backend and ML service), `ADMIN_EMAILS` (account allowed to prepare data / train), `OPENWEATHER_API_KEY` (weather + place search). Optional: `LLM_API_URL`, `LLM_MODEL`,
`LLM_TIMEOUT_MS` (default 9000), `APP_TIMEZONE`. The ML service reads the same `.env` files. Do not commit `.env`.

## 1. Backend
```powershell
cd backend; npm install; npm start
```
Expect "Database migrations finished." The migration is additive and idempotent. It: adds `field_code` / `nickname`, adds confirmation columns,
neutralises old duplicate schedules (keeps the rows), creates the missing unique index `idx_sched_field_reading_unique` (the cause of the *Update advice* failure) and
creates `ml_training_runs`. Then run `npm run verify:db`: it checks the index/columns and runs the exact scheduler upsert twice inside a rolled-back transaction.

## 2. Frontend
```powershell
npm install; npm run dev      # http://localhost:3000
```

## 3. ML service
```powershell
cd ml; python -m venv .venv; .\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python train.py --force                       # RF + Gradient Boosting + LSTM, new version in models/<version>/
python -m uvicorn serving.main:app --host 127.0.0.1 --port 8000
```
Flags: `--no-lstm`, `--include-real` (use exported real readings when >= 300 daily rows), `--quick` (small/fast, tests). Optional `pip install mlflow` logs runs to MLflow in addition to the always-kept local registry.
Training can also be started from **Model Training** in the app (administrator account). Status, errors and the last runs are shown there and stored in the database.

## 4. Automated tests
```powershell
cd backend; npm test                                  # backend tests (agronomy, API, scheduling, dashboard, sensors, registration, assistant)
cd ml; python -m unittest discover -s tests -t .      # 22 tests (features, parity, LSTM math, sequences, training, serving, real data)
```
See `docs/TEST_REPORT.md` for what was run, and what could not be run in the build environment.

## 5. Manual walkthrough
1. Register & log in. **Farm registration**: use *Search* or *Use my current location*, choose Acres/Guntas/Hectares, pick crop/soil/stage, pump flow, sensor ID. Field ID is generated for you.
2. **Sensor data input -> Manual entry**: save a reading. Or **IoT sensor connection -> Dry soil / Normal / After rain** to test without hardware.
3. **Dashboard** and **Field Monitoring** show every field together. **Irrigation Schedule** shows each field's recommended water amount and ranked weather-aware time options. Select a suggested time or choose a custom date/time, then **Confirm this irrigation time**. This saves the farmer's plan only; it never starts a pump. Afterward, report completion or cancel the plan.
4. **Farming Assistant**: type or speak; choose a field chip to ask about that field.
5. **Model Training** (admin): prepare dataset, *Train all models*, read the evaluation table.

## 6. Troubleshooting
* *Update advice* error: run `npm run verify:db`; if the index check fails, restart the backend and read the migration output.
* Model check says "not running": start the ML service; advice still works from the safety calculation.
* Place search shows "needs the weather service key": set `OPENWEATHER_API_KEY`; you can still type latitude/longitude.
* No time slot is available: check the latest sensor reading, measured pump flow, 12-hour runtime limit and other planned sessions. A custom time must fit a morning (05:30–11:00) or evening (16:30–22:00) window within five days.
* See `WEEK5-6_SCHEDULER.md` for the slot-selection workflow, safety rules, units and calculation assumptions.
