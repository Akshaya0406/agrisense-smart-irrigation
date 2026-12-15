# AgriSense model evaluation report

**Model:** agrisense-irrigation-depth - version `v20261201-084942` - single-reading model: **gradient_boosting** - best on validation: **lstm** - trained 2026-12-01T08:49:43.633095+00:00
**Dataset:** `sim-seed42-c916e1134c1e` (16,800 rows) - **SYNTHETIC SIMULATION, not real farmer data**

> These scores measure how well each model reproduces a simulated FAO-56 water balance from noisy inputs. They are **not** real-world accuracy.
> The final irrigation decision is made by the backend safety layer; the model is advisory.

| Model | Split | MAE (mm) | RMSE (mm) | R2 | Class accuracy | Class macro-F1 |
|---|---|---|---|---|---|---|
| random_forest | val | 6.761 | 11.867 | 0.455 | 0.6091 | 0.5697 |
| random_forest | test | 7.175 | 12.522 | 0.4271 | 0.5877 | 0.5447 |
| random_forest | real holdout (rule-labelled) | 16.962 | 22.255 | 0.3451 | 0.0 | 0.0 |
| gradient_boosting | val | 6.79 | 11.685 | 0.4716 | 0.5948 | 0.5562 |
| gradient_boosting | test | 7.261 | 12.604 | 0.4196 | 0.5726 | 0.5307 |
| gradient_boosting | real holdout (rule-labelled) | 16.909 | 23.913 | 0.2438 | 0.5 | 0.3333 |
| lstm | val | 6.116 | 10.237 | 0.5944 | 0.5817 | 0.5668 |
| lstm | test | 6.403 | 10.973 | 0.5601 | 0.5849 | 0.5649 |
| baseline (always predict training mean) | val | 12.202 | 16.093 | -0.0024 | 0.1377 | 0.0807 |
| baseline (always predict training mean) | test | 12.496 | 16.549 | -0.0006 | 0.1345 | 0.079 |

How to read: MAE/RMSE are errors in millimetres of irrigation depth (lower is better); R2 is the share of variation explained (closer to 1 is better);
classes are 0 = none, 1 = moderate (2-25 mm), 2 = heavy (>25 mm). Split is chronological by date; selection used the **validation** split only and the
**test** split is reported once, after selection.

## Data limitations
- Trained and tested on SIMULATED data (clearly labelled synthetic_simulation): scores show agreement with the simulation, not real-world accuracy.
- No measured irrigation outcomes exist yet, so real-world validation is still required.
- The model is advisory and bounded: the water-balance safety layer in the backend makes the final decision and can never be overridden by it.
- 4 real daily rows were added (earliest 70% to training, latest 30% as holdout). Their labels come from the FAO-56 rules, not from measured outcomes.
- LSTM uses 14-day windows. At prediction time it needs that many consecutive recent daily records for the field; otherwise the tree model is used.

Seed 42; sklearn 1.9.1; LSTM backend: numpy; training time 51.1 s.
