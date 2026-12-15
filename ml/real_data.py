"""Real saved sensor readings (exported from PostgreSQL) -> engineered daily rows for the ML pipeline.

Export with:  cd backend && npm run export:training   (writes ml/data/real_readings_export.csv)

HONESTY RULES
  * Real readings have no measured "how much water the crop truly needed" outcome. Labels created here come from the SAME
    FAO-56 rules as the safety layer, applied to the REAL observed values (data_source = real_readings_engine_labelled).
    A model scored on these labels measures agreement with the rules on real inputs, NOT agronomic accuracy.
  * Real rows are used for training only when there are enough of them (MIN_REAL_ROWS) and --include-real is given;
    otherwise they are used for a consistency check, and the data limitation is written to the model card.
"""
from __future__ import annotations
from pathlib import Path
import numpy as np
import pandas as pd
from agronomy import decide, hargreaves_et0, effective_rain, resolve_soil, resolve_crop, resolve_stage, resolve_method
from features import engineer, FEATURES, TARGET

HERE = Path(__file__).resolve().parent
EXPORT = HERE / "data" / "real_readings_export.csv"
MIN_REAL_ROWS = 300
RAW_COLS = ["field_id", "timestamp", "latitude", "crop", "soil_type", "growth_stage", "irrigation_method", "soil_moisture", "soil_temperature",
            "air_temperature", "humidity", "rainfall_24h", "forecast_rain_mm", "forecast_rain_prob", "tmax", "tmin"]


def _f(v):
    try:
        v = float(v)
        return None if np.isnan(v) else v
    except (TypeError, ValueError):
        return None


def load_real(path: Path = EXPORT):
    """Returns (DataFrame | None, report dict). Never raises for a missing/empty/invalid file."""
    rep = dict(path=str(path), found=False, rows_raw=0, rows_valid=0, rows_daily=0, fields=0, dropped={})
    if not Path(path).exists():
        rep["note"] = "No real-readings export found (run the export script after saving readings)."
        return None, rep
    try:
        raw = pd.read_csv(path)
    except Exception as e:  # noqa: BLE001
        rep["note"] = f"Export could not be read: {e}"
        return None, rep
    rep.update(found=True, rows_raw=len(raw))
    missing = [c for c in RAW_COLS if c not in raw.columns]
    if missing:
        rep["note"] = f"Export is missing columns: {missing}"
        return None, rep
    df = raw[RAW_COLS].copy()
    ok = df["soil_moisture"].between(0, 100) & df["timestamp"].notna()
    rep["dropped"]["invalid_moisture_or_time"] = int((~ok).sum())
    df = df[ok]
    for c, lo, hi in (("humidity", 0, 100), ("air_temperature", -20, 60), ("rainfall_24h", 0, 500)):
        bad = df[c].notna() & ~df[c].between(lo, hi)
        rep["dropped"][f"out_of_range_{c}"] = int(bad.sum())
        df = df[~bad]
    rep["rows_valid"] = len(df)
    df["day"] = df["timestamp"].astype(str).str[:10]
    num = [c for c in RAW_COLS if c not in ("field_id", "timestamp", "crop", "soil_type", "growth_stage", "irrigation_method", "rainfall_24h")]
    agg = {c: "mean" for c in num}
    agg.update(rainfall_24h="sum", crop="last", soil_type="last", growth_stage="last", irrigation_method="last")
    d = df.groupby(["field_id", "day"], as_index=False).agg(agg)          # one row per field per day
    d["timestamp"] = d["day"] + "T06:00:00Z"
    d["day_of_year"] = pd.to_datetime(d["day"]).dt.dayofyear
    d = engineer(d.drop(columns="day"))
    d = d.dropna(subset=["fc_pct"]).reset_index(drop=True)
    labels, dropped_no_et0 = [], 0
    for r in d.itertuples(index=False):
        et0 = hargreaves_et0(r.tmax, r.tmin, r.latitude, int(r.day_of_year)) if _f(r.tmax) is not None and _f(r.tmin) is not None else None
        rain = effective_rain([(_f(r.forecast_rain_mm), _f(r.forecast_rain_prob)), (0, 0)]) if _f(r.forecast_rain_mm) is not None and _f(r.forecast_rain_prob) is not None else 0.0
        out = decide(float(r.soil_moisture), r.soil_type, r.crop, r.growth_stage, r.irrigation_method, et0, rain)
        labels.append(np.nan if out is None else out["gross_mm"])
    d[TARGET] = labels
    d = d.dropna(subset=[TARGET])
    d["data_source"] = "real_readings_engine_labelled"
    rep.update(rows_daily=len(d), fields=int(d["field_id"].nunique()),
               usable_for_training=bool(len(d) >= MIN_REAL_ROWS), min_rows_for_training=MIN_REAL_ROWS,
               date_range=[str(d["timestamp"].min())[:10], str(d["timestamp"].max())[:10]] if len(d) else None)
    return (d if len(d) else None), rep
