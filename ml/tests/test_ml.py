import math, os, sys, unittest, json
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from serving import predictor
from agronomy import decide, hargreaves_et0
import pandas as pd
from features import FEATURES, TARGET

GOOD = dict(soilMoisture=17, soilTemperature=26, airTemperature=31, humidity=55, rainfall24h=0, forecastRainMm=0, forecastRainProb=5, tmax=34, tmin=22,
            latitude=17.4, dayOfYear=100, crop="Cotton", soilType="Loamy", growthStage="Mid-Season", irrigationMethod="drip")


class Serving(unittest.TestCase):
    def test_prediction_in_valid_range_and_dry_beats_wet(self):
        dry = predictor.predict(GOOD)["predictedGrossMm"]
        wet = predictor.predict({**GOOD, "soilMoisture": 40})["predictedGrossMm"]
        self.assertTrue(0 <= dry <= 60 and 0 <= wet <= 60)
        self.assertGreater(dry, wet)
        self.assertLess(wet, 5)

    def test_invalid_inputs_rejected(self):
        for bad in ({**GOOD, "soilMoisture": 140}, {**GOOD, "soilMoisture": None}, {**GOOD, "crop": "Dragonfruit"}, {**GOOD, "tmax": 10, "tmin": 20},
                    {**GOOD, "tmax": None}, {**GOOD, "humidity": "abc"}, {**GOOD, "soilMoisture": True}, {**GOOD, "latitude": 95}):
            with self.assertRaises(predictor.InputError, msg=str(bad)):
                predictor.predict(bad)

    def test_missing_optional_inputs_are_imputed_not_crashing(self):
        out = predictor.predict({k: v for k, v in GOOD.items() if k not in ("humidity", "soilTemperature", "rainfall24h")})
        self.assertTrue(math.isfinite(out["predictedGrossMm"]))

    def test_unavailable_model(self):
        old = predictor.MODELS; predictor.MODELS = Path("/nonexistent"); predictor._cache.update(version=None)
        try:
            with self.assertRaises(predictor.ModelUnavailable):
                predictor.predict(GOOD)
        finally:
            predictor.MODELS = old

    def test_serving_features_equal_training_features(self):
        # the exact columns the pipeline was trained on must be produced at serving time
        X = predictor.to_frame(predictor.validate(GOOD))
        self.assertEqual(list(X.columns), FEATURES)
        card = json.loads((predictor.MODELS / predictor.current_version()["version"] / "preprocessing_config.json").read_text())
        self.assertEqual(card["features_numeric"] + card["features_categorical"], FEATURES)


class Data(unittest.TestCase):
    def test_split_is_chronological_and_no_leak_columns(self):
        d = Path(__file__).resolve().parent.parent / "data"
        tr, va, te = (pd.read_csv(d / f"{n}.csv") for n in ("train", "val", "test"))
        self.assertLess(tr.timestamp.max(), va.timestamp.min()); self.assertLess(va.timestamp.max(), te.timestamp.min())
        for leak in ("decision_status", TARGET, "field_id", "data_source"):
            self.assertNotIn(leak, FEATURES)
        self.assertLessEqual(tr[TARGET].max(), 60); self.assertGreaterEqual(tr[TARGET].min(), 0)
        self.assertTrue((tr.data_source == "synthetic_simulation").all())
        self.assertEqual(int(tr.isna().sum().sum()), 0)

    def test_et0_and_decision_sanity(self):
        self.assertTrue(3.5 < hargreaves_et0(33, 24, 17.4, 180) < 7)
        r = decide(10, "loam", "cotton", "mid", "drip", 5.0, 0)
        self.assertEqual(r["status"], "irrigate"); self.assertLessEqual(r["gross_mm"], 60)


class Auth(unittest.TestCase):
    def setUp(self):
        os.environ["ML_SERVICE_TOKEN"] = "svc-token-for-tests"; os.environ["JWT_SECRET"] = "x" * 40
        from serving import security
        self.main = type('M', (), {'_service_ok': staticmethod(security.service_ok), '_jwt_ok': staticmethod(security.jwt_ok)})

    def test_service_and_jwt(self):
        import jwt, time
        m = self.main
        self.assertTrue(m._service_ok("svc-token-for-tests")); self.assertFalse(m._service_ok("nope")); self.assertFalse(m._service_ok(None))
        mk = lambda **o: jwt.encode({"sub": "u1", "iss": "agrisense-api", "aud": "agrisense-app", "exp": int(time.time()) + 60, **o}, "x" * 40, algorithm="HS256")
        self.assertTrue(m._jwt_ok("Bearer " + mk()))
        self.assertFalse(m._jwt_ok("Bearer " + mk(exp=int(time.time()) - 5)))
        self.assertFalse(m._jwt_ok("Bearer " + mk(aud="other")))
        self.assertFalse(m._jwt_ok("Bearer " + jwt.encode({"sub": "u1", "iss": "agrisense-api", "aud": "agrisense-app", "exp": int(time.time()) + 60}, "wrong" * 10, algorithm="HS256")))
        self.assertFalse(m._jwt_ok(None))


if __name__ == "__main__":
    unittest.main()
