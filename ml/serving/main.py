"""AgriSense model-serving API (FastAPI).  Run from the ml/ folder:  python -m uvicorn serving.main:app --host 127.0.0.1 --port 8000

Security: every route except GET /health needs either
  * header  X-Service-Token  (= ML_SERVICE_TOKEN, used by the Express backend), or
  * header  Authorization: Bearer <farmer JWT>  signed with the SAME JWT_SECRET (same issuer/audience as the backend).
Training/data-management routes accept ONLY the service token (the backend applies its admin check first).
"""
from __future__ import annotations
import json, os, subprocess, sys
from pathlib import Path
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict

ML_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ML_DIR))


def _load_env():
    for p in (ML_DIR.parent / ".env", ML_DIR.parent / "backend" / ".env", ML_DIR / ".env"):
        if p.exists():
            for line in p.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


_load_env()

from serving import predictor  # noqa: E402
from serving.security import service_ok as _service_ok, jwt_ok as _jwt_ok  # noqa: E402

DATA, MODELS, RUNS = ML_DIR / "data", ML_DIR / "models", ML_DIR / "runs"
app = FastAPI(title="AgriSense ML Service", version="2.0.0")
_train = {"proc": None, "log": None}


def require_any(x_service_token: str | None = Header(default=None), authorization: str | None = Header(default=None)):
    if not os.environ.get("ML_SERVICE_TOKEN"):
        raise HTTPException(500, "ML_SERVICE_TOKEN is not configured; the service refuses requests.")
    if not (_service_ok(x_service_token) or _jwt_ok(authorization)):
        raise HTTPException(401, "Not authorised.")


def require_service(x_service_token: str | None = Header(default=None)):
    if not os.environ.get("ML_SERVICE_TOKEN"):
        raise HTTPException(500, "ML_SERVICE_TOKEN is not configured; the service refuses requests.")
    if not _service_ok(x_service_token):
        raise HTTPException(401, "Not authorised.")


class PredictIn(BaseModel):
    model_config = ConfigDict(extra="ignore")
    soilMoisture: float | None = None
    soilTemperature: float | None = None
    airTemperature: float | None = None
    humidity: float | None = None
    rainfall24h: float | None = None
    forecastRainMm: float | None = None
    forecastRainProb: float | None = None
    tmax: float | None = None
    tmin: float | None = None
    latitude: float | None = None
    dayOfYear: int | None = None
    crop: str | None = None
    soilType: str | None = None
    growthStage: str | None = None
    irrigationMethod: str | None = None
    history: list[dict] | None = None      # recent DAILY rows (oldest first) so the LSTM can be used


@app.get("/health")
def health():
    cur = predictor.current_version()
    return {"status": "ok", "service": "AgriSense ML", "modelAvailable": bool(cur), "modelVersion": cur["version"] if cur else None,
            "lstmAvailable": bool(cur and cur.get("lstm")), "trainingRunning": _running()}


@app.post("/predict", dependencies=[Depends(require_any)])
def predict(body: PredictIn):
    try:
        return predictor.predict(body.model_dump())
    except predictor.InputError as e:
        raise HTTPException(422, str(e))
    except predictor.ModelUnavailable as e:
        raise HTTPException(503, str(e))
    except Exception as e:  # inference failure must be visible, never a fake number
        raise HTTPException(500, f"Prediction failed: {type(e).__name__}")


def _registry():
    f = RUNS / "registry.json"
    return json.loads(f.read_text()) if f.exists() else []


@app.get("/model/info", dependencies=[Depends(require_any)])
def model_info():
    cur = predictor.current_version()
    if not cur:
        return {"modelAvailable": False, "message": "No trained model yet.", "registry": _registry()}
    card = json.loads((MODELS / cur["version"] / "model_card.json").read_text())
    return {"modelAvailable": True, "version": cur["version"], "algorithm": card["algorithm"], "bestOverall": card.get("best_overall"), "trainedAt": card["trained_at"],
            "datasetVersion": card["dataset_version"], "datasetIsSynthetic": card["dataset_is_synthetic"], "results": card["results"], "baseline": card["baseline_predict_train_mean"],
            "limitations": card["honest_limitations"], "mlflow": card.get("mlflow"), "lstmAvailable": card.get("lstm_available", False), "lstmSeqLen": card.get("lstm_seq_len"),
            "realData": card.get("real_data"), "featureOrder": card.get("feature_order"), "registry": _registry()}


@app.get("/models", dependencies=[Depends(require_any)])
def models():
    cur = predictor.current_version()
    return {"current": cur["version"] if cur else None, "versions": _registry()}


@app.get("/dataset/status", dependencies=[Depends(require_any)])
def dataset_status():
    meta = DATA / "metadata.json"
    if not meta.exists():
        return {"prepared": False, "message": "Dataset not prepared yet."}
    m = json.loads(meta.read_text())
    try:
        from real_data import load_real
        real = load_real()[1]
    except Exception as e:  # noqa: BLE001
        real = {"found": False, "note": f"Real-readings check failed: {e}"}
    return {"prepared": True, "isSynthetic": True, "realReadings": real,
            **{k: m[k] for k in ("dataset_version", "created_at", "rows", "rows_train", "rows_val", "rows_test", "split", "warning", "numeric_features", "categorical_features", "target", "target_definition", "missing_values", "cleaning", "decision_status_counts")}}


@app.post("/dataset/prepare", dependencies=[Depends(require_service)])
def dataset_prepare():
    if _running():
        raise HTTPException(409, "Training is running; wait for it to finish.")
    try:
        import prepare_dataset
        return {"message": "Dataset prepared.", **{k: v for k, v in prepare_dataset.build(force=True).items() if k in ("dataset_version", "rows", "rows_train", "rows_val", "rows_test")}}
    except Exception as e:
        raise HTTPException(500, f"Dataset preparation failed: {e}")


@app.get("/dataset/download", dependencies=[Depends(require_any)])
def dataset_download():
    f = DATA / "agrisense_irrigation_dataset.csv"
    if not f.exists():
        raise HTTPException(404, "Dataset not prepared.")
    return FileResponse(f, media_type="text/csv", filename=f.name)


def _running():
    p = _train["proc"]
    return p is not None and p.poll() is None


@app.post("/train", dependencies=[Depends(require_service)])
def train(body: dict | None = None):
    body = body or {}
    reasons = []
    if not (DATA / "train.csv").exists():
        reasons.append("The dataset has not been prepared.")
    try:
        import sklearn, pandas  # noqa: F401
    except Exception:
        reasons.append("scikit-learn / pandas are not installed.")
    if _running():
        reasons.append("Training is already running.")
    if reasons:
        raise HTTPException(409, " ".join(reasons))
    RUNS.mkdir(exist_ok=True)
    args = [sys.executable, str(ML_DIR / "train.py"), "--force"]
    if body.get("includeLstm", True) is False:
        args.append("--no-lstm")
    if body.get("includeReal"):
        args.append("--include-real")
    (RUNS / "train_status.json").write_text(json.dumps({"stage": "starting", "percent": 1, "message": "Training process starting"}))
    _train["log"] = open(RUNS / "train.stdout.log", "w")
    _train["proc"] = subprocess.Popen(args, cwd=str(ML_DIR), stdout=_train["log"], stderr=subprocess.STDOUT)
    return {"message": "Training started.", "note": "A new model version is created; earlier versions are kept."}


def _tail(path: Path, n=12):
    try:
        return path.read_text(encoding="utf-8", errors="replace").strip().splitlines()[-n:]
    except OSError:
        return []


@app.get("/train/status", dependencies=[Depends(require_any)])
def train_status():
    f = RUNS / "train_status.json"
    s = json.loads(f.read_text()) if f.exists() else {"stage": "idle", "percent": 0, "message": "No training has been run."}
    p = _train["proc"]
    running = _running()
    if p is not None and not running and p.returncode not in (0, None) and s.get("stage") not in ("done", "failed"):
        s = {"stage": "failed", "percent": s.get("percent", 0), "message": f"Training process stopped unexpectedly (exit code {p.returncode}).",
             "error": "process exited abnormally"}
    if s.get("stage") == "failed":
        s["logTail"] = _tail(RUNS / "train.log") or _tail(RUNS / "train.stdout.log")
    s["running"] = running
    return s


@app.get("/model/report", dependencies=[Depends(require_any)])
def model_report():
    f = MODELS / "latest_report.md"
    if not f.exists():
        raise HTTPException(404, "No evaluation report yet.")
    return FileResponse(f, media_type="text/markdown", filename="agrisense_model_evaluation_report.md")
