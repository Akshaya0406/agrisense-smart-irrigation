"""Model loading, input validation and inference (framework-free so it can be unit-tested without FastAPI).

Prediction uses the SAME code path as training: features.engineer() builds the engineered columns and FEATURES fixes the column order.
The saved model card stores the training feature order; if it differs from the current code the model is refused (never silently misaligned).
"""
from __future__ import annotations
import json, math, threading
from datetime import date, timedelta
from pathlib import Path
import joblib, pandas as pd
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from agronomy import resolve_soil, resolve_crop, resolve_stage, resolve_method, SAFETY
from features import FEATURES, engineer
from lstm_model import load_lstm, predict_lstm, SEQ

MODELS = Path(__file__).resolve().parent.parent / "models"
_lock = threading.Lock()
_cache = {"version": None, "bundle": None}

LIMITS = {"soilMoisture": (0, 100), "soilTemperature": (-10, 60), "airTemperature": (-20, 60), "humidity": (0, 100), "rainfall24h": (0, 500),
          "forecastRainMm": (0, 1000), "forecastRainProb": (0, 100), "tmax": (-20, 65), "tmin": (-30, 60), "latitude": (-66, 66), "dayOfYear": (1, 366)}
REQUIRED = ["soilMoisture", "crop", "soilType", "growthStage", "irrigationMethod"]
HIST_LIMITS = {k: LIMITS[k] for k in ("soilMoisture", "airTemperature", "humidity", "rainfall24h", "forecastRainMm", "tmax", "tmin")}


class InputError(ValueError):
    pass


class ModelUnavailable(RuntimeError):
    pass


def current_version():
    p = MODELS / "current.json"
    return json.loads(p.read_text()) if p.exists() else None


def load_bundle():
    cur = current_version()
    if not cur:
        raise ModelUnavailable("No trained model found. Train a model first (see README: Training the models).")
    with _lock:
        if _cache["version"] != cur["version"]:
            vdir = MODELS / cur["version"]
            path = MODELS / cur["path"]
            if not path.exists():
                raise ModelUnavailable(f"Model file missing: {cur['path']}")
            try:
                card = json.loads((vdir / "model_card.json").read_text())
                if card.get("feature_order") != FEATURES:
                    raise ModelUnavailable("This model was trained with a different feature order than the current code. Retrain the model.")
                pipes = {k: joblib.load(vdir / f"{k}.joblib") for k in ("random_forest", "gradient_boosting") if (vdir / f"{k}.joblib").exists()}
                primary = joblib.load(path)
                lstm = load_lstm(vdir) if (vdir / "lstm_artifacts.json").exists() else None
            except ModelUnavailable:
                raise
            except Exception as e:  # noqa: BLE001
                raise ModelUnavailable(f"The trained model could not be loaded ({type(e).__name__}: {e}). Retrain the model.")
            _cache.update(version=cur["version"], bundle=dict(card=card, primary=primary, pipes=pipes, lstm=lstm, cur=cur))
    return _cache["bundle"]


def _num(payload, k, lo, hi, errs, label=None):
    v = payload.get(k)
    if v is None or v == "":
        return math.nan
    try:
        f = float(v)
    except (TypeError, ValueError):
        errs.append(f"{label or k} must be a number")
        return math.nan
    if isinstance(v, bool) or math.isnan(f) or math.isinf(f) or not lo <= f <= hi:
        errs.append(f"{label or k} must be between {lo} and {hi}")
        return math.nan
    return f


def validate(payload: dict) -> dict:
    """Rejects bad input (never silently fixes it). Missing OPTIONAL numbers become NaN and are median-imputed by the pipeline."""
    if not isinstance(payload, dict):
        raise InputError("Request body must be an object.")
    errs, clean = [], {}
    for k in REQUIRED:
        if payload.get(k) in (None, ""):
            errs.append(f"{k} is required")
    for k, (lo, hi) in LIMITS.items():
        clean[k] = _num(payload, k, lo, hi, errs)
    for k, fn, label in (("crop", resolve_crop, "a supported crop"), ("soilType", resolve_soil, "a supported soil type"),
                         ("growthStage", resolve_stage, "a supported growth stage"), ("irrigationMethod", resolve_method, "a supported irrigation method")):
        if payload.get(k) not in (None, "") and not fn(payload[k]):
            errs.append(f"{k} must be {label}")
        clean[k] = payload.get(k)
    if errs:
        raise InputError("; ".join(errs))
    if math.isnan(clean["soilMoisture"]):
        raise InputError("soilMoisture is required")
    for k in ("tmax", "tmin", "latitude", "dayOfYear"):      # without these, ET0 cannot be computed: refuse instead of guessing
        if math.isnan(clean[k]):
            raise InputError(f"{k} is required to estimate crop water use (ET0)")
    if clean["tmax"] < clean["tmin"]:
        raise InputError("tmax must not be lower than tmin")
    return clean


def validate_history(history, need: int):
    """history: list of DAILY rows {date, soilMoisture, ...}, oldest first, ending the day BEFORE the current reading. Returns cleaned rows."""
    if history in (None, []):
        return []
    if not isinstance(history, list):
        raise InputError("history must be a list of daily rows")
    errs, rows, prev = [], [], None
    for i, h in enumerate(history[-60:]):
        if not isinstance(h, dict):
            raise InputError("history rows must be objects")
        try:
            d = date.fromisoformat(str(h.get("date"))[:10])
        except ValueError:
            raise InputError(f"history[{i}].date must be YYYY-MM-DD")
        if prev is not None and d <= prev:
            raise InputError("history dates must be strictly increasing")
        row = {k: _num(h, k, lo, hi, errs, f"history[{i}].{k}") for k, (lo, hi) in HIST_LIMITS.items()}
        if math.isnan(row["soilMoisture"]):
            errs.append(f"history[{i}].soilMoisture is required")
        row["date"] = d
        rows.append(row)
        prev = d
    if errs:
        raise InputError("; ".join(errs[:5]))
    return rows


def _static(c):
    return dict(crop=c["crop"], soil_type=c["soilType"], growth_stage=c["growthStage"], irrigation_method=c["irrigationMethod"], latitude=c["latitude"])


def to_frame(c: dict) -> pd.DataFrame:
    row = dict(soil_moisture=c["soilMoisture"], soil_temperature=c["soilTemperature"], air_temperature=c["airTemperature"], humidity=c["humidity"],
               rainfall_24h=c["rainfall24h"], forecast_rain_mm=c["forecastRainMm"], forecast_rain_prob=c["forecastRainProb"], tmax=c["tmax"], tmin=c["tmin"],
               latitude=c["latitude"], day_of_year=c["dayOfYear"], crop=c["crop"], soil_type=c["soilType"], growth_stage=c["growthStage"], irrigation_method=c["irrigationMethod"])
    return engineer(pd.DataFrame([row]))[FEATURES]


def _daily_frame(c, hist, today: date):
    """Engineered daily rows for the LSTM: history days + today's reading, using the same engineer() as training."""
    rows = []
    for h in hist:
        rows.append(dict(soil_moisture=h["soilMoisture"], soil_temperature=math.nan, air_temperature=h["airTemperature"], humidity=h["humidity"], rainfall_24h=h["rainfall24h"],
                         forecast_rain_mm=h["forecastRainMm"], forecast_rain_prob=math.nan, tmax=h["tmax"], tmin=h["tmin"], latitude=c["latitude"],
                         day_of_year=h["date"].timetuple().tm_yday, **{k: v for k, v in _static(c).items() if k != "latitude"}))
    rows.append(dict(soil_moisture=c["soilMoisture"], soil_temperature=c["soilTemperature"], air_temperature=c["airTemperature"], humidity=c["humidity"],
                     rainfall_24h=c["rainfall24h"], forecast_rain_mm=c["forecastRainMm"], forecast_rain_prob=c["forecastRainProb"], tmax=c["tmax"], tmin=c["tmin"],
                     latitude=c["latitude"], day_of_year=int(c["dayOfYear"]), **{k: v for k, v in _static(c).items() if k != "latitude"}))
    return engineer(pd.DataFrame(rows))


def _clip(y):
    if not math.isfinite(y):
        raise ModelUnavailable("The model produced an invalid number.")
    return round(min(max(float(y), 0.0), float(SAFETY["maxGrossMmPerEvent"])), 2)


def predict(payload: dict) -> dict:
    clean = validate(payload)
    b = load_bundle()
    card = b["card"]
    X = to_frame(clean)
    if X[["et0_mm", "fc_pct"]].isna().any(axis=None):
        raise InputError("Crop water use could not be computed from these inputs.")
    predictions = {k: _clip(p.predict(X)[0]) for k, p in b["pipes"].items()}
    primary_name = b["cur"]["algorithm"]
    used, used_value = primary_name, _clip(b["primary"].predict(X)[0])
    lstm_info = dict(available=b["lstm"] is not None, used=False)
    if b["lstm"] is not None:
        net, art = b["lstm"]
        need = art["seq_len"] - 1
        hist = validate_history(payload.get("history"), need)
        today = date.today()
        if hist:
            # only the LAST `need` days directly preceding today may be used, and they must be consecutive
            last = hist[-need:] if need else []
            consecutive = len(last) == need and all((last[i + 1]["date"] - last[i]["date"]) == timedelta(days=1) for i in range(len(last) - 1))
            lstm_info.update(historyDays=len(hist), needDays=need)
            if consecutive:
                frame = _daily_frame(clean, last, today)
                y = _clip(predict_lstm(net, art, frame, frame.iloc[-1]))
                predictions["lstm"] = y
                lstm_info.update(used=card.get("best_overall") == "lstm")
                if card.get("best_overall") == "lstm":
                    used, used_value = "lstm", y
            else:
                lstm_info["reason"] = f"LSTM needs {need} consecutive previous daily records; got {len(last)} (or there was a gap)."
        else:
            lstm_info["reason"] = f"No recent daily history supplied; the LSTM needs {need} previous consecutive days."
    val = card["results"][used]["val"] if used in card["results"] and card["results"][used].get("val") else None
    return dict(predictedGrossMm=used_value, unit="mm", modelName=card["model_name"], modelVersion=card["version"], algorithm=used, usedModel=used,
                predictions=predictions, lstm=lstm_info,
                validation=dict(rmse_mm=val["rmse_mm"], mae_mm=val["mae_mm"], r2=val["r2"]) if val else None,
                trainedOn="synthetic simulation", datasetVersion=card["dataset_version"],
                note="Advisory only. The backend water-balance safety layer makes the final decision.")
