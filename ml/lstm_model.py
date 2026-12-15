"""LSTM irrigation-depth model (pure NumPy; no PyTorch/TensorFlow needed, so it trains and serves anywhere).

Time-series handling
  * Samples are built PER FIELD from consecutive DAILY rows only: a window of `seq_len` days ending on the label day
    (today and earlier). Windows that contain a date gap are discarded, so a "sequence" is always real consecutive time.
  * Train / validation / test are split by LABEL DATE (chronological). A validation/test window may use earlier days
    as inputs (that is just history); no future day ever feeds an earlier prediction. Only the order of mini-batches
    INSIDE the training period is shuffled.
  * Scaling statistics are fitted on TRAINING windows only and saved with the model (`lstm_artifacts.json`), so
    prediction applies exactly the same scaling, column order and one-hot encoding as training.
  * Sequence length is chosen from the data (`choose_seq_len`), never fixed at 3 days. When there is not enough history
    the LSTM is skipped and the reason is reported; it is never faked.
"""
from __future__ import annotations
import json
import math
from pathlib import Path
import numpy as np
import pandas as pd
from agronomy import PARAMS, resolve_soil, resolve_crop, resolve_stage, resolve_method

SEQ = ["soil_moisture", "rainfall_24h", "air_temperature", "humidity", "forecast_rain_mm", "et0_mm", "awc_fraction"]
STATIC_NUM = ["kc", "root_depth_mm", "fc_pct", "wp_pct", "mad", "efficiency", "expected_rain_eff_mm"]
CAT_VOCAB = {  # FIXED vocabularies (same order at training and serving)
    "crop": list(PARAMS["crops"]),
    "soil_type": list(PARAMS["soils"]),
    "growth_stage": list(PARAMS["stages"]),
    "irrigation_method": list(PARAMS["irrigationMethods"]),
}
RESOLVERS = {"crop": resolve_crop, "soil_type": resolve_soil, "growth_stage": resolve_stage, "irrigation_method": resolve_method}
STATIC_NAMES = STATIC_NUM + [f"{c}={v}" for c, vs in CAT_VOCAB.items() for v in vs]
MIN_DAYS_PER_FIELD = 45        # fewer consecutive days per field -> LSTM is skipped (not reliable)
MIN_TRAIN_SEQUENCES = 800
TARGET_SCALE = 60.0            # mm; equals the safety cap


def choose_seq_len(days_per_field: int) -> int:
    """Sequence length from the available history: about a tenth of it, bounded to 7..14 days."""
    return int(min(14, max(7, days_per_field // 10)))


def one_hot_static(row) -> np.ndarray:
    """row: mapping with STATIC_NUM and the four categorical columns (names normalised via the agronomy resolvers)."""
    cats = []
    for col, vocab in CAT_VOCAB.items():
        res = RESOLVERS[col](row[col])
        key = res[0] if res else None
        cats.extend(1.0 if v == key else 0.0 for v in vocab)
    return np.array([float(row[c]) for c in STATIC_NUM] + cats, dtype=float)


def make_sequences(df: pd.DataFrame, target: str | None, seq_len: int):
    """Returns X_seq (N,T,F), X_static (N,S), y (N,), label_dates (N,), field_ids (N,). Only gap-free daily windows."""
    d = df.copy()
    d["_date"] = pd.to_datetime(d["timestamp"].astype(str).str[:10])
    d = d.sort_values(["field_id", "_date"]).reset_index(drop=True)
    Xs, Xt, ys, dates, fids = [], [], [], [], []
    for fid, g in d.groupby("field_id", sort=False):
        g = g.drop_duplicates("_date")
        days = g["_date"].to_numpy()
        seq = g[SEQ].to_numpy(dtype=float)
        gaps = np.diff(days).astype("timedelta64[D]").astype(int) if len(g) > 1 else np.array([])
        for i in range(seq_len - 1, len(g)):
            if seq_len > 1 and not np.all(gaps[i - seq_len + 1:i] == 1):
                continue
            window = seq[i - seq_len + 1:i + 1]
            if np.isnan(window).any():
                continue
            Xs.append(window)
            Xt.append(one_hot_static(g.iloc[i]))
            ys.append(float(g[target].iloc[i]) if target else np.nan)
            dates.append(str(g["_date"].iloc[i].date()))
            fids.append(fid)
    if not Xs:
        return np.zeros((0, seq_len, len(SEQ))), np.zeros((0, len(STATIC_NAMES))), np.array([]), np.array([]), np.array([])
    return np.array(Xs), np.array(Xt), np.array(ys), np.array(dates), np.array(fids)


# ----------------------------------------------------------------------------- model
def _sig(x):
    return 1.0 / (1.0 + np.exp(-np.clip(x, -30, 30)))


class NumpyLSTM:
    """LSTM (hidden H) -> concat(last hidden, static features) -> ReLU dense -> 1 output. Adam + back-prop through time."""

    def __init__(self, n_seq: int, n_static: int, hidden: int = 24, dense: int = 32, seed: int = 42):
        r = np.random.default_rng(seed)
        H = hidden
        s = 1.0 / math.sqrt(H)
        self.n_seq, self.n_static, self.H, self.D = n_seq, n_static, H, dense
        self.p = {
            "Wx": r.uniform(-s, s, (n_seq, 4 * H)), "Wh": r.uniform(-s, s, (H, 4 * H)), "b": np.zeros(4 * H),
            "W1": r.normal(0, math.sqrt(2.0 / (H + n_static)), (H + n_static, dense)), "b1": np.zeros(dense),
            "W2": r.normal(0, math.sqrt(1.0 / dense), (dense, 1)), "b2": np.zeros(1),
        }
        self.p["b"][H:2 * H] = 1.0  # forget-gate bias = 1

    def forward(self, X, S, keep=False):
        B, T, _ = X.shape
        H, p = self.H, self.p
        h, c = np.zeros((B, H)), np.zeros((B, H))
        cache = []
        for t in range(T):
            z = X[:, t] @ p["Wx"] + h @ p["Wh"] + p["b"]
            i, f, g, o = _sig(z[:, :H]), _sig(z[:, H:2 * H]), np.tanh(z[:, 2 * H:3 * H]), _sig(z[:, 3 * H:])
            c_new = f * c + i * g
            tc = np.tanh(c_new)
            h_new = o * tc
            if keep:
                cache.append((X[:, t], h, c, i, f, g, o, tc))
            h, c = h_new, c_new
        cat = np.concatenate([h, S], axis=1)
        a1_pre = cat @ p["W1"] + p["b1"]
        a1 = np.maximum(a1_pre, 0)
        y = (a1 @ p["W2"] + p["b2"]).ravel()
        return (y, (cache, cat, a1_pre, a1)) if keep else y

    def loss_and_grads(self, X, S, t):
        p, H = self.p, self.H
        y, (cache, cat, a1_pre, a1) = self.forward(X, S, keep=True)
        B = len(t)
        err = y - t
        loss = float(np.mean(err ** 2))
        dy = (2.0 / B) * err[:, None]
        g = {k: np.zeros_like(v) for k, v in p.items()}
        g["W2"], g["b2"] = a1.T @ dy, dy.sum(0)
        da1 = (dy @ p["W2"].T) * (a1_pre > 0)
        g["W1"], g["b1"] = cat.T @ da1, da1.sum(0)
        dh = (da1 @ p["W1"].T)[:, :H]
        dc = np.zeros_like(dh)
        for (x_t, h_prev, c_prev, i, f, gg, o, tc) in reversed(cache):
            do = dh * tc
            dc = dc + dh * o * (1 - tc ** 2)
            di, df, dg = dc * gg, dc * c_prev, dc * i
            dz = np.concatenate([di * i * (1 - i), df * f * (1 - f), dg * (1 - gg ** 2), do * o * (1 - o)], axis=1)
            g["Wx"] += x_t.T @ dz
            g["Wh"] += h_prev.T @ dz
            g["b"] += dz.sum(0)
            dh = dz @ p["Wh"].T
            dc = dc * f
        return loss, g

    def predict(self, X, S, batch=2048):
        if not len(X):
            return np.array([])
        return np.concatenate([self.forward(X[i:i + batch], S[i:i + batch]) for i in range(0, len(X), batch)])

    def state(self):
        return {k: v.tolist() for k, v in self.p.items()}

    @classmethod
    def from_state(cls, state, n_seq, n_static):
        m = cls(n_seq, n_static, hidden=len(state["Wh"]), dense=len(state["b1"]))
        m.p = {k: np.array(v, dtype=float) for k, v in state.items()}
        return m


class Adam:
    def __init__(self, params, lr=3e-3, b1=0.9, b2=0.999, eps=1e-8):
        self.lr, self.b1, self.b2, self.eps, self.t = lr, b1, b2, eps, 0
        self.m = {k: np.zeros_like(v) for k, v in params.items()}
        self.v = {k: np.zeros_like(v) for k, v in params.items()}

    def step(self, params, grads, clip=5.0):
        norm = math.sqrt(sum(float((g ** 2).sum()) for g in grads.values()))
        scale = clip / norm if norm > clip else 1.0
        self.t += 1
        for k in params:
            g = grads[k] * scale
            self.m[k] = self.b1 * self.m[k] + (1 - self.b1) * g
            self.v[k] = self.b2 * self.v[k] + (1 - self.b2) * g * g
            mh, vh = self.m[k] / (1 - self.b1 ** self.t), self.v[k] / (1 - self.b2 ** self.t)
            params[k] -= self.lr * mh / (np.sqrt(vh) + self.eps)


# ----------------------------------------------------------------------------- scaling (identical in training and serving)
def fit_scaler(Xs_train, Xt_train):
    mu_s = Xs_train.reshape(-1, Xs_train.shape[2]).mean(0)
    sd_s = Xs_train.reshape(-1, Xs_train.shape[2]).std(0)
    mu_t, sd_t = Xt_train.mean(0), Xt_train.std(0)
    sd_s[sd_s < 1e-6] = 1.0
    sd_t[sd_t < 1e-6] = 1.0
    return {"mu_seq": mu_s.tolist(), "sd_seq": sd_s.tolist(), "mu_static": mu_t.tolist(), "sd_static": sd_t.tolist()}


def apply_scaler(sc, Xs, Xt):
    return (Xs - np.array(sc["mu_seq"])) / np.array(sc["sd_seq"]), (Xt - np.array(sc["mu_static"])) / np.array(sc["sd_static"])


# ----------------------------------------------------------------------------- training entry point
def train_lstm(full_df: pd.DataFrame, target: str, bounds, seed: int = 42, max_epochs: int = 30, hidden: int = 24, log=print):
    """bounds = (val_start_date, test_start_date) ISO dates by label day. Returns a dict; never raises for 'not enough data'."""
    dd = full_df.copy()
    dd["_d"] = dd["timestamp"].astype(str).str[:10]
    per_field = dd.groupby("field_id")["_d"].nunique()
    days = int(per_field.min()) if len(per_field) else 0
    info = {"fields": int(len(per_field)), "min_days_per_field": days, "median_days_per_field": int(per_field.median()) if len(per_field) else 0}
    if days < MIN_DAYS_PER_FIELD:
        return dict(status="skipped", reason=f"Not enough history: the shortest field has {days} daily records; the LSTM needs at least "
                                             f"{MIN_DAYS_PER_FIELD} consecutive days per field to build reliable multi-week sequences.", data=info)
    seq_len = choose_seq_len(int(per_field.median()))
    Xs, Xt, y, dates, _ = make_sequences(full_df, target, seq_len)
    a, b = bounds
    tr, va, te = dates < a, (dates >= a) & (dates < b), dates >= b
    info.update(seq_len=seq_len, sequences_total=int(len(y)))
    if tr.sum() < MIN_TRAIN_SEQUENCES or va.sum() < 50 or te.sum() < 50:
        return dict(status="skipped", reason=f"Only {int(tr.sum())}/{int(va.sum())}/{int(te.sum())} train/validation/test sequences of {seq_len} days; "
                                             f"need at least {MIN_TRAIN_SEQUENCES}/50/50.", data=info)
    sc = fit_scaler(Xs[tr], Xt[tr])
    A, S_a = apply_scaler(sc, Xs[tr], Xt[tr])
    B_, S_b = apply_scaler(sc, Xs[va], Xt[va])
    C, S_c = apply_scaler(sc, Xs[te], Xt[te])
    ya, yb = y[tr] / TARGET_SCALE, y[va] / TARGET_SCALE
    net = NumpyLSTM(Xs.shape[2], Xt.shape[1], hidden=hidden, seed=seed)
    opt, rng = Adam(net.p), np.random.default_rng(seed)
    best, best_state, bad, history = 1e9, None, 0, []
    for ep in range(max_epochs):
        order = rng.permutation(len(ya))                      # shuffles mini-batch order INSIDE the training period only
        tl = 0.0
        for i in range(0, len(order), 128):
            j = order[i:i + 128]
            loss, grads = net.loss_and_grads(A[j], S_a[j], ya[j])
            opt.step(net.p, grads)
            tl += loss * len(j)
        v = float(np.mean((net.predict(B_, S_b) - yb) ** 2))
        history.append(dict(epoch=ep + 1, train_mse=round(tl / len(ya), 5), val_mse=round(v, 5)))
        log(f"  LSTM epoch {ep + 1}/{max_epochs} train_mse={tl / len(ya):.4f} val_mse={v:.4f}")
        if v < best - 1e-5:
            best, bad, best_state = v, 0, {k: x.copy() for k, x in net.p.items()}
        else:
            bad += 1
            if bad >= 5:
                break
    net.p = best_state
    clip = lambda z: np.clip(z * TARGET_SCALE, 0, TARGET_SCALE)
    return dict(status="trained", net=net, scaler=sc, seq_len=seq_len, epochs_run=len(history), history=history, hidden=hidden,
                n_train=int(tr.sum()), n_val=int(va.sum()), n_test=int(te.sum()), data=info,
                val_true=y[va], val_pred=clip(net.predict(B_, S_b)), test_true=y[te], test_pred=clip(net.predict(C, S_c)))


# ----------------------------------------------------------------------------- persistence + serving
def save_lstm(out: dict, vdir: Path, seq_medians: dict):
    art = dict(kind="numpy_lstm", seq_features=SEQ, static_features=STATIC_NAMES, cat_vocab=CAT_VOCAB, seq_len=out["seq_len"], hidden=out["hidden"],
               target_scale=TARGET_SCALE, scaler=out["scaler"], weights=out["net"].state(), seq_medians=seq_medians)
    (vdir / "lstm_artifacts.json").write_text(json.dumps(art), encoding="utf-8")


def load_lstm(vdir: Path):
    art = json.loads((vdir / "lstm_artifacts.json").read_text(encoding="utf-8"))
    if art["seq_features"] != SEQ or art["static_features"] != STATIC_NAMES:
        raise RuntimeError("LSTM artifact feature order does not match the current code; retrain the model.")
    return NumpyLSTM.from_state(art["weights"], len(SEQ), len(STATIC_NAMES)), art


def predict_lstm(net, art, seq_rows: pd.DataFrame, static_row) -> float:
    """seq_rows: engineered DAILY rows (oldest -> newest) containing SEQ columns; the last art['seq_len'] rows are used."""
    T = art["seq_len"]
    if len(seq_rows) < T:
        raise ValueError(f"Need {T} consecutive daily rows, got {len(seq_rows)}.")
    X = seq_rows[SEQ].tail(T).to_numpy(dtype=float).copy()
    med = art.get("seq_medians") or {}
    for k, name in enumerate(SEQ):                      # gaps filled with TRAINING medians (same idea as the tree pipeline's imputer)
        col = X[:, k]
        col[np.isnan(col)] = med.get(name, 0.0)
    Xs, Xt = apply_scaler(art["scaler"], X[None], one_hot_static(static_row)[None])
    y = float(net.predict(Xs, Xt)[0]) * art["target_scale"]
    return float(np.clip(y, 0, art["target_scale"]))
