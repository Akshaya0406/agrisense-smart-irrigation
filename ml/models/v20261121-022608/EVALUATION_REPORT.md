# AgriSense model evaluation report

**Model:** agrisense-irrigation-depth - version `v20261121-022608` - algorithm selected: **gradient_boosting** - trained 2026-11-21T02:26:08.781100+00:00
**Dataset:** `sim-seed42-c916e1134c1e` (16,800 rows) - **SYNTHETIC SIMULATION, not real farmer data**

> These scores measure how well each model reproduces a simulated FAO-56 water balance from noisy inputs. They are **not** real-world accuracy.
> Real validation needs logged irrigation outcomes from real fields. The final irrigation decision is made by the backend safety layer; the model is advisory.

| Model | Split | MAE (mm) | RMSE (mm) | R2 | Class accuracy | Class macro-F1 |
|---|---|---|---|---|---|---|
| random_forest | val | 6.763 | 11.859 | 0.4557 | 0.6091 | 0.5684 |
| random_forest | test | 7.152 | 12.475 | 0.4314 | 0.5833 | 0.5448 |
| gradient_boosting | val | 6.735 | 11.675 | 0.4724 | 0.6063 | 0.5663 |
| gradient_boosting | test | 7.188 | 12.606 | 0.4194 | 0.5845 | 0.5401 |
| lstm | - | skipped: PyTorch is not installed (pip install torch). | | | | |
| baseline (always predict training mean) | val | 12.203 | 16.093 | -0.0024 | 0.1377 | 0.0807 |
| baseline (always predict training mean) | test | 12.496 | 16.549 | -0.0006 | 0.1345 | 0.079 |

How to read: MAE/RMSE are errors in millimetres of irrigation depth (lower is better); R2 is the share of variation explained (closer to 1 is better);
classes are 0 = none, 1 = moderate (2-25 mm), 2 = heavy (>25 mm).
Selection used the **validation** split only (lowest RMSE among servable models); the **test** split was reported once, after selection.
LSTM is compared offline only because /predict receives a single reading, while the LSTM needs 7 days of history.
Seed 42; sklearn 1.9.1; training time 14.9 s.
