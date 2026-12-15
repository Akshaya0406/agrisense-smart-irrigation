# AgriSense Smart Irrigation

> **Week 1-6 update:** field-specific irrigation scheduler with farmer-selected, weather-ranked time slots and farmer confirmation, ML (Random Forest / Gradient Boosting / LSTM) integrated under a safety layer, all-fields dashboard,
> simplified sensor connection with test readings, guntas support. Start with `START-HERE.txt`; see `docs/CHANGES_WEEK1-4.md`, `docs/TEST_REPORT.md`, `docs/LIMITATIONS.md`, `docs/ML_GUIDE.md`.

Week 5–6 scheduling changes and safety assumptions are documented in `docs/WEEK5-6_SCHEDULER.md`. Run instructions are in `docs/RUN_AND_TEST.md`.

## Original Week 1–2 scope

This project contains a Next.js farmer dashboard, an Express REST backend, and PostgreSQL persistence.

## Week 1–2 functionality

- Farm/field registration with crop, location, area and a unique Sensor ID.
- Manual sensor entry. Soil moisture is required; other sensor values are optional.
- REST sensor ingestion at `POST /api/sensors/ingest`. A registered `sensorId` is sufficient; `fieldId` may also be sent as an additional check. The Sensor Data page includes a simulated IoT sender for demonstrations without physical hardware.
- Validation for moisture, temperatures, humidity, water level, rainfall, battery and timestamps.
- Normalization to Celsius and millimetres when `tempUnit: "F"` or `rainUnit: "in"` is supplied. Missing optional measurements remain SQL NULL; invalid supplied values are rejected.
- Sensor history from the same database table for manual and REST readings, including event timestamps and CSV export. On a TimescaleDB server, startup migration converts `sensor_readings` into a hypertable partitioned by `recorded_at`.
- OpenWeatherMap current conditions plus five-day forecast when a valid API key is configured. Genuine provider responses are recorded in `weather_history` and displayed on the dashboard. The generated fallback is clearly labelled and is not stored as live weather history.

## Setup

1. Install and start PostgreSQL; create a database named `agrisense`.
2. Copy `.env.example` to `.env` in the project root and enter your PostgreSQL connection string, a long random JWT secret, and a valid OpenWeatherMap API key.
3. In the project root, run `npm install`.
4. In a second terminal, run `cd backend`, then `npm install`, then `npm run dev`.
5. In the project root, run `npm run dev` in another terminal.
6. Open `http://localhost:3000`. The backend runs on `http://localhost:4000` and applies database migrations at startup.

Do not commit `.env`; it contains private credentials. The provided archive intentionally contains `.env.example` rather than any private local credentials.

## REST ingestion example

Send `Content-Type: application/json` to `http://localhost:4000/api/sensors/ingest`:

```json
{
  "sensorId": "YOUR_REGISTERED_SENSOR_ID",
  "soilMoisture": 42.5,
  "airTemperature": 28.4,
  "humidity": 61.2,
  "rainfall": 0,
  "tempUnit": "C",
  "rainUnit": "mm",
  "timestamp": "2026-11-14T12:00:00+05:30"
}
```

The example values are placeholders. Use actual measured readings from your device, or clearly label test payloads as simulated during a demo. The sensor ID must already be registered to a field. A field ID is optional; if supplied, it must match the registered sensor.

## Verification

- `GET http://localhost:4000/api/health`
- `GET http://localhost:4000/api/db-check`
- Register a farm field and sensor ID in the dashboard.
- Save a manual reading and confirm it appears in Sensor History.
- POST a sensor payload using the registered Sensor ID and confirm it appears in the same history.
- Download the CSV and check the recorded timestamp and source.
- Confirm the dashboard labels the weather provider. If it says `Localized Agro-Weather Fallback`, the live provider key/request is not working; fallback values are not live observations.

## Physical-device limitation

No physical IoT sensor is included. The REST endpoint can be tested with Postman, PowerShell, or a gateway emulator. Physical connectivity can only be verified after a real device/gateway sends a request. The project brief lists MQTT and InfluxDB/TimescaleDB as options; this package implements REST ingestion and PostgreSQL time-stamped history, not an MQTT broker or a separate time-series database.


## TimescaleDB with Docker on Windows

1. Start Docker Desktop and wait until the engine is running.
2. Run `docker volume create agrisense_timescale_data` in PowerShell.
3. Start the container (replace the example password):

   `docker run -d --name agrisense-timescaledb -p 6543:5432 -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=YOUR_PRIVATE_PASSWORD -e POSTGRES_DB=agrisense -v agrisense_timescale_data:/var/lib/postgresql/data timescale/timescaledb:latest-pg18`

4. Check `docker ps`. Register the database in pgAdmin using host `localhost`, port `6543`, database `agrisense`, user `postgres`.
5. Set project-root `.env` to use `DATABASE_URL=postgresql://postgres:YOUR_PRIVATE_PASSWORD@localhost:6543/agrisense`.
6. Restart the backend. The migration enables TimescaleDB and converts `sensor_readings` to a hypertable when the extension is available.

**Existing data warning:** Docker's database is separate from the existing PostgreSQL server on port 5432. It starts empty. Back up and migrate existing data before changing `DATABASE_URL` if you need to preserve existing records.

## Farming assistant

The Farming Assistant supports local Ollama chat (`LLM_API_URL=http://127.0.0.1:11434/api/chat`, `LLM_MODEL=llama3.2`) without a paid API key. It also supports an OpenAI-compatible cloud chat endpoint when an API key is explicitly configured. If the model is unavailable, built-in farming guidance and saved field context remain available. The assistant does not control irrigation; the water-balance safety calculation remains authoritative.

## Dataset and training controls

Dataset preparation and model-training routes remain available in the backend and are protected by the backend administrator allow-list (`ADMIN_EMAILS`). The farmer-facing dashboard intentionally no longer exposes this technical screen. The existing trained model predicts gross irrigation depth in millimetres and is advisory only; agronomic safety calculations remain authoritative.

Irrigation recommendations calculate total and readily available root-zone water from the same soil-moisture percentage and crop-stage root depth. Net depth refills only depletion beyond the readily available water limit, gross depth accounts for method efficiency, and volume is gross millimetres multiplied by actual field area in square metres. Pump runtime uses the configured measured flow in litres per minute. A missing/invalid flow, runtime above the configured 12-hour limit, or sensor reading older than 6 hours requires review and creates no approved irrigation session. Flooded rice also requires field water-table/standing-water data and a locally configured target; soil moisture alone cannot authorize a rice schedule. Manual readings can include an optional field water-table depth in centimetres, but no rice target is assumed or fabricated. Each manual or REST sensor reading triggers a new calculation for that field. Recommendations are advice only; the system does not operate a pump.

## Week 5–6 verification and deployment status

- The custom service worker caches the login shell and offline route. Verify installation and offline navigation with a production build (`npm run build`, then `npm run start`); registration is intentionally disabled in development. Field data and API actions still require connectivity.
- Hindi and Kannada catalogs are checked against all English keys with `npm run test:i18n`. Login and registration were smoke-tested in English, Hindi, and Kannada. The dashboard, monitoring, weather, schedule, history, alerts, profile, and core farm/sensor form labels use the selected language. Some detailed sensor-connection instructions, dynamic backend advice/alerts, and provider or crop option text remain English, so full Hindi/Kannada coverage is not complete.
- The dashboard, field monitoring, schedule, sensor history, weather, alerts, assistant, profile, and farm/sensor forms are available. History defaults to 7 days and includes a chart of planned and farmer-reported irrigation volumes. These are schedule estimates, not measured pump output.
- The app uses a hand-written service worker and its own translation catalog; it does not use `next-pwa` or `next-i18next`. The working features are functionally implemented with the existing App Router architecture.
- CI runs backend and ML tests, catalog parity, the frontend build, Compose configuration validation, and Docker image builds.
- Twilio, SendGrid, and Sarvam are covered only by mocked tests here; no live provider request or message was sent. Configured credentials have not been validated against providers.
- GitHub Actions provides continuous integration (tests and image builds). Continuous deployment and cloud hosting are not configured.
- **Cloud deployment: pending** until a provider is selected, deployment secrets are configured, and a live deployment is tested.
- Docker Compose requires `POSTGRES_PASSWORD` in the project-root `.env`; set a local value before starting the database stack.

## How to use the farmer application

1. Start PostgreSQL, then start the backend (`npm run dev:backend`) and frontend (`npm run dev`) in separate terminals. Register or log in at `http://localhost:3000`.
2. Open **Farm Registration** and add the field name, location, crop, soil, irrigation method, measured pump flow, and sensor ID. Set both optional moisture-alert thresholds if you want custom limits.
3. Use **Sensor Input** to enter a reading, or send real device readings to `POST /api/sensors/ingest` with the registered sensor ID and its one-time ingest key. The dashboard and monitoring page show saved readings only.
4. Open **Irrigation Schedule** to review advice, compare suggested time slots, and confirm or skip a plan. The app does not operate a pump; “I have irrigated” is a farmer report.
5. In **Sensor History**, choose 7 days or another period to inspect charts and records. Use **Download CSV** or **Download PDF** for a field report. The weekly irrigation bars distinguish planned volume from farmer-reported completed volume; neither is a physical water-meter reading.
6. In **Farming Assistant**, ask a typed question or use the microphone where the browser supports speech recognition. Sarvam is used for regional-language translation when configured; audio playback uses the browser's speech engine. Sensor alerts also have a **Read aloud** action.
7. In **My Profile → Notifications**, enable browser push and/or SMS/email, save contact details, and use **Test notification channels** only when you intend to send a real test notification. Push needs HTTPS (except localhost) and browser permission. Provider credentials and verified sender/phone details must be configured on the backend.
8. For the installable PWA, use a production build and serve it over HTTPS (localhost is allowed for local testing). Offline mode contains only the app shell; it cannot load field data or perform API actions.
