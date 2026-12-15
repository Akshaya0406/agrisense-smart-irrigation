# What changed (Week 1-4 correction)

## Root causes found
| Problem | Cause | Fix |
|---|---|---|
| *Update advice* failed | Scheduler upsert used `ON CONFLICT (field_id, reading_id) WHERE reading_id IS NOT NULL` but **no migration created that unique index** | Migration de-duplicates (keeps rows) then creates `idx_sched_field_reading_unique`; upsert rewritten (transaction, per-field lock, completed records preserved, changed advice resets confirmation); `npm run verify:db` |
| LSTM never trained | Needed PyTorch (not installed) and 3,000+ sequences; could not be served | New NumPy LSTM, chronological gap-free windows (7-14 days from data), fitted-on-train scaling, saved artifacts, served with history |
| ML only on fake data, status in a file | No real-data path, errors lost | Real-readings export/loader, honest labelling, atomic status, traceback log, DB `ml_training_runs`, versions + registry + model card + report, optional MLflow |
| ML not part of the scheduler | Cross-check only | Bounded ML assist inside the safety layer (+/-20%, validated models only, cannot start/cancel irrigation) |
| Guntas unsupported; no Field ID/nickname; no place search | Missing | `gunta` unit (1 acre = 40 guntas), auto `field_code` (FLD-01001...), optional nickname, place search + current location |
| Dashboard showed one field with a dropdown | Single-field design | `/api/dashboard` returns all fields with their own latest reading/advice/alerts/trend; dropdown removed |
| Sensor screen showed raw JSON | Developer-facing | Two tabs (Manual entry / IoT sensor connection), status, connection key, **test readings without hardware** (`/api/sensors/simulate`), no JSON |
| `.secondary-button` unstyled; mobile header overlapped | CSS gaps | Styled; header reflows |

## Behaviour changes to know about
* Smart Prediction page removed; the model check lives inside each field's schedule card.
* Irrigation Schedule shows every field at once; advice is recalculated automatically when a newer reading exists or when it is older than 3 hours.
* Water storage <= 5% blocks irrigation advice (volume shown as pending); >= 10 mm rain recorded at the field defers non-critical irrigation.
* Assistant answers about a field from saved data are never overwritten by the AI; AI timeout is 9 s (`LLM_TIMEOUT_MS`).

## New/changed files (high level)
Backend: `services/{recommendationService,agronomy,simulator,migrate,mlClient,weatherService}.js`, `controllers/{irrigation,dashboard,farms,ml,alerts,assistant}Controller.js`, `routes/{farms,sensors}.js`, `scripts/{export-training-data,verify-database}.mjs`, `test/week34.test.js`.
ML: `lstm_model.py`, `train.py`, `real_data.py`, `serving/{main,predictor}.py`, `tests/test_training.py`, new model version.
Frontend: `app/components/{Dashboard,Monitoring,Schedule,FarmSensorModule,Views1,Views2,ui}.js`, `app/dashboard/page.js`, `lib/status.js`, `app/globals.css`.
