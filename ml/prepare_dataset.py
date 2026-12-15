"""Build the AgriSense irrigation dataset (SYNTHETIC SIMULATION) and the chronological train/val/test split.

WHY SYNTHETIC: AgriSense has no logged real irrigation outcomes yet, so a real ground-truth label ("how much water the crop
actually needed") does not exist. Real sensor rows are therefore NOT mixed into the labelled data. This file is clearly
labelled `data_source = synthetic_simulation` everywhere. Metrics from it describe how well a model learns the simulated
agronomy under sensor/forecast noise -- NOT real-world accuracy.

HOW THE SIMULATION WORKS (one virtual field per `field_id`, one row per day):
 1. Weather: seasonal temperature + monsoon-shaped rain (random), ET0 from Hargreaves.
 2. True soil water: daily balance  theta(t+1) = theta(t) - ETc/Zr + (effective rain + irrigation)/Zr, bounded by field capacity.
 3. A virtual farmer irrigates when depletion passes the allowed limit (sometimes late), so fields visit dry, optimal and wet states.
 4. What the model sees is NOISY: the soil sensor has bias+noise, the forecast has errors, humidity/soil-temp are noisy proxies.
 5. LABEL (target): `gross_irrigation_mm` = water the crop truly needed that day, from the TRUE soil moisture and the rain that
    ACTUALLY fell in the next 2 days, using the same FAO-56 rules as the Express safety layer (agronomy.decide).
    Area is NOT a feature: depth (mm) does not depend on field size; litres = mm x m2 is computed by the backend.
Usage:  python prepare_dataset.py [--fields 40] [--days 420] [--seed 42] [--force]
"""
from __future__ import annotations
import argparse, hashlib, json, math, sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
import numpy as np
import pandas as pd
from agronomy import PARAMS, SAFETY, decide, hargreaves_et0, resolve_crop, resolve_soil, resolve_stage, crop_kc
from features import engineer, FEATURES, TARGET, NUMERIC, CATEGORICAL

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
SPLIT = (0.70, 0.15, 0.15)
START = date(2025, 1, 1)  # fixed past date -> reproducible and never in the future
STAGE_BOUNDS = [(0.15, "Initial"), (0.45, "Vegetative"), (0.80, "Mid-Season"), (1.01, "Late-Season")]


def simulate(n_fields: int, n_days: int, seed: int) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    crops, soils, methods = list(PARAMS["crops"]), list(PARAMS["soils"]), list(PARAMS["irrigationMethods"])
    rows = []
    for fid in range(n_fields):
        crop_k, soil_k, method_k = rng.choice(crops), rng.choice(soils), rng.choice(methods)
        lat = float(rng.uniform(8, 30)); season_len = int(rng.integers(90, 150)); offset = int(rng.integers(0, season_len))
        sensor_bias = float(rng.normal(0, 1.2))
        fc, wp = PARAMS["soils"][soil_k]["fc"], PARAMS["soils"][soil_k]["wp"]
        theta = float(rng.uniform(wp + 0.4 * (fc - wp), fc))
        # weather for the whole period (+2 days so "future rain" is known for labelling)
        doy = np.array([(START + timedelta(days=i)).timetuple().tm_yday for i in range(n_days + 3)])
        tmean = 27 + 6 * np.sin(2 * np.pi * (doy - 100) / 365) - 0.15 * (lat - 18)
        trange = rng.uniform(8, 14, n_days + 3)
        tmax, tmin = tmean + trange / 2 + rng.normal(0, 1, n_days + 3), tmean - trange / 2 + rng.normal(0, 1, n_days + 3)
        monsoon = np.exp(-((doy - 200) / 45) ** 2)
        rain_day = rng.random(n_days + 3) < (0.04 + 0.40 * monsoon)
        rain = np.where(rain_day, rng.exponential(12, n_days + 3), 0.0)
        pending_irrigation = 0.0
        for d in range(n_days):
            frac = ((d + offset) % season_len) / season_len
            stage_name = next(n for b, n in STAGE_BOUNDS if frac < b)
            crop, stage = PARAMS["crops"][crop_k], PARAMS["stages"][resolve_stage(stage_name)[0]]
            root_mm = crop["rootMaxM"] * stage["rootFraction"] * 1000
            kc = crop_kc(crop, stage["kc"])
            et0 = hargreaves_et0(tmax[d], tmin[d], lat, int(doy[d]))
            etc = et0 * kc
            # --- what the farmer/model sees at the start of day d (state BEFORE today's irrigation decision) ---
            true_theta = theta
            obs_theta = float(np.clip(true_theta + sensor_bias + rng.normal(0, 1.5), 0, 100))
            # forecast of rain for the next 2 days = actual future rain with error / false alarms
            fut = [rain[d + 1], rain[d + 2]]
            f_mm = max(0.0, sum(fut) * float(rng.lognormal(0, 0.4)) + (rng.exponential(2) if rng.random() < 0.15 else 0.0))
            f_prob = float(np.clip(100 * (0.15 + 0.7 * (sum(fut) > 2) + rng.normal(0, 0.12)), 0, 100))
            actual_eff = _eff_actual(fut)
            label = decide(true_theta, soil_k, crop_k, stage_name, method_k, et0, actual_eff)
            humidity = float(np.clip(78 - 1.4 * (tmax[d] - 28) + (10 if rain[d] > 1 else 0) + rng.normal(0, 8), 15, 100))
            rows.append(dict(
                field_id=f"SIM{fid:03d}", timestamp=(START + timedelta(days=d)).isoformat() + "T06:00:00Z", day_of_year=int(doy[d]), latitude=round(lat, 3),
                crop=crop_k, soil_type=soil_k, growth_stage=stage_name, irrigation_method=method_k,
                soil_moisture=round(obs_theta, 1), soil_temperature=round(tmean[d] - 3 + rng.normal(0, 1.2), 1),
                air_temperature=round(tmean[d] + rng.normal(0, 1.0), 1), humidity=round(humidity, 1),
                rainfall_24h=round(float(rain[d]), 1), forecast_rain_mm=round(f_mm, 1), forecast_rain_prob=round(f_prob, 0),
                tmax=round(float(tmax[d]), 1), tmin=round(float(tmin[d]), 1),
                gross_irrigation_mm=round(label["gross_mm"], 2), decision_status=label["status"],
                data_source="synthetic_simulation"))
            # --- evolve the TRUE soil water to tomorrow ---
            irrigation_net = 0.0
            if pending_irrigation > 0:
                irrigation_net, pending_irrigation = pending_irrigation, 0.0
            depletion = max(0.0, (fc - true_theta) / 100 * root_mm)
            raw_mm = crop["mad"] * (fc - wp) / 100 * root_mm
            late = 1.0 + (rng.random() * 0.5 if rng.random() < 0.35 else 0.0)  # sometimes irrigates late
            if depletion >= raw_mm * late and rng.random() < 0.85:
                pending_irrigation = depletion  # applied next day (practical delay)
            eff_today = 0.0 if rain[d] < SAFETY["minRainEventMm"] else rain[d] * SAFETY["rainEffectiveness"]
            theta = true_theta + (eff_today + irrigation_net - etc) / root_mm * 100
            theta = float(np.clip(theta, wp * 0.85, fc))  # drainage above FC
    return pd.DataFrame(rows)


def _eff_actual(fut):
    return sum(r * SAFETY["rainEffectiveness"] for r in fut if r >= SAFETY["minRainEventMm"])


def chronological_split(df: pd.DataFrame):
    dates = sorted(df["timestamp"].str[:10].unique())
    a, b = dates[int(len(dates) * SPLIT[0])], dates[int(len(dates) * (SPLIT[0] + SPLIT[1]))]
    d = df["timestamp"].str[:10]
    return df[d < a], df[(d >= a) & (d < b)], df[d >= b], (a, b)


def build(n_fields=40, n_days=420, seed=42, force=False):
    DATA.mkdir(exist_ok=True)
    out_csv = DATA / "agrisense_irrigation_dataset.csv"
    if out_csv.exists() and not force:
        raise SystemExit(f"{out_csv.name} already exists. Use --force to rebuild (a copy is archived first).")
    if out_csv.exists():
        arch = DATA / "archive"; arch.mkdir(exist_ok=True)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
        for f in DATA.glob("*.*"):
            f.rename(arch / f"{stamp}_{f.name}")
    raw = simulate(n_fields, n_days, seed)
    raw["__dup"] = raw.duplicated(["field_id", "timestamp"], keep="first")
    n_dups = int(raw["__dup"].sum()); raw = raw[~raw["__dup"]].drop(columns="__dup")
    # --- cleaning (documented; counts are reported) ---
    before = len(raw)
    rng_ok = raw["soil_moisture"].between(0, 100) & raw["humidity"].between(0, 100) & raw["air_temperature"].between(-20, 60) & raw["rainfall_24h"].between(0, 500)
    raw = raw[rng_ok]
    df = engineer(raw)
    n_unengineerable = int(df[["et0_mm", "fc_pct"]].isna().any(axis=1).sum())
    df = df.dropna(subset=["et0_mm", "fc_pct"]).reset_index(drop=True)
    train, val, test, (a, b) = chronological_split(df)
    df.to_csv(out_csv, index=False); train.to_csv(DATA / "train.csv", index=False); val.to_csv(DATA / "val.csv", index=False); test.to_csv(DATA / "test.csv", index=False)
    sha = hashlib.sha256(out_csv.read_bytes()).hexdigest()[:12]
    meta = dict(
        dataset_name="AgriSense irrigation dataset (SYNTHETIC SIMULATION)", dataset_version=f"sim-seed{seed}-{sha}", created_at=datetime.now(timezone.utc).isoformat(),
        data_source="synthetic_simulation", is_real_farmer_data=False,
        warning="Labels come from an FAO-56 simulation. Model metrics measure agreement with the simulation, NOT real-world accuracy.",
        seed=seed, n_fields=n_fields, n_days=n_days, rows=len(df), rows_train=len(train), rows_val=len(val), rows_test=len(test),
        split="chronological by date: train < %s <= val < %s <= test" % (a, b),
        cleaning=dict(rows_generated=before + n_dups, duplicates_removed=n_dups, out_of_range_removed=int(before - len(raw)), unengineerable_removed=n_unengineerable),
        missing_values={c: int(df[c].isna().sum()) for c in FEATURES + [TARGET]},
        numeric_features=NUMERIC, categorical_features=CATEGORICAL, target=TARGET,
        target_definition="Gross irrigation depth (mm) the crop needs that day = water-balance need from TRUE soil moisture minus rain that actually fell in the next 2 days, divided by method efficiency, capped at %s mm; 0 if not needed." % SAFETY["maxGrossMmPerEvent"],
        class_definition="0 = none (<2 mm); 1 = moderate (2-25 mm); 2 = heavy (>25 mm)",
        target_summary=df[TARGET].describe().round(2).to_dict(), decision_status_counts=df["decision_status"].value_counts().to_dict())
    (DATA / "metadata.json").write_text(json.dumps(meta, indent=2, default=str), encoding="utf-8")
    (DATA / "DATASET_DOCUMENTATION.md").write_text(_doc(meta), encoding="utf-8")
    print(json.dumps({k: meta[k] for k in ("dataset_version", "rows", "rows_train", "rows_val", "rows_test", "split", "cleaning")}, indent=2))
    return meta


def _doc(m):
    cols = [
        ("field_id", "ID", "Virtual field (SIM###). Not a real farm."), ("timestamp", "UTC ISO-8601", "Observation time (daily, 06:00 UTC; simulated past dates)."),
        ("day_of_year", "1-366", "Used for evapotranspiration."), ("latitude", "deg", "Latitude of the virtual field (for ET0)."),
        ("crop / soil_type / growth_stage / irrigation_method", "category", "Field description (encoded with one-hot at training time)."),
        ("soil_moisture", "% vol.", "OBSERVED (noisy, biased) sensor value."), ("soil_temperature", "degC", "Noisy proxy."), ("air_temperature", "degC", "Observed air temperature."),
        ("humidity", "%", "Relative humidity (noisy proxy)."), ("rainfall_24h", "mm", "Rain that fell that day."),
        ("forecast_rain_mm / forecast_rain_prob", "mm / %", "Forecast for next 2 days (has errors and false alarms)."), ("tmax / tmin", "degC", "Forecast daily max/min used for ET0."),
        ("et0_mm", "mm/day", "ENGINEERED: Hargreaves reference evapotranspiration."), ("etc_mm", "mm/day", "ENGINEERED: ET0 x Kc (crop water use)."),
        ("kc", "-", "ENGINEERED: crop coefficient for the growth stage."), ("root_depth_mm", "mm", "ENGINEERED: crop root depth x stage fraction."),
        ("fc_pct / wp_pct", "% vol.", "ENGINEERED: field capacity / wilting point of the soil type (typical table values)."), ("mad", "0-1", "ENGINEERED: allowed depletion fraction of the crop."),
        ("awc_fraction", "-", "ENGINEERED: (moisture - wilting point)/(field capacity - wilting point)."), ("expected_rain_eff_mm", "mm", "ENGINEERED: probability-weighted useful forecast rain."),
        ("efficiency", "0-1", "ENGINEERED: irrigation method efficiency."), ("gross_irrigation_mm", "mm", "TARGET. See definition below."),
        ("decision_status", "text", "Rule outcome used to build the target (irrigate / plan_tomorrow / defer_rain / saturated / not_needed). NOT a model input."),
        ("data_source", "text", "Always `synthetic_simulation`.")]
    t = "\n".join(f"| `{a}` | {b} | {c} |" for a, b, c in cols)
    return f"""# AgriSense irrigation dataset - documentation

> **This dataset is SYNTHETIC.** It is generated by a documented FAO-56 simulation (`ml/prepare_dataset.py`). It is NOT real farmer data and
> model scores computed from it are NOT real-world accuracy. Real validation needs logged irrigation outcomes from real fields.

* Version: `{m['dataset_version']}`  - created {m['created_at']}
* Rows: {m['rows']:,} (train {m['rows_train']:,} / validation {m['rows_val']:,} / test {m['rows_test']:,})
* Split: {m['split']} (chronological - the model never trains on days later than the data it is tested on)
* Fields simulated: {m['n_fields']}  - days each: {m['n_days']}  - seed {m['seed']}

## Columns
| Column | Unit | Meaning |
|---|---|---|
{t}

## Target and how it is decided
`gross_irrigation_mm`: {m['target_definition']}

Classes (for classification metrics): {m['class_definition']}.

Litres = depth (mm) x field area (m2). Area is not a model feature because it does not change the depth needed.

## Cleaning applied
Duplicates removed: {m['cleaning']['duplicates_removed']}; impossible values removed: {m['cleaning']['out_of_range_removed']}; rows whose agronomy could not be computed: {m['cleaning']['unengineerable_removed']}.
Missing values are imputed with the training-set median inside the model pipeline (never with test data).

## Features deliberately NOT used
* `field_area` - does not change the depth required (it only scales litres).
* `historical_water_usage`, `previous irrigation` - AgriSense does not yet store verified irrigation events, and past watering is already reflected in measured soil moisture. Re-add when real irrigation logs exist.
* `decision_status`, `target`-derived columns - would leak the answer.

## Assumptions to review with an agronomist
Soil field-capacity/wilting-point, crop Kc, root depth and allowed depletion are **typical textbook values** (`shared/agronomy_params.json`), not measurements of your soil.
Soil-moisture sensors are assumed to report **volumetric %** and are assumed roughly calibrated.
"""


if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("--fields", type=int, default=40); ap.add_argument("--days", type=int, default=420)
    ap.add_argument("--seed", type=int, default=42); ap.add_argument("--force", action="store_true")
    a = ap.parse_args(); build(a.fields, a.days, a.seed, a.force)