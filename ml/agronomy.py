"""Python port of backend/src/services/agronomy.js (shared parameters in shared/agronomy_params.json).

Used to (1) build physically meaningful training labels and (2) engineer identical features at training and serving time.
Parity with the JavaScript engine is verified by tests/test_parity.py.
"""
from __future__ import annotations
import json, math
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PARAMS = json.loads((ROOT / "shared" / "agronomy_params.json").read_text(encoding="utf-8"))
SAFETY = PARAMS["safety"]


def _clean(s) -> str:
    return " ".join(str(s or "").strip().lower().replace("_", " ").split())


def resolve_soil(name):
    key = PARAMS["soilAliases"].get(_clean(name))
    return (key, PARAMS["soils"][key]) if key else None


def resolve_crop(name):
    c = _clean(name)
    for k in PARAMS["crops"]:
        if c == k or c.startswith(k) or k in c:
            return k, PARAMS["crops"][k]
    return None


def resolve_stage(name):
    key = PARAMS["stageAliases"].get(_clean(name))
    return (key, PARAMS["stages"][key]) if key else None


def resolve_method(name):
    m = _clean(name)
    key = m if m in PARAMS["irrigationMethods"] else ("drip" if "drip" in m else "sprinkler" if "sprink" in m else "surface" if any(x in m for x in ("surface", "flood", "furrow")) else None)
    return (key, PARAMS["irrigationMethods"][key]) if key else None


def crop_kc(crop, stage_key):
    k = crop["kc"]
    if stage_key == "vegetative":
        return (k["initial"] + k["mid"]) / 2
    return {"initial": k["initial"], "mid": k["mid"]}.get(stage_key, k["end"])


def extraterrestrial_radiation_mm(lat_deg, doy):
    phi = math.radians(lat_deg)
    dr = 1 + 0.033 * math.cos(2 * math.pi * doy / 365)
    delta = 0.409 * math.sin(2 * math.pi * doy / 365 - 1.39)
    x = min(1.0, max(-1.0, -math.tan(phi) * math.tan(delta)))
    ws = math.acos(x)
    ra = (24 * 60 / math.pi) * 0.082 * dr * (ws * math.sin(phi) * math.sin(delta) + math.cos(phi) * math.cos(delta) * math.sin(ws))
    return ra * 0.408


def hargreaves_et0(tmax, tmin, lat_deg, doy):
    try:
        tx, tn, lat = float(tmax), float(tmin), float(lat_deg)
    except (TypeError, ValueError):
        return None
    if any(math.isnan(v) for v in (tx, tn, lat)) or tx < tn or abs(lat) > 66:
        return None
    et0 = 0.0023 * ((tx + tn) / 2 + 17.8) * math.sqrt(max(tx - tn, 0)) * extraterrestrial_radiation_mm(lat, doy)
    return et0 if et0 >= 0 else None


def effective_rain(days):
    """days = [(rain_mm, probability_percent), ...] for the next 2 days (expected effective rain)."""
    mm = 0.0
    for amt, pop in days[:2]:
        if amt is None or pop is None or amt < SAFETY["minRainEventMm"]:
            continue
        mm += amt * (min(max(pop, 0), 100) / 100) * SAFETY["rainEffectiveness"]
    return mm


def decide(theta, soil_type, crop_name, stage_name, method_name, et0, rain_eff_mm):
    """Water-balance decision. Returns dict(status, net_mm, gross_mm, ...) or None if parameters unknown.

    Mirrors computeRecommendation() steps 3-6 (without freshness/pump/timing).
    """
    soil, crop, stage, method = resolve_soil(soil_type), resolve_crop(crop_name), resolve_stage(stage_name), resolve_method(method_name)
    if not (soil and crop and stage and method):
        return None
    fc, wp = soil[1]["fc"], soil[1]["wp"]
    root_mm = crop[1]["rootMaxM"] * stage[1]["rootFraction"] * 1000
    taw = (fc - wp) / 100 * root_mm
    raw = crop[1]["mad"] * taw
    depletion = max(0.0, (fc - theta) / 100 * root_mm)
    kc = crop_kc(crop[1], stage[1]["kc"])
    etc = None if et0 is None else et0 * kc
    net, status = 0.0, "not_needed"
    if theta > fc + SAFETY["saturationMarginPct"]:
        status = "saturated"
    elif depletion >= raw:
        if depletion - rain_eff_mm < raw:
            status = "defer_rain"
        else:
            status, net = "irrigate", max(0.0, depletion - rain_eff_mm)
    elif etc is not None and depletion + etc >= raw:
        need = depletion + etc - rain_eff_mm
        if need > 0.2 * raw:
            status, net = "plan_tomorrow", need
    gross = net / method[1]["efficiency"]
    if 0 < gross < SAFETY["minGrossMm"]:
        gross, net, status = 0.0, 0.0, "not_needed"
    gross = min(gross, SAFETY["maxGrossMmPerEvent"])
    return dict(status=status, net_mm=net, gross_mm=gross, depletion_mm=depletion, raw_mm=raw, taw_mm=taw, root_mm=root_mm,
                kc=kc, etc_mm=etc, fc=fc, wp=wp, mad=crop[1]["mad"], efficiency=method[1]["efficiency"])
