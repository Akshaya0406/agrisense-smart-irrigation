# Machine-learning guide

## What the model does
Given a field's soil moisture, weather, crop, stage, soil and irrigation method, it predicts the **gross irrigation depth in mm**. The Irrigation Schedule uses that as an
*assistant*: the FAO-56 water-balance **safety calculation decides** whether to irrigate, how much and when. The model may only fine-tune the amount inside a bounded band
(see "How the scheduler uses it"). If the model is down, the safety calculation works alone.

## Data (honest labelling)
* Training data is a **synthetic simulation** (`data_source = synthetic_simulation`, 40 fields x 420 days = 16,800 rows). Scores show agreement with that simulation, **not** real-farm accuracy.
* Real saved readings can be exported (`npm run export:training`). They have no measured "right amount of water", so their labels are produced by the same safety rules
  (`real_readings_engine_labelled`). They are used for training only with `--include-real` and at least 300 daily rows (earliest 70% to training, latest 30% as a separate holdout); otherwise only
  counted and reported. The model card records exactly what happened.

## Models and evaluation
* **Random Forest**, **Gradient Boosting**: single-reading models on engineered features (ET0, available water, rain credit, crop coefficient ...).
* **LSTM**: a dependency-free NumPy LSTM (back-propagation through time, Adam, early stopping), so it trains and serves without PyTorch/TensorFlow. Input = the last *N* **consecutive daily rows
  of the same field** (N is chosen from the data: about a tenth of the history, between 7 and 14 days; 14 on the shipped data) + static crop/soil features. It is **skipped with a stated reason** if the shortest
  field has fewer than 45 days or fewer than 800 training sequences. It is never trained on three days.
* **No leakage:** split is chronological by date (train < validation < test). Windows with date gaps are dropped, a window only contains the label day and earlier days, scaling statistics and
  imputer medians are fitted on training data only, and only the order of mini-batches *inside* the training period is shuffled. Model selection uses validation only; the test split is reported afterwards.
* **Metrics:** MAE, RMSE (mm), R2, plus none/moderate/heavy classification accuracy and macro-F1, against a "predict the training average" baseline.

Shipped version `v20261124-031156` (simulated data, test split):

| Model | MAE mm | RMSE mm | R2 |
|---|---|---|---|
| Baseline (average) | 12.50 | 16.55 | -0.00 |
| Random Forest | 7.15 | 12.48 | 0.43 |
| Gradient Boosting | 7.19 | 12.61 | 0.42 |
| LSTM (14-day windows) | 6.40 | 10.97 | 0.56 |

These are moderate scores: the models explain roughly 42-56% of the variation in the simulation. That is why they are advisory and bounded.

## Training, versions, tracking
`python train.py --force` writes `models/<version>/` (model files, `preprocessor.joblib`, `lstm_artifacts.json`, `preprocessing_config.json`, `model_card.json`, `EVALUATION_REPORT.md`) and never overwrites an old version.
`runs/registry.json` and `runs/train_runs.jsonl` list all versions; `runs/train_status.json` is the live status (written atomically) and any failure is recorded with its traceback in `runs/train.log`.
MLflow is logged automatically when installed. `models/current.json` selects the active version.

## Serving (FastAPI)
`POST /predict` (service token or farmer JWT). Rejects invalid input (422) instead of guessing; 503 if no model; refuses a model whose saved feature order differs from the code.
Optional `history` (previous consecutive daily rows) lets the LSTM answer; the response lists every model's prediction, the model actually used, its validation scores and version.
Other routes: `/health`, `/model/info`, `/models`, `/train`, `/train/status`, `/dataset/*`, `/model/report`.

## How the scheduler uses it
Model output is used only if its validation R2 >= 0.3. It is blended 70% safety calculation / 30% model, clamped to +/-20% of the safety value, never above the amount that refills the root zone, never above
60 mm per event, never below the minimum worthwhile cycle. It **cannot start or cancel** irrigation, and a large disagreement is shown to the farmer as a warning.
