"""Train + evaluate Random Forest, Gradient Boosting and LSTM; version, save, track and report the result.

Usage:  python train.py [--no-lstm] [--force] [--include-real] [--quick]
  --force         train a new version although a model already exists (older versions are kept)
  --include-real  also use REAL saved readings (ml/data/real_readings_export.csv) when there are enough of them
  --quick         smaller models/fewer epochs (used by tests)

Safety/traceability
  * Chronological split (train < validation <= test by DATE). Preprocessing is fitted on the training rows only.
  * Every run writes to a NEW folder ml/models/<version>/ (never overwritten): model files, fitted preprocessor, LSTM artifacts,
    model_card.json, EVALUATION_REPORT.md. runs/registry.json + runs/train_runs.jsonl keep every version; MLflow is logged when installed.
  * Status is written to runs/train_status.json at every stage and ANY failure is recorded (stage=failed + traceback in runs/train.log).
"""
from __future__ import annotations
import argparse, json, platform, sys, time, traceback
from datetime import datetime, timezone
from pathlib import Path
import joblib, numpy as np, pandas as pd, sklearn
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import GradientBoostingRegressor, RandomForestRegressor
from sklearn.impute import SimpleImputer
from sklearn.metrics import accuracy_score, f1_score, mean_absolute_error, mean_squared_error, r2_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder
from features import CATEGORICAL, FEATURES, NUMERIC, TARGET
from lstm_model import train_lstm, save_lstm, SEQ
from real_data import load_real, MIN_REAL_ROWS

HERE = Path(__file__).resolve().parent
DATA, MODELS, RUNS = HERE / "data", HERE / "models", HERE / "runs"
SEED = 42
MODEL_NAME = "agrisense-irrigation-depth"


def log(msg: str):
    RUNS.mkdir(exist_ok=True)
    line = f"[{datetime.now(timezone.utc).isoformat(timespec='seconds')}] {msg}"
    print(line, flush=True)
    with open(RUNS / "train.log", "a", encoding="utf-8") as f:
        f.write(line + "\n")


def write_status(stage: str, pct: int, message: str, **extra):
    RUNS.mkdir(exist_ok=True)
    tmp = RUNS / "train_status.json.tmp"
    tmp.write_text(json.dumps(dict(stage=stage, percent=pct, message=message, updated_at=datetime.now(timezone.utc).isoformat(), **extra)), encoding="utf-8")
    tmp.replace(RUNS / "train_status.json")          # atomic: the API never reads a half-written file


def to_class(mm):
    return np.where(np.asarray(mm) < 2, 0, np.where(np.asarray(mm) <= 25, 1, 2))


def metrics(y, p):
    """MAE / RMSE / R2 in mm (plus coarse none/moderate/heavy classification scores)."""
    y, p = np.asarray(y, dtype=float), np.clip(np.asarray(p, dtype=float), 0, None)
    return dict(mae_mm=round(float(mean_absolute_error(y, p)), 3), rmse_mm=round(float(np.sqrt(mean_squared_error(y, p))), 3), r2=round(float(r2_score(y, p)), 4),
                class_accuracy=round(float(accuracy_score(to_class(y), to_class(p))), 4), class_macro_f1=round(float(f1_score(to_class(y), to_class(p), average="macro")), 4), n=int(len(y)))


def preprocessor():
    return ColumnTransformer([("num", SimpleImputer(strategy="median"), NUMERIC), ("cat", OneHotEncoder(handle_unknown="ignore", sparse_output=False), CATEGORICAL)])


def next_version():
    return datetime.now(timezone.utc).strftime("v%Y%m%d-%H%M%S")


def main(use_lstm=True, force=False, include_real=False, quick=False):
    t0 = time.time()
    try:
        return _run(use_lstm, force, include_real, quick, t0)
    except SystemExit:
        raise
    except Exception as e:  # noqa: BLE001 - every failure must be visible and persistent
        log("TRAINING FAILED:\n" + traceback.format_exc())
        write_status("failed", 0, f"Training failed: {type(e).__name__}: {e}. Details: ml/runs/train.log", error=f"{type(e).__name__}: {e}")
        raise SystemExit(1)


def _run(use_lstm, force, include_real, quick, t0):
    log(f"Training started (lstm={use_lstm}, include_real={include_real}, quick={quick})")
    if not (DATA / "train.csv").exists():
        write_status("failed", 0, "Dataset not found. Prepare the dataset first.", error="dataset missing")
        log("Dataset missing")
        raise SystemExit("Dataset missing. Run prepare_dataset.py first.")
    if (MODELS / "current.json").exists() and not force:
        write_status("failed", 0, "A trained model already exists. Training again requires --force.", error="model exists")
        raise SystemExit("A trained model already exists; use --force to train a new version (the old version is kept).")
    write_status("loading", 5, "Loading dataset")
    meta = json.loads((DATA / "metadata.json").read_text())
    tr, va, te = (pd.read_csv(DATA / f"{n}.csv") for n in ("train", "val", "test"))
    assert tr["timestamp"].max() < va["timestamp"].min() <= va["timestamp"].max() < te["timestamp"].min(), "split is not chronological"

    # ---- real readings (optional) -------------------------------------------------------------------------------
    real, real_rep = load_real()
    real_used, real_holdout = False, None
    if real is not None:
        log(f"Real readings: {real_rep['rows_daily']} daily rows from {real_rep['fields']} field(s)")
        real = real.sort_values("timestamp").reset_index(drop=True)
        if include_real and len(real) > 0:
            cut = int(len(real) * 0.7)
            tr = pd.concat([tr, real.iloc[:cut]], ignore_index=True)       # earliest 70% of real rows only (chronological)
            real_holdout, real_used = real.iloc[cut:].copy(), True
            if len(real) < MIN_REAL_ROWS:
                real_rep["below_recommended_minimum"] = True
                real_rep["note"] = f"Only {len(real)} real daily rows (recommended minimum {MIN_REAL_ROWS}); --include-real explicitly overrode the recommended minimum."
    else:
        log("No usable real readings: " + str(real_rep.get("note", "")))
    Xtr, ytr, Xva, yva, Xte, yte = tr[FEATURES], tr[TARGET], va[FEATURES], va[TARGET], te[FEATURES], te[TARGET]

    n_est = (40, 60) if quick else (150, 250)
    candidates = {
        "random_forest": RandomForestRegressor(n_estimators=n_est[0], min_samples_leaf=3, max_features=0.6, n_jobs=-1, random_state=SEED),
        "gradient_boosting": GradientBoostingRegressor(n_estimators=n_est[1], learning_rate=0.06, max_depth=4, subsample=0.9, random_state=SEED),
    }
    results, fitted = {}, {}
    baseline = dict(val=metrics(yva, np.full(len(yva), ytr.mean())), test=metrics(yte, np.full(len(yte), ytr.mean())))
    for i, (name, est) in enumerate(candidates.items()):
        write_status("training", 15 + 25 * i, f"Training {name}")
        log(f"Fitting {name} on {len(Xtr)} rows")
        pipe = Pipeline([("prep", preprocessor()), ("model", est)]).fit(Xtr, ytr)
        fitted[name] = pipe
        results[name] = dict(status="trained", servable="single reading", params={k: v for k, v in est.get_params().items() if isinstance(v, (int, float, str, type(None)))},
                             val=metrics(yva, pipe.predict(Xva)), test=metrics(yte, pipe.predict(Xte)))
        if real_holdout is not None and len(real_holdout):
            results[name]["real_holdout"] = metrics(real_holdout[TARGET], pipe.predict(real_holdout[FEATURES]))
        log(f"{name}: val RMSE {results[name]['val']['rmse_mm']} test RMSE {results[name]['test']['rmse_mm']} test R2 {results[name]['test']['r2']}")

    # ---- LSTM ---------------------------------------------------------------------------------------------------
    lstm_out = None
    if use_lstm:
        write_status("training", 70, "Training LSTM (chronological multi-day sequences)")
        log("Training LSTM")
        full = pd.concat([tr[tr["data_source"] == "synthetic_simulation"] if "data_source" in tr else tr, va, te])
        bounds = (va["timestamp"].min()[:10], te["timestamp"].min()[:10])
        out = train_lstm(full, TARGET, bounds, seed=SEED, max_epochs=6 if quick else 30, log=log)
        if out["status"] == "trained":
            lstm_out = out
            results["lstm"] = dict(status="trained", servable="needs recent daily history", seq_len=out["seq_len"], hidden=out["hidden"], epochs_run=out["epochs_run"],
                                   n_sequences=dict(train=out["n_train"], val=out["n_val"], test=out["n_test"]), data=out["data"], history=out["history"][-10:],
                                   val=metrics(out["val_true"], out["val_pred"]), test=metrics(out["test_true"], out["test_pred"]),
                                   note=f"{out['seq_len']}-day consecutive windows per field; scaler fitted on training windows only.")
            log(f"lstm: val RMSE {results['lstm']['val']['rmse_mm']} test RMSE {results['lstm']['test']['rmse_mm']} test R2 {results['lstm']['test']['r2']}")
        else:
            results["lstm"] = out
            log("LSTM skipped: " + out["reason"])
    else:
        results["lstm"] = dict(status="skipped", reason="Disabled for this run (--no-lstm).")

    # ---- selection (VALIDATION only) + save ---------------------------------------------------------------------
    primary = min(fitted, key=lambda k: results[k]["val"]["rmse_mm"])                       # used for single-reading /predict
    trained_all = {k: v for k, v in results.items() if v.get("status") == "trained"}
    best_overall = min(trained_all, key=lambda k: trained_all[k]["val"]["rmse_mm"])
    version = next_version()
    vdir = MODELS / version
    vdir.mkdir(parents=True, exist_ok=False)
    write_status("saving", 90, "Saving model files")
    joblib.dump(fitted[primary], vdir / "model.joblib", compress=3)
    for k, p in fitted.items():
        joblib.dump(p, vdir / f"{k}.joblib", compress=3)
    joblib.dump(fitted[primary].named_steps["prep"], vdir / "preprocessor.joblib", compress=3)
    seq_medians = {c: float(np.nanmedian(pd.to_numeric(tr[c], errors="coerce"))) for c in SEQ}
    if lstm_out:
        save_lstm(lstm_out, vdir, seq_medians)
    (vdir / "preprocessing_config.json").write_text(json.dumps(dict(
        features_numeric=NUMERIC, features_categorical=CATEGORICAL, feature_order=FEATURES, target=TARGET, unit="mm of gross irrigation depth",
        note="Median imputation + one-hot (fitted on TRAINING rows) is inside every *.joblib pipeline and also saved as preprocessor.joblib. "
             "Serving rebuilds the same columns via features.engineer() in the same order.",
        lstm=dict(seq_features=SEQ, scaler="lstm_artifacts.json (fitted on training windows only)") if lstm_out else None), indent=2))
    card = dict(model_name=MODEL_NAME, version=version, algorithm=primary, best_overall=best_overall, trained_at=datetime.now(timezone.utc).isoformat(),
                dataset_version=meta["dataset_version"], dataset_is_synthetic=True, dataset_rows=meta["rows"],
                real_data=dict(**{k: v for k, v in real_rep.items() if k != "path"}, used_for_training=real_used),
                selected_by="lowest validation RMSE (single-reading model = best of Random Forest / Gradient Boosting; LSTM is used when recent daily history is supplied)",
                results=results, baseline_predict_train_mean=baseline, feature_order=FEATURES, lstm_available=bool(lstm_out),
                lstm_seq_len=lstm_out["seq_len"] if lstm_out else None,
                environment=dict(python=platform.python_version(), sklearn=sklearn.__version__, numpy=np.__version__, pandas=pd.__version__, lstm_backend="numpy"),
                seed=SEED, quick=quick, duration_seconds=round(time.time() - t0, 1),
                honest_limitations=limitations(real_rep, real_used, results))
    card["mlflow"] = track_mlflow(card, vdir)
    (vdir / "model_card.json").write_text(json.dumps(card, indent=2, default=str))
    (vdir / "EVALUATION_REPORT.md").write_text(report(card))
    (MODELS / "latest_report.md").write_text(report(card))
    reg = RUNS / "registry.json"
    entries = json.loads(reg.read_text()) if reg.exists() else []
    entry = dict(version=version, algorithm=primary, best_overall=best_overall, trained_at=card["trained_at"], dataset_version=meta["dataset_version"],
                 lstm=results["lstm"].get("status"), val=results[primary]["val"], test=results[primary]["test"], mlflow=card["mlflow"]["status"], quick=quick)
    entries.append(entry)
    reg.write_text(json.dumps(entries, indent=2, default=str))
    with open(RUNS / "train_runs.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps(dict(**entry, duration_seconds=card["duration_seconds"], real_rows=real_rep.get("rows_daily", 0), real_used=real_used)) + "\n")
    (MODELS / "current.json").write_text(json.dumps(dict(version=version, path=f"{version}/model.joblib", algorithm=primary, lstm=bool(lstm_out), best_overall=best_overall)))
    write_status("done", 100, f"Finished. Single-reading model: {primary}; best on validation: {best_overall} ({version})", version=version, best=primary, best_overall=best_overall)
    log(f"Finished {version}: primary={primary} best_overall={best_overall} in {card['duration_seconds']}s")
    return card


def limitations(real_rep, real_used, results):
    L = ["Trained and tested on SIMULATED data (clearly labelled synthetic_simulation): scores show agreement with the simulation, not real-world accuracy.",
         "No measured irrigation outcomes exist yet, so real-world validation is still required.",
         "The model is advisory and bounded: the water-balance safety layer in the backend makes the final decision and can never be overridden by it."]
    if not real_rep.get("found") or not real_rep.get("rows_daily"):
        L.append("No real saved readings were available to the training run, so no real-data check was possible.")
    elif real_used:
        L.append(f"{real_rep['rows_daily']} real daily rows were added (earliest 70% to training, latest 30% as holdout). Their labels come from the FAO-56 rules, not from measured outcomes.")
    else:
        L.append(f"{real_rep['rows_daily']} real daily rows exist but were not used for training ({real_rep.get('note') or 'use --include-real once at least ' + str(MIN_REAL_ROWS) + ' rows exist'}).")
    if results["lstm"].get("status") != "trained":
        L.append("LSTM was not trained: " + str(results["lstm"].get("reason")))
    else:
        L.append(f"LSTM uses {results['lstm']['seq_len']}-day windows. At prediction time it needs that many consecutive recent daily records for the field; otherwise the tree model is used.")
    return L


def track_mlflow(card, vdir):
    """MLflow is optional. The local JSON registry (runs/registry.json + runs/train_runs.jsonl) is ALWAYS written, so tracking works without MLflow."""
    try:
        import mlflow  # noqa: F401
    except Exception:
        return dict(status="not_installed", note="pip install mlflow to also log runs to MLflow; the local registry (runs/registry.json) is always kept.")
    try:
        mlflow.set_tracking_uri((RUNS / "mlruns").as_uri())
        mlflow.set_experiment(MODEL_NAME)
        with mlflow.start_run(run_name=card["version"]):
            mlflow.set_tags(dict(model_name=MODEL_NAME, model_version=card["version"], dataset_version=card["dataset_version"], dataset_is_synthetic="true",
                                 training_date=card["trained_at"], selected_algorithm=card["algorithm"]))
            for name, r in card["results"].items():
                if r.get("status") != "trained":
                    continue
                for k, v in (r.get("params") or {}).items():
                    mlflow.log_param(f"{name}.{k}", v)
                for split in ("val", "test"):
                    for k, v in r[split].items():
                        mlflow.log_metric(f"{name}.{split}.{k}", v)
            mlflow.log_artifact(str(vdir / "preprocessing_config.json"))
        return dict(status="logged", tracking_uri=(RUNS / "mlruns").as_uri(), experiment=MODEL_NAME)
    except Exception as e:  # noqa: BLE001 - tracking must never break training
        return dict(status="error", note=str(e))


def report(c):
    rows = []
    for name, r in c["results"].items():
        if r.get("status") == "trained":
            for split in ("val", "test"):
                m = r[split]
                rows.append(f"| {name} | {split} | {m['mae_mm']} | {m['rmse_mm']} | {m['r2']} | {m['class_accuracy']} | {m['class_macro_f1']} |")
            if "real_holdout" in r:
                m = r["real_holdout"]
                rows.append(f"| {name} | real holdout (rule-labelled) | {m['mae_mm']} | {m['rmse_mm']} | {m['r2']} | {m['class_accuracy']} | {m['class_macro_f1']} |")
        else:
            rows.append(f"| {name} | - | NOT TRAINED: {r.get('reason', '')} | | | | |")
    b = c["baseline_predict_train_mean"]
    for split in ("val", "test"):
        m = b[split]
        rows.append(f"| baseline (always predict training mean) | {split} | {m['mae_mm']} | {m['rmse_mm']} | {m['r2']} | {m['class_accuracy']} | {m['class_macro_f1']} |")
    lim = "\n".join(f"- {x}" for x in c["honest_limitations"])
    return f"""# AgriSense model evaluation report

**Model:** {c['model_name']} - version `{c['version']}` - single-reading model: **{c['algorithm']}** - best on validation: **{c['best_overall']}** - trained {c['trained_at']}
**Dataset:** `{c['dataset_version']}` ({c['dataset_rows']:,} rows) - **SYNTHETIC SIMULATION, not real farmer data**

> These scores measure how well each model reproduces a simulated FAO-56 water balance from noisy inputs. They are **not** real-world accuracy.
> The final irrigation decision is made by the backend safety layer; the model is advisory.

| Model | Split | MAE (mm) | RMSE (mm) | R2 | Class accuracy | Class macro-F1 |
|---|---|---|---|---|---|---|
{chr(10).join(rows)}

How to read: MAE/RMSE are errors in millimetres of irrigation depth (lower is better); R2 is the share of variation explained (closer to 1 is better);
classes are 0 = none, 1 = moderate (2-25 mm), 2 = heavy (>25 mm). Split is chronological by date; selection used the **validation** split only and the
**test** split is reported once, after selection.

## Data limitations
{lim}

Seed {c['seed']}; sklearn {c['environment']['sklearn']}; LSTM backend: {c['environment']['lstm_backend']}; training time {c['duration_seconds']} s.
"""


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-lstm", action="store_true")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--include-real", action="store_true")
    ap.add_argument("--quick", action="store_true")
    a = ap.parse_args()
    main(not a.no_lstm, a.force, a.include_real, a.quick)
