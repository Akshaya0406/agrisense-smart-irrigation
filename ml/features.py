
"""Feature engineering shared by training AND serving (single source -> no train/serve skew).

Raw inputs (what the Express backend can supply for one reading):
  soil_moisture, soil_temperature, air_temperature, humidity, rainfall_24h,
  forecast_rain_mm, forecast_rain_prob, tmax, tmin, latitude, day_of_year,
  crop, soil_type, growth_stage, irrigation_method
"""
from __future__ import annotations
import math
import numpy as np
import pandas as pd
from agronomy import resolve_soil, resolve_crop, resolve_stage, resolve_method, crop_kc, hargreaves_et0, effective_rain

RAW_NUMERIC = ["soil_moisture", "soil_temperature", "air_temperature", "humidity", "rainfall_24h",
               "forecast_rain_mm", "forecast_rain_prob", "tmax", "tmin"]
CATEGORICAL = ["crop", "soil_type", "growth_stage", "irrigation_method"]
ENGINEERED = ["et0_mm", "etc_mm", "kc", "root_depth_mm", "fc_pct", "wp_pct", "mad", "awc_fraction",
              "expected_rain_eff_mm", "efficiency"]
NUMERIC = RAW_NUMERIC + ENGINEERED
FEATURES = NUMERIC + CATEGORICAL
TARGET = "gross_irrigation_mm"


def engineer(df: pd.DataFrame) -> pd.DataFrame:
    """Adds ENGINEERED columns. Unknown crop/soil/stage/method rows get NaN (they must be rejected upstream)."""
    out = df.copy()
    rows = []
    for r in out.itertuples(index=False):
        soil, crop, stage, method = resolve_soil(r.soil_type), resolve_crop(r.crop), resolve_stage(r.growth_stage), resolve_method(r.irrigation_method)
        if not (soil and crop and stage and method):
            rows.append([np.nan] * len(ENGINEERED)); continue
        et0 = hargreaves_et0(r.tmax, r.tmin, r.latitude, int(r.day_of_year))
        kc = crop_kc(crop[1], stage[1]["kc"])
        fc, wp = soil[1]["fc"], soil[1]["wp"]
        root = crop[1]["rootMaxM"] * stage[1]["rootFraction"] * 1000
        rain = effective_rain([(_f(r.forecast_rain_mm), _f(r.forecast_rain_prob)), (0, 0)])
        theta = _f(r.soil_moisture)
        rows.append([np.nan if et0 is None else et0, np.nan if et0 is None else et0 * kc, kc, root, fc, wp, crop[1]["mad"],
                     np.nan if theta is None else (theta - wp) / (fc - wp), rain, method[1]["efficiency"]])
    eng = pd.DataFrame(rows, columns=ENGINEERED, index=out.index)
    for c in ENGINEERED:
        out[c] = eng[c]
    return out


def _f(v):
    try:
        v = float(v)
        return None if math.isnan(v) else v
    except (TypeError, ValueError):
        return None
