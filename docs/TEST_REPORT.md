# Test report - Week 1-4 finalisation

Build environment: Linux sandbox, Node 20+, Python 3.12, scikit-learn 1.9.1, headless Chromium. **No PostgreSQL, no FastAPI/uvicorn, no internet, no Windows.**
Items that depend on those could **not** be executed here and are listed plainly below. Please run the "Run on your machine" steps once.

## Automated results (executed)

| Area | What was run | Result |
|---|---|---|
| Backend tests | `cd backend && npm test` (27 existing + 22 new) | **49 / 49 pass** |
| Backend syntax | `node --check` on every `src/`, `scripts/`, `test/` file | pass |
| ML tests | `python -m unittest discover -s tests -t .` (9 existing + 13 new) | **22 / 22 pass** |
| ML Python syntax | `py_compile` on all `.py` files | pass |
| Frontend | esbuild bundles all 6 pages against the real `node_modules` (syntax, imports, icon exports) | pass |
| Frontend lint | ESLint `next/core-web-vitals` over `app lib components` | 0 errors, 0 warnings |
| UI in a real browser | Headless Chromium, API mocked, **desktop 1366px and phone 390px**: every screen, confirm -> done flow, Update advice, location search, Guntas, IoT tab + test reading, assistant chat | all assertions pass; no runtime errors; no horizontal overflow |
| Backend <-> ML contract | Real Node `mlClient` against an HTTP wrapper around the real predictor (single reading, 13-day history -> LSTM, service down) | works; fallback keeps advice available |
| ML training (real run) | `python train.py --force`: Random Forest, Gradient Boosting, LSTM, chronological split | all three trained and evaluated (docs/ML_GUIDE.md) |

### What the new tests prove
* **Update advice / duplicate keys:** the service's `ON CONFLICT (field_id, reading_id) WHERE reading_id IS NOT NULL` is asserted against the migration's matching partial unique index; the migration de-duplicates before building it and never deletes rows; repeated recommendations for one reading issue the same keyed upsert inside one transaction with a per-field lock; a completed (farmer-reported) record is never overwritten; a changed recommendation resets an earlier confirmation; with no reading the placeholder row is updated, not duplicated.
* **Field-specific data:** two fields produce different crop/area/volume (guntas converted correctly) and each reading query is scoped to its own field; the dashboard test checks every card holds only its own reading, advice and alerts.
* **Confirmation:** persists status/time; rejects invalid status, advice that needs no irrigation, superseded advice and already-completed records; never claims the pump ran.
* **Safety:** empty tank blocks irrigation; observed heavy rain defers non-critical irrigation; critical dryness is never deferred; ML cannot start or cancel irrigation, is ignored if poorly validated, is bounded to +/-20% and by the root-zone refill; safety calculation works with the model absent or returning garbage.
* **ML:** gradient check of the hand-written LSTM backprop (error ~3e-7), gap-free consecutive-day windows, no future data in a window, scaler fitted on training data only, LSTM skipped with a reason when history is only 3 days, save/load round-trip gives identical predictions, serving rejects a model with a different feature order, failed training writes a persistent `failed` status, real-readings loader validates/aggregates/flags data.

## NOT run in the build environment
| Requirement | Why not | What exists instead |
|---|---|---|
| `next build` (production build) | Installed Next.js only has the Windows SWC binary; no network to fetch another | esbuild + ESLint + browser render (above). Please run `npm run build` once on your machine |
| **Database migration and SQL against PostgreSQL/TimescaleDB** | No PostgreSQL available | SQL is asserted via recorded queries; placeholder counts audited; `npm run verify:db` runs the exact upsert twice in a rolled-back transaction on your DB |
| Real FastAPI/uvicorn process | Not installed | `serving/main.py` exercised with minimal stand-ins for `fastapi`/`pydantic` (routes, health, predict, 422, auth guards, status) and the predictor itself over real HTTP. Start it and open `/health` |
| Live OpenWeatherMap calls (forecast, place search) | No internet/key | Weather and geocode handling tested with the key absent and with mocked responses |
| Ollama / cloud LLM, browser voice input | Not available headless | Fallback to built-in guidance tested; voice code path unchanged apart from language selection |
| MLflow logging | Not installed | Code path is guarded and the local registry is always written |
| `npm run export:training` against a real DB | No DB | Syntax-checked; the CSV loader it feeds is tested |
| Windows / PowerShell | Linux sandbox | Commands follow the original Windows instructions |

## Run on your machine (5 minutes)
1. `cd backend && npm install && npm start` -> "Database migrations finished." then `npm run verify:db` (all PASS).
2. `npm install && npm run build` (project root) -> build succeeds.
3. ML: `pip install -r requirements.txt`, start uvicorn, open `http://localhost:8000/health`.
4. In the app: register a field, send a **Dry soil** test reading, open Irrigation Schedule, press **Update advice** twice (no error), confirm, reload (status persists).
