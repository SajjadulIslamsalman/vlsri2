"""
Does Kronos add anything? Replays history: at many past points it forecasts the next candles from the candles before that
point and compares with what really happened. Same candles the app's engine sees (written by tools/kronos/export-candles.ts, or fetched from a server).

Reported honestly, with the plain baseline next to it (a coin flip is the thing to beat):
  - direction: how often the forecast's MEDIAN close ends on the right side of the last close
  - race:      a fixed 1-ATR stop / 1.5-ATR target taken in the forecast direction, replayed on what really happened
               (stop first when one candle touches both) -> win-rate and average R, vs the same rules in a random direction

  node tools/kronos/export-candles.ts --assets XAUUSD --tfs 1h --limit 500 --out candles
  python tools/kronos/evaluate.py --candles-dir candles --kronos-dir ./Kronos --assets XAUUSD --tfs 1h
  (or, with a server:  python tools/kronos/evaluate.py --server https://your-app.example --kronos-dir ./Kronos ...)
"""
from __future__ import annotations

import argparse
import json
import random
import statistics
import time
from typing import Any, Dict, List, Sequence

from kronos_runner import MODELS, TF_SECONDS, fetch_candles, load_candles_file, load_predictor, sample_paths


def atr(candles: Sequence[Dict[str, Any]], n: int = 14) -> float:
    trs = []
    for i in range(1, len(candles)):
        h, l, pc = float(candles[i]["high"]), float(candles[i]["low"]), float(candles[i - 1]["close"])
        trs.append(max(h - l, abs(h - pc), abs(l - pc)))
    return statistics.fmean(trs[-n:])


def race(future: Sequence[Dict[str, Any]], entry: float, buy: bool, stop: float, target: float) -> float:
    """+R_target when the target is hit first, -1 when the stop is, 0 when neither inside the horizon. Stop first on a tie."""
    for c in future:
        h, l = float(c["high"]), float(c["low"])
        if (l <= stop) if buy else (h >= stop):
            return -1.0
        if (h >= target) if buy else (l <= target):
            return abs(target - entry) / abs(entry - stop)
    return 0.0


def summarize(name: str, rs: List[float]) -> Dict[str, Any]:
    n = len(rs)
    wins = sum(1 for r in rs if r > 0)
    losses = sum(1 for r in rs if r < 0)
    decided = wins + losses
    return {"name": name, "trades": n, "decided": decided, "win_rate": round(wins / decided, 3) if decided else None, "avg_R": round(statistics.fmean(rs), 3) if n else None}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--server", default="", help="the app's server (only when --candles-dir is not given)")
    ap.add_argument("--candles-dir", default="", help="folder written by tools/kronos/export-candles.ts (no server needed)")
    ap.add_argument("--kronos-dir", required=True)
    ap.add_argument("--model", default="Kronos-small", choices=sorted(MODELS))
    ap.add_argument("--assets", default="XAUUSD")
    ap.add_argument("--tfs", default="1h")
    ap.add_argument("--samples", type=int, default=5)
    ap.add_argument("--pred-len", type=int, default=12)
    ap.add_argument("--lookback", type=int, default=256)
    ap.add_argument("--points", type=int, default=40, help="how many past points to test per asset/timeframe")
    ap.add_argument("--out", default="kronos_report.md")
    a = ap.parse_args()
    if not a.candles_dir and not a.server:
        ap.error("give --candles-dir (no server needed) or --server")

    predict_batch, max_ctx = load_predictor(a.model, a.kronos_dir)
    lookback = min(a.lookback, max_ctx)
    rng = random.Random(7)
    report: List[str] = [f"# Kronos evaluation ({a.model})", "", f"{a.samples} sampled paths, {a.pred_len} steps ahead, lookback {lookback}. Stop 1 ATR / target 1.5 ATR, stop first on a tie, no costs or slippage.", ""]
    raw: List[Dict[str, Any]] = []

    for asset in [s.strip() for s in a.assets.split(",") if s.strip()]:
        for tf in [s.strip() for s in a.tfs.split(",") if s.strip()]:
            data = load_candles_file(a.candles_dir, asset, tf) if a.candles_dir else fetch_candles(a.server, asset, tf, limit=500)
            candles = data["candles"]
            interval = int(data.get("intervalSec") or TF_SECONDS[tf])
            first = lookback
            last = len(candles) - a.pred_len - 1
            if last - first < 5:
                report.append(f"## {asset} {tf}\nNot enough history ({len(candles)} candles) for lookback {lookback} + {a.pred_len} steps.\n")
                continue
            cuts = sorted(rng.sample(range(first, last), min(a.points, last - first)))
            hits = tested = 0
            k_r: List[float] = []
            rnd_r: List[float] = []
            t0 = time.time()
            for cut in cuts:
                window = candles[: cut + 1]
                future = candles[cut + 1 : cut + 1 + a.pred_len]
                paths = sample_paths(predict_batch, window, interval, a.pred_len, a.samples, lookback)
                finals = sorted(p[-1][3] for p in paths)
                median_final = finals[len(finals) // 2]
                last_close = float(window[-1]["close"])
                actual = float(future[-1]["close"])
                if median_final == last_close or actual == last_close:
                    continue
                tested += 1
                up = median_final > last_close
                hits += int(up == (actual > last_close))
                unit = atr(window)
                for buy, bucket in ((up, k_r), (rng.random() < 0.5, rnd_r)):
                    stop = last_close - unit if buy else last_close + unit
                    target = last_close + 1.5 * unit if buy else last_close - 1.5 * unit
                    bucket.append(race(future, last_close, buy, stop, target))
            acc = hits / tested if tested else float("nan")
            report += [f"## {asset} {tf}", f"{tested} test points in {time.time() - t0:.0f}s.", "", f"- Direction accuracy (median forecast vs actual): **{acc:.1%}** (a coin flip is 50%)", "", "| rule | trades | win-rate (decided) | avg R |", "|---|---|---|---|"]
            for s in (summarize("Kronos direction", k_r), summarize("random direction", rnd_r)):
                report.append(f"| {s['name']} | {s['trades']} | {s['win_rate']} | {s['avg_R']} |")
            report.append("")
            raw.append({"asset": asset, "tf": tf, "tested": tested, "direction_accuracy": acc, "kronos": summarize("kronos", k_r), "random": summarize("random", rnd_r)})
            print(report[-8], flush=True)

    report += ["", "**How to read this:** a result only means something if Kronos beats the random line clearly over many points, on more than one asset. Few test points give wide error bars; do not trust a difference of a few percent.", ""]
    with open(a.out, "w", encoding="utf-8") as f:
        f.write("\n".join(report))
    with open(a.out.replace(".md", ".json"), "w", encoding="utf-8") as f:
        json.dump(raw, f, indent=2)
    print("\n".join(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
