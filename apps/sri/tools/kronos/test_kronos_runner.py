import unittest

import pandas as pd

import evaluate as ev
import kronos_runner as kr

T0 = 1_780_000_000


def candles(n, step=3600, start=2350.0, volume=None):
    out = []
    for i in range(n):
        o = start + i * 0.5
        out.append({"time": T0 + i * step, "open": o, "high": o + 1.0, "low": o - 1.0, "close": o + 0.4, **({"volume": volume} if volume is not None else {})})
    return out


class FrameTests(unittest.TestCase):
    def test_last_lookback_candles_in_order_with_utc_naive_timestamps(self):
        df, ts = kr.candles_to_frame(candles(100), 40)
        self.assertEqual(len(df), 40)
        self.assertEqual(list(df.columns), ["open", "high", "low", "close"])
        self.assertEqual(df["open"].iloc[-1], 2350.0 + 99 * 0.5)
        self.assertEqual(ts.iloc[-1], pd.Timestamp(T0 + 99 * 3600, unit="s"))
        self.assertIsNone(ts.iloc[0].tzinfo)
        self.assertTrue(ts.is_monotonic_increasing)

    def test_volume_is_added_only_when_the_feed_has_some(self):
        self.assertNotIn("volume", kr.candles_to_frame(candles(60), 40)[0].columns)
        self.assertNotIn("volume", kr.candles_to_frame(candles(60, volume=0), 40)[0].columns)
        self.assertIn("volume", kr.candles_to_frame(candles(60, volume=120), 40)[0].columns)

    def test_too_few_candles_is_an_error_not_a_guess(self):
        with self.assertRaises(ValueError):
            kr.candles_to_frame(candles(20), 40)

    def test_future_timestamps_continue_after_the_last_candle(self):
        ts = kr.future_timestamps(T0, 900, 4)
        self.assertEqual(list(ts), [pd.Timestamp(T0 + 900 * k, unit="s") for k in range(1, 5)])

    def test_predicted_frame_becomes_valid_ohlc_rows(self):
        pred = pd.DataFrame({"open": [10.0, 11.0], "high": [10.2, 10.5], "low": [9.5, 11.5], "close": [11.0, 12.0]})
        path = kr.frame_to_path(pred)
        for o, h, l, c in path:
            self.assertGreaterEqual(h, max(o, c))
            self.assertLessEqual(l, min(o, c))
        self.assertEqual(path[0], [10.0, 11.0, 9.5, 11.0])  # high widened to the close
        self.assertEqual(path[1], [11.0, 12.0, 11.0, 12.0])  # high and low widened around open/close


class SamplingTests(unittest.TestCase):
    def test_one_batched_call_gives_one_path_per_sample_with_the_right_shapes(self):
        seen = {}

        def fake_predict_batch(**kw):
            seen.update(kw)
            n, p = len(kw["df_list"]), kw["pred_len"]
            return [pd.DataFrame({"open": [100.0] * p, "high": [101.0] * p, "low": [99.0] * p, "close": [100.0 + i] * p}) for i in range(n)]

        paths = kr.sample_paths(fake_predict_batch, candles(80), 3600, 6, 5, 64)
        self.assertEqual(len(paths), 5)
        self.assertTrue(all(len(p) == 6 for p in paths))
        self.assertTrue(all(len(x) == 4 for p in paths for x in p))
        self.assertEqual(seen["pred_len"], 6)
        self.assertEqual(len(seen["df_list"]), 5)
        self.assertEqual(len(seen["df_list"][0]), 64)
        self.assertEqual(seen["y_timestamp_list"][0].iloc[0], pd.Timestamp(T0 + 79 * 3600 + 3600, unit="s"))

    def test_models_table_matches_the_published_contexts(self):
        self.assertEqual(kr.MODELS["Kronos-mini"]["max_context"], 2048)
        self.assertEqual(kr.MODELS["Kronos-small"]["max_context"], 512)
        self.assertEqual(kr.MODELS["Kronos-base"]["max_context"], 512)
        self.assertEqual(kr.TF_SECONDS["1h"], 3600)


class EvaluateTests(unittest.TestCase):
    def c(self, h, l):
        return {"high": h, "low": l, "close": (h + l) / 2}

    def test_race_target_first_is_positive_R_stop_first_is_minus_one(self):
        self.assertEqual(ev.race([self.c(101, 99.5), self.c(104, 100)], 100, True, 99, 103), 3.0)
        self.assertEqual(ev.race([self.c(100.5, 98.5)], 100, True, 99, 103), -1.0)
        self.assertEqual(ev.race([self.c(101, 99.5)], 100, True, 99, 103), 0.0)

    def test_a_candle_touching_both_counts_as_a_stop(self):
        self.assertEqual(ev.race([self.c(104, 98)], 100, True, 99, 103), -1.0)
        self.assertEqual(ev.race([self.c(102, 96)], 100, False, 101, 97), -1.0)  # sell: high 102 reaches the stop 101 although low 96 reaches the target

    def test_sell_mirrors_buy(self):
        self.assertEqual(ev.race([self.c(100.5, 96)], 100, False, 101, 97), 3.0)

    def test_summary_counts_only_decided_trades_for_the_win_rate(self):
        s = ev.summarize("x", [2.0, -1.0, 0.0, -1.0])
        self.assertEqual((s["trades"], s["decided"], s["win_rate"]), (4, 3, 0.333))
        self.assertEqual(s["avg_R"], 0.0)
        self.assertIsNone(ev.summarize("empty", [])["win_rate"])

    def test_atr_is_the_mean_true_range(self):
        cs = [{"high": 11, "low": 9, "close": 10}] + [{"high": 12, "low": 10, "close": 11}] * 3
        self.assertAlmostEqual(ev.atr(cs, 3), 2.0)


if __name__ == "__main__":
    unittest.main()


class StaticPublishTests(unittest.TestCase):
    """The server-free path: candles from files, forecasts to a static JSON file."""

    def test_candle_files_written_by_the_exporter_are_read_back(self):
        import json
        import os
        import tempfile

        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "XAUUSD_1h.json"), "w", encoding="utf-8") as f:
                json.dump({"candles": candles(50), "intervalSec": 3600, "source": "yahoo"}, f)
            data = kr.load_candles_file(d, "XAUUSD", "1h")
            self.assertEqual(len(data["candles"]), 50)
            self.assertEqual(data["intervalSec"], 3600)

    def test_missing_empty_or_odd_names_are_errors_not_guesses(self):
        import json
        import os
        import tempfile

        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(FileNotFoundError):
                kr.load_candles_file(d, "XAUUSD", "1h")
            with open(os.path.join(d, "EURUSD_1h.json"), "w", encoding="utf-8") as f:
                json.dump({"candles": []}, f)
            with self.assertRaises(ValueError):
                kr.load_candles_file(d, "EURUSD", "1h")
            for bad_asset, bad_tf in [("../x", "1h"), ("XAUUSD", "../1h"), ("XAU USD", "1h"), ("", "1h")]:
                with self.assertRaises(ValueError):
                    kr.load_candles_file(d, bad_asset, bad_tf)

    def test_published_file_carries_the_computed_at_time_and_is_written_whole(self):
        import json
        import os
        import tempfile

        import publish

        fc = [{"asset": "XAUUSD", "tf": "1h", "intervalSec": 3600, "asOfSec": T0, "predLen": 4, "model": "Kronos-small", "paths": [[[1, 2, 0.5, 1.5]] * 4]}]
        payload = publish.build_payload(fc, 1_780_000_123_456)
        self.assertEqual(payload["generatedAtMs"], 1_780_000_123_456)
        self.assertEqual(payload["forecasts"], fc)
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "forecasts.json")
            size = publish.write_payload(path, payload)
            self.assertGreater(size, 50)
            with open(path, encoding="utf-8") as f:
                self.assertEqual(json.load(f), payload)
            self.assertFalse(os.path.exists(path + ".tmp"), "no half-written leftovers")
