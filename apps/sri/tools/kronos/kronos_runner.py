"""
Kronos forecast runner (used by publish.py and evaluate.py).

Kronos (https://github.com/shiyu-coder/Kronos, MIT) is a foundation model for candlesticks: it reads a window of recent
OHLC(V) candles and samples possible FUTURE candles. It is a research model: it gives sampled futures, not certainty.

Everything that does not need the model (turning the app's candles into the frame Kronos wants, building the future
timestamps, reshaping the result) is plain functions, so it is unit-tested without torch (see test_kronos_runner.py).
Only load_predictor() imports torch and the Kronos code.
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.request
from typing import Any, Callable, Dict, List, Sequence

# model name on Hugging Face -> (tokenizer on Hugging Face, context length Kronos was trained with)
MODELS: Dict[str, Dict[str, Any]] = {
    "Kronos-mini": {"hf": "NeoQuasar/Kronos-mini", "tokenizer": "NeoQuasar/Kronos-Tokenizer-2k", "max_context": 2048},
    "Kronos-small": {"hf": "NeoQuasar/Kronos-small", "tokenizer": "NeoQuasar/Kronos-Tokenizer-base", "max_context": 512},
    "Kronos-base": {"hf": "NeoQuasar/Kronos-base", "tokenizer": "NeoQuasar/Kronos-Tokenizer-base", "max_context": 512},
}

TF_SECONDS = {"1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "Daily": 86400}


def http_json(url: str, *, method: str = "GET", body: Any = None, headers: Dict[str, str] | None = None, timeout: int = 60) -> Any:
    """Tiny JSON-over-HTTP helper (standard library only)."""
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json", "User-Agent": "sri-kronos-job", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"{method} {url} -> HTTP {e.code}: {e.read().decode('utf-8', 'replace')[:300]}") from None


def fetch_candles(server: str, asset: str, tf: str, limit: int = 500) -> Dict[str, Any]:
    """Closed candles from the app's own server (the same candles the engine analyses)."""
    return http_json(f"{server.rstrip('/')}/api/ohlc?asset={asset}&tf={tf}&limit={limit}", timeout=90)


def load_candles_file(directory: str, asset: str, tf: str) -> Dict[str, Any]:
    """Closed candles from a file written by tools/kronos/export-candles.ts: the same JSON the server's /api/ohlc returns.
    This is how the forecast job runs with no server at all."""
    if not re.fullmatch(r"[A-Za-z0-9]{1,12}", asset) or not re.fullmatch(r"[A-Za-z0-9]{1,12}", tf):
        raise ValueError(f"not a plain asset/timeframe name: {asset!r} {tf!r}")
    path = os.path.join(directory, f"{asset}_{tf}.json")
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict) or not isinstance(data.get("candles"), list) or not data["candles"]:
        raise ValueError(f"{path} has no candles")
    return data


def candles_to_frame(candles: Sequence[Dict[str, Any]], lookback: int):
    """The last `lookback` closed candles as (DataFrame of open/high/low/close[/volume], Series of UTC timestamps)."""
    import pandas as pd

    rows = list(candles)[-lookback:]
    if len(rows) < 32:
        raise ValueError(f"need at least 32 candles, got {len(rows)}")
    df = pd.DataFrame(
        {
            "open": [float(c["open"]) for c in rows],
            "high": [float(c["high"]) for c in rows],
            "low": [float(c["low"]) for c in rows],
            "close": [float(c["close"]) for c in rows],
        }
    )
    vols = [float(c.get("volume") or 0) for c in rows]
    if any(v > 0 for v in vols):  # volume is optional for Kronos; FX/gold feeds often have none
        df["volume"] = vols
    stamps = pd.to_datetime([int(c["time"]) for c in rows], unit="s")  # UTC wall-clock, tz-naive (what Kronos expects)
    return df, pd.Series(stamps)


def future_timestamps(last_open_sec: int, interval_sec: int, pred_len: int):
    import pandas as pd

    return pd.Series(pd.to_datetime([last_open_sec + interval_sec * (k + 1) for k in range(pred_len)], unit="s"))


def frame_to_path(pred_df) -> List[List[float]]:
    """A predicted frame -> [[o,h,l,c], ...] with a valid OHLC in every row (high/low widened to contain open and close)."""
    out: List[List[float]] = []
    for o, h, l, c in zip(pred_df["open"], pred_df["high"], pred_df["low"], pred_df["close"]):
        o, h, l, c = float(o), float(h), float(l), float(c)
        out.append([round(o, 6), round(max(h, o, c), 6), round(min(l, o, c), 6), round(c, 6)])
    return out


def sample_paths(predict_batch: Callable[..., Any], candles: Sequence[Dict[str, Any]], interval_sec: int, pred_len: int, samples: int, lookback: int) -> List[List[List[float]]]:
    """`samples` independent sampled futures from one window (one batched call; each batch row draws its own sample)."""
    df, x_ts = candles_to_frame(candles, lookback)
    last_open = int(list(candles)[-1]["time"])
    y_ts = future_timestamps(last_open, interval_sec, pred_len)
    frames = predict_batch(df_list=[df] * samples, x_timestamp_list=[x_ts] * samples, y_timestamp_list=[y_ts] * samples, pred_len=pred_len)
    return [frame_to_path(f) for f in frames]


def load_predictor(model_name: str, kronos_dir: str, device: str = "cpu"):
    """Loads Kronos from a checkout of its GitHub repo. Returns a function with predict_batch's keywords."""
    if model_name not in MODELS:
        raise SystemExit(f"unknown model {model_name!r}; choose one of {sorted(MODELS)}")
    sys.path.insert(0, kronos_dir)
    from model import Kronos, KronosPredictor, KronosTokenizer  # type: ignore  # the repo's own package

    spec = MODELS[model_name]
    tokenizer = KronosTokenizer.from_pretrained(spec["tokenizer"])
    model = Kronos.from_pretrained(spec["hf"])
    predictor = KronosPredictor(model, tokenizer, device=device, max_context=spec["max_context"])

    def predict_batch(**kw):
        return predictor.predict_batch(T=1.0, top_p=0.9, sample_count=1, verbose=False, **kw)

    return predict_batch, spec["max_context"]
