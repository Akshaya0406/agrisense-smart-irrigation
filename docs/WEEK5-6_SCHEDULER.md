# AgriSense Week 5–6: Irrigation time-slot scheduler

## What changed

The existing recommendation service now generates several suggested pumping times for each field that needs irrigation. It still uses the saved field profile and that field's latest sensor reading. The agronomy calculation remains in charge of the water amount; the time optimizer cannot increase, reduce, start or cancel irrigation.

The optimizer checks the measured pump flow, maximum 12-hour pump runtime, forecast rainfall, temperature and wind, the field's water-availability reading when present, and other scheduled sessions for the same field. Forecast wind reduces a slot's rank (more strongly for sprinkler irrigation). It ranks up to six available starts across the next five days. Suggested windows are 05:30–11:00 and 16:30–22:00 in the configured application timezone. Each option shows its expected finish time, duration, water amount, weather summary and a short reason.

If the forecast is unavailable, the system says so and offers time windows with a weather-caution reason; it does not invent forecast data. A session exceeding 12 hours is blocked. A duration that cannot fit a practical window, or a time conflict, does not get an approved slot.

## Farmer workflow

1. Register the field with its crop, area, soil, irrigation method and measured pump flow.
2. Save a fresh sensor reading for that field.
3. Open **Irrigation schedule** and review the water amount, pump duration and suggested times.
4. Choose a suggested option or choose another date/time. Custom times must be in a practical morning/evening window, be in the next five days, fit the full pump duration, and not conflict with another scheduled session.
5. Select **Confirm this irrigation time**. This only saves the farmer's planned session. It does not activate a pump or mark the irrigation as completed.
6. After irrigation, the farmer can report that it was done, or cancel the plan.

Scheduling remains blocked when the advice is stale, pump flow is missing or invalid, runtime exceeds 12 hours, a required field value is missing, flooded-rice requirements are incomplete, or no suitable time can fit.

## Future irrigation prediction

The dashboard separates a future timing estimate from the current irrigation decision. Only the current FAO-style agronomic safety calculation can approve irrigation; a predicted date alone cannot create a schedule.

- The prediction uses up to 90 days of readings for that field, groups moisture readings by day using the median, and excludes days affected by reported rainfall or farmer-confirmed completed irrigation.
- A measured drying rate is reported only when there are at least six valid readings on four days, three or more clean day-to-day intervals, and three or more observed drying intervals. Sparse or inconsistent history is explicitly labeled insufficient.
- The forward water balance starts from the latest fresh reading, adds crop ETc and subtracts effective forecast rain. ET0 uses Hargreaves-Samani from forecast high/low temperatures and the field's saved latitude.
- Forecast wind is available for schedule ranking and display; it is not substituted into Penman-Monteith because the weather feed does not provide the full radiation inputs needed by that method.
- Beyond the five-day forecast, the estimate uses a clean observed sensor drying rate when available. Otherwise, it extends the latest crop ETc with no assumed future rain. This is labeled low confidence and includes an uncertainty range.
- Historical trend days and crop-water-balance days are both returned so a large disagreement is visible. The farmer should keep checking the field; the estimate does not replace a new reading.

The prior fixed `daysUntilWateringLevel` value (which divided the current depletion gap by one ETc value and ignored history and future rain) is no longer presented. South Field's saved history has too few clean daily intervals to support a measured drying rate, so its future date is a low-confidence crop-water projection, not a sensor-trend forecast.

## Rice water-management configuration

Rice requires a locally chosen strategy and thresholds in the field registration/edit form; the system does not prefill North Rice Field's missing local values.

- **Continuous flooding:** the field measurement is standing water above the soil surface. Irrigation triggers at or below the configured standing-water depth and refills toward the configured standing-water target.
- **Alternate wetting and drying (AWD):** the field measurement is water-table depth below the soil surface. Irrigation triggers when that depth reaches the configured limit; the estimate refills the root-zone deficit to field capacity and applies the configured standing-water target.
- Water depth, effective forecast rain, ETc, field area, method efficiency and measured pump flow are included in the applicable amount/runtime calculation. Rice is blocked if configuration, a fresh measurement, or an appropriate surface/flood method is missing.
- Each new water-depth reading is tagged with the strategy's measurement meaning. A reading entered before a strategy is selected is not reinterpreted later; the farmer must enter a new measurement after configuration.
- Future continuous-flooding timing uses the standing-water measurement, forecast ETc and rain; future AWD timing requires a clean history of strategy-matched water-table readings. Soil-moisture ET is not converted into a water-table depth without local evidence.
- The rice refill estimate does not invent local seepage or percolation losses. Those remain an explicit limitation, and the 60 mm per-event and 12-hour pump-runtime safety limits still apply.

## Calculation assumptions and units

These are existing safety-engine calculations retained by the new optimizer:

- Soil water storage and depletion use volumetric soil moisture percentages and root-zone depth in millimetres. `TAW = (field capacity - wilting point) / 100 × root depth`; readily available water is `RAW = crop depletion fraction × TAW`.
- Net irrigation depth is the root-zone depletion beyond the crop's readily available water threshold, less effective forecast rain. Gross depth accounts for the configured irrigation-method efficiency.
- One millimetre over one square metre equals one litre. Area is converted to square metres before calculating volume.
- Runtime in minutes is water volume in litres divided by measured pump flow in litres/minute. Pump units convert as follows: `L/min` unchanged, `L/h ÷ 60`, and `m³/h × 1000 ÷ 60`.
- FAO-56 Hargreaves-Samani ET0 is used when required temperature and location inputs exist; missing weather remains explicit rather than fabricated.
- A validated ML estimate can only make the existing bounded advisory adjustment. The water-balance safety calculation remains authoritative.
- Flooded rice is not treated as ordinary upland wheat: it stays blocked until a valid field-water measurement and a locally configured rice-management target exist. No standing-water depth or local target is assumed.

South Field's saved pump configuration had been `1000 L/h`, which correctly converts to `16.6667 L/min`. As the farmer-reported measured rate was `100 L/min`, the saved field configuration was corrected to `100 L/min`. Future flow changes should be based on a measured pump rate, not an assumed conversion.

## Files and tests

- `backend/src/services/scheduleOptimizer.js`: ranked weather-aware time windows, overlap checks, pump/runtime guard and selected-time validation.
- `backend/src/services/recommendationService.js` and `backend/src/services/waterPrediction.js`: load field-scoped sensor/irrigation history and add an advisory forward water-balance prediction.
- `backend/src/services/agronomy.js`: keeps rice strategy-specific safety checks and the configured-depth refill calculation.
- `backend/src/controllers/dashboardController.js`, `backend/src/controllers/farmsController.js`, `backend/src/controllers/readingsController.js`: field profile, measurement meaning and prediction data flow.
- `app/components/Dashboard.js` and `app/components/FarmSensorModule.js`: prediction explanation and rice strategy/measurement labels.
- `backend/src/controllers/irrigationController.js`: validates and saves the farmer's selected start time using the existing schedule record.
- `app/components/Schedule.js` and `app/globals.css`: farmer-friendly slot picker, custom date/time choice, saved-plan display and simpler history.
- `backend/test/scheduleOptimizer.test.js` and `backend/test/week34.test.js`: time ranking, rain, pump limits, conflicts and confirmation coverage.

Run the backend tests with `cd backend; npm test` and build the frontend from the project root with `npm run build`.
