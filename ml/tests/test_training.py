"""Training / LSTM / real-data / status-persistence tests. Run: python -m unittest discover -s tests -t ."""
import json, math, shutil, sys, tempfile, unittest
from pathlib import Path
import numpy as np, pandas as pd
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import lstm_model as L
import train as T
from features import FEATURES, TARGET

DATA = Path(__file__).resolve().parent.parent / "data"


def tiny_frame(n_fields=3, days=60, start="2025-01-01"):
    """Small engineered daily frame (from the real dataset's first fields) with consecutive days."""
    full = pd.read_csv(DATA / "agrisense_irrigation_dataset.csv")
    ids = sorted(full.field_id.unique())[:n_fields]
    out = full[full.field_id.isin(ids)].copy()
    out["_d"] = out.timestamp.str[:10]
    return out[out._d < (pd.Timestamp(start) + pd.Timedelta(days=days)).strftime("%Y-%m-%d")].drop(columns="_d")


class LstmMath(unittest.TestCase):
    def test_gradients_match_numerical(self):
        r = np.random.default_rng(0)
        net = L.NumpyLSTM(7, 5, hidden=6, dense=4, seed=1)
        X, S, t = r.normal(size=(5, 4, 7)), r.normal(size=(5, 5)), r.normal(size=5)
        _, g = net.loss_and_grads(X, S, t)
        for k in net.p:
            for n, i in enumerate(np.ndindex(*net.p[k].shape)):
                if n > 4:
                    break
                old = net.p[k][i]; e = 1e-6
                net.p[k][i] = old + e; lp, _ = net.loss_and_grads(X, S, t)
                net.p[k][i] = old - e; lm, _ = net.loss_and_grads(X, S, t); net.p[k][i] = old
                num = (lp - lm) / (2 * e)
                self.assertLess(abs(num - g[k][i]) / (abs(num) + abs(g[k][i]) + 1e-9), 1e-4, f"{k}{i}")

    def test_seq_len_is_data_driven_not_three(self):
        self.assertEqual(L.choose_seq_len(30), 7); self.assertEqual(L.choose_seq_len(100), 10); self.assertEqual(L.choose_seq_len(400), 14)
        self.assertGreaterEqual(L.choose_seq_len(1), 7)


class Sequences(unittest.TestCase):
    def test_windows_are_consecutive_days_and_gaps_dropped(self):
        d = tiny_frame(1, 40)
        d = d.drop(d.index[20])                                       # remove one day -> a gap
        Xs, Xt, y, dates, _ = L.make_sequences(d, TARGET, 7)
        full_n = len(tiny_frame(1, 40)) - 6
        self.assertLess(len(y), full_n)                                # windows across the gap were removed
        self.assertEqual(Xs.shape[1], 7)
        self.assertTrue(np.isfinite(Xs).all() and Xt.shape[1] == len(L.STATIC_NAMES))

    def test_window_uses_only_past_and_label_day(self):
        d = tiny_frame(1, 30)
        Xs, _, y, dates, _ = L.make_sequences(d, TARGET, 7)
        row = d[d.timestamp.str[:10] == dates[3]].iloc[0]
        self.assertAlmostEqual(Xs[3][-1][0], row.soil_moisture)       # last step is the label day, nothing after it
        self.assertAlmostEqual(y[3], row[TARGET])

    def test_scaler_fit_on_train_only(self):
        a, b = np.random.default_rng(1).normal(0, 1, (50, 7, 7)), np.random.default_rng(2).normal(100, 1, (20, 7, 7))
        sc = L.fit_scaler(a, np.zeros((50, 3)))
        self.assertLess(abs(np.array(sc["mu_seq"])).max(), 0.3)       # unaffected by the far-away "future" data
        self.assertGreater(L.apply_scaler(sc, b, np.zeros((20, 3)))[0].mean(), 50)

    def test_lstm_skipped_with_clear_reason_when_history_is_three_days(self):
        out = L.train_lstm(tiny_frame(3, 3), TARGET, ("2025-01-02", "2025-01-03"), log=lambda *_: None)
        self.assertEqual(out["status"], "skipped"); self.assertIn("at least", out["reason"])


class EndToEnd(unittest.TestCase):
    """Real quick training run (RF + GB + LSTM) in a temp folder, then load + predict + parity with the saved artifacts."""
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp())
        cls.old = (T.MODELS, T.RUNS, T.DATA)
        T.MODELS, T.RUNS = cls.tmp / "models", cls.tmp / "runs"
        T.MODELS.mkdir()
        cls.card = T.main(use_lstm=True, force=True, quick=True)

    @classmethod
    def tearDownClass(cls):
        T.MODELS, T.RUNS, T.DATA = cls.old
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_all_three_models_trained_and_evaluated(self):
        r = self.card["results"]
        for k in ("random_forest", "gradient_boosting", "lstm"):
            self.assertEqual(r[k]["status"], "trained", k)
            for split in ("val", "test"):
                for m in ("mae_mm", "rmse_mm", "r2"):
                    self.assertTrue(math.isfinite(r[k][split][m]), f"{k} {split} {m}")
        self.assertGreaterEqual(r["lstm"]["seq_len"], 7)
        self.assertLess(r["gradient_boosting"]["val"]["rmse_mm"], self.card["baseline_predict_train_mean"]["val"]["rmse_mm"])

    def test_artifacts_versioned_and_status_persisted(self):
        vdir = T.MODELS / self.card["version"]
        for f in ("model.joblib", "random_forest.joblib", "gradient_boosting.joblib", "preprocessor.joblib", "lstm_artifacts.json", "model_card.json", "preprocessing_config.json", "EVALUATION_REPORT.md"):
            self.assertTrue((vdir / f).exists(), f)
        st = json.loads((T.RUNS / "train_status.json").read_text())
        self.assertEqual(st["stage"], "done"); self.assertEqual(st["version"], self.card["version"])
        self.assertTrue((T.RUNS / "registry.json").exists() and (T.RUNS / "train_runs.jsonl").exists() and (T.RUNS / "train.log").stat().st_size > 0)
        self.assertEqual(self.card["feature_order"], FEATURES)

    def test_lstm_save_load_roundtrip_gives_identical_predictions(self):
        vdir = T.MODELS / self.card["version"]
        net, art = L.load_lstm(vdir)
        d = tiny_frame(1, 40)
        Xs, Xt, y, dates, _ = L.make_sequences(d, TARGET, art["seq_len"])
        rows = d.sort_values("timestamp").iloc[:art["seq_len"]]
        a = L.predict_lstm(net, art, rows, rows.iloc[-1])
        net2, art2 = L.load_lstm(vdir)
        self.assertEqual(a, L.predict_lstm(net2, art2, rows, rows.iloc[-1]))
        self.assertTrue(0 <= a <= 60)
        # batch path (training scaling) equals single-window path (serving scaling)
        sc_x, sc_t = L.apply_scaler(art["scaler"], Xs[:1], Xt[:1])
        self.assertAlmostEqual(float(net.predict(sc_x, sc_t)[0]) * 60, L.predict_lstm(net, art, d.sort_values("timestamp").iloc[:art["seq_len"]], d.sort_values("timestamp").iloc[art["seq_len"] - 1]), places=6)

    def test_serving_loads_actual_trained_model_and_rejects_feature_mismatch(self):
        from serving import predictor as P
        old = P.MODELS; P.MODELS = T.MODELS; P._cache.update(version=None, bundle=None)
        try:
            body = dict(soilMoisture=14, airTemperature=33, humidity=50, rainfall24h=0, forecastRainMm=0, forecastRainProb=0, tmax=35, tmin=23, latitude=17.4, dayOfYear=100,
                        crop="cotton", soilType="loam", growthStage="mid", irrigationMethod="drip")
            out = P.predict(body)
            self.assertEqual(out["modelVersion"], self.card["version"]); self.assertGreater(out["predictedGrossMm"], 5)   # dry loam under cotton needs water
            self.assertEqual(set(out["predictions"]), {"random_forest", "gradient_boosting"})
            card_p = T.MODELS / self.card["version"] / "model_card.json"
            c = json.loads(card_p.read_text()); c["feature_order"] = list(reversed(c["feature_order"])); card_p.write_text(json.dumps(c))
            P._cache.update(version=None, bundle=None)
            with self.assertRaises(P.ModelUnavailable):
                P.predict(body)
        finally:
            P.MODELS = old; P._cache.update(version=None, bundle=None)


class RealData(unittest.TestCase):
    def test_missing_and_bad_exports_handled(self):
        from real_data import load_real
        df, rep = load_real(Path("/nonexistent.csv")); self.assertIsNone(df); self.assertFalse(rep["found"])
        p = Path(tempfile.mkdtemp()) / "x.csv"; p.write_text("a,b\n1,2\n")
        df, rep = load_real(p); self.assertIsNone(df); self.assertIn("missing columns", rep["note"])

    def test_valid_export_is_daily_aggregated_labelled_and_flagged(self):
        from real_data import load_real
        rows = []
        for h in range(6):                                           # 6 readings on one day -> 1 daily row
            rows.append(dict(field_id="F1", timestamp=f"2026-11-01T0{h}:00:00Z", latitude=17.4, crop="cotton", soil_type="loam", growth_stage="mid", irrigation_method="drip",
                             soil_moisture=14 + h * 0.1, soil_temperature=25, air_temperature=31, humidity=50, rainfall_24h=0, forecast_rain_mm=0, forecast_rain_prob=0, tmax=35, tmin=23))
        rows.append({**rows[0], "timestamp": "2026-11-02T06:00:00Z", "soil_moisture": 140})   # invalid -> dropped
        p = Path(tempfile.mkdtemp()) / "r.csv"; pd.DataFrame(rows).to_csv(p, index=False)
        df, rep = load_real(p)
        self.assertEqual(len(df), 1); self.assertEqual(rep["dropped"]["invalid_moisture_or_time"], 1)
        self.assertEqual(df.data_source.iloc[0], "real_readings_engine_labelled"); self.assertFalse(rep["usable_for_training"])
        self.assertGreater(df[TARGET].iloc[0], 0)


class FailureIsVisible(unittest.TestCase):
    def test_missing_dataset_writes_failed_status(self):
        old = (T.DATA, T.RUNS, T.MODELS); tmp = Path(tempfile.mkdtemp())
        T.DATA, T.RUNS, T.MODELS = tmp / "none", tmp / "runs", tmp / "models"
        try:
            with self.assertRaises(SystemExit):
                T.main(use_lstm=False, force=True, quick=True)
            st = json.loads((T.RUNS / "train_status.json").read_text())
            self.assertEqual(st["stage"], "failed"); self.assertIn("Dataset", st["message"])
        finally:
            T.DATA, T.RUNS, T.MODELS = old


if __name__ == "__main__":
    unittest.main()
