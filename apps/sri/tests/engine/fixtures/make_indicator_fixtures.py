#!/usr/bin/env python3
"""
Regenerates indicators.json: reference values for the engine's sma / ema / rsi / atr,
computed with pandas (an implementation independent from src/engine/indicators.ts).

    python3 tests/engine/fixtures/make_indicator_fixtures.py

Conventions being checked (these are the textbook definitions):
  EMA  : seeded with the SMA of the first `period` values, then y = y + 2/(p+1) * (x - y)
  RSI  : Wilder - first average gain/loss = simple mean of the first `period` changes,
         then avg = (avg*(p-1) + x)/p
  ATR  : Wilder - TR[0] = high-low, first ATR (index p-1) = mean of the first p true ranges,
         then ATR = (ATR*(p-1) + TR)/p
"""
import json
import pathlib

import numpy as np
import pandas as pd

rng = np.random.default_rng(20261018)
n = 160
close = 4000 + np.cumsum(rng.normal(0.2, 6, n))
open_ = np.concatenate([[4000.0], close[:-1]]) + rng.normal(0, 1.0, n)
high = np.maximum(open_, close) + rng.uniform(0, 5, n)
low = np.minimum(open_, close) - rng.uniform(0, 5, n)
df = pd.DataFrame({"open": open_, "high": high, "low": low, "close": close})


def sma(s: pd.Series, p: int) -> pd.Series:
    return s.rolling(p).mean()


def seeded_wilder(x: pd.Series, p: int, first_valid: int, alpha: float) -> pd.Series:
    """Series that is NaN before first_valid, equals mean(x[first_valid-p+1 : first_valid+1]) there,
    then follows y_t = (1-alpha) y_{t-1} + alpha x_t  (pandas ewm, adjust=False)."""
    seed = x.iloc[first_valid - p + 1 : first_valid + 1].mean()
    s = pd.Series(np.nan, index=x.index)
    s.iloc[first_valid] = seed
    s.iloc[first_valid + 1 :] = x.iloc[first_valid + 1 :]
    return s.ewm(alpha=alpha, adjust=False, ignore_na=False).mean()


def ema(s: pd.Series, p: int) -> pd.Series:
    return seeded_wilder(s, p, p - 1, 2.0 / (p + 1))


def rsi(s: pd.Series, p: int) -> pd.Series:
    d = s.diff()
    gain = d.clip(lower=0)
    loss = (-d).clip(lower=0)
    # first average uses changes 1..p, i.e. first valid index = p
    ag = seeded_wilder(gain, p, p, 1.0 / p)
    al = seeded_wilder(loss, p, p, 1.0 / p)
    rs = ag / al
    out = 100 - 100 / (1 + rs)
    return out


def atr(d: pd.DataFrame, p: int) -> pd.Series:
    pc = d["close"].shift(1)
    tr = pd.concat([d["high"] - d["low"], (d["high"] - pc).abs(), (d["low"] - pc).abs()], axis=1).max(axis=1)
    tr.iloc[0] = d["high"].iloc[0] - d["low"].iloc[0]
    return seeded_wilder(tr, p, p - 1, 1.0 / p)


def clean(s: pd.Series):
    return [None if not np.isfinite(v) else float(v) for v in s]


out = {
    "candles": [
        {"time": 1_700_000_000 + 3600 * i, "open": float(r.open), "high": float(r.high), "low": float(r.low), "close": float(r.close)}
        for i, r in enumerate(df.itertuples())
    ],
    "sma10": clean(sma(df["close"], 10)),
    "ema10": clean(ema(df["close"], 10)),
    "ema21": clean(ema(df["close"], 21)),
    "rsi14": clean(rsi(df["close"], 14)),
    "rsi5": clean(rsi(df["close"], 5)),
    "atr14": clean(atr(df, 14)),
    "atr7": clean(atr(df, 7)),
}
path = pathlib.Path(__file__).with_name("indicators.json")
path.write_text(json.dumps(out))
print("wrote", path, "bytes", path.stat().st_size)
