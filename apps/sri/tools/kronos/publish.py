"""
Computes Kronos forecasts for the app's assets and publishes them. Two ways out (use either or both):

  --out forecasts.json   writes a static JSON file. The workflow puts it on the `kronos-data` branch and the phone app downloads it
                         directly: NO server needed. (This is how the server-free app gets forecasts.)
  --server URL --token T posts it to the app's server (POST /api/kronos/ingest), as before (the website's forecast panel).

Candles come from --candles-dir (files written by tools/kronos/export-candles.ts, no server needed) or from --server's /api/ohlc.

  node tools/kronos/export-candles.ts --assets XAUUSD,BTCUSD --tfs 1h,4h --out candles
  python tools/kronos/publish.py --candles-dir candles --out forecasts.json --kronos-dir ./Kronos --assets XAUUSD,BTCUSD --tfs 1h,4h

Run by .github/workflows/kronos-forecast.yml. Prints the time every step takes, so the first run tells you what is affordable.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from typing import Any, Dict, List

from kronos_runner import MODELS, TF_SECONDS, fetch_candles, http_json, load_candles_file, load_predictor, sample_paths


def build_payload(forecasts: List[Dict[str, Any]], now_ms: int) -> Dict[str, Any]:
    """The published file: the forecasts plus the time they were computed (the app shows how old they are from it)."""
    return {"generatedAtMs": int(now_ms), "forecasts": forecasts}


def write_payload(path: str, payload: Dict[str, Any]) -> int:
    """Writes the file in one step (never a half-written file). Returns its size in bytes."""
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))
    os.replace(tmp, path)
    return os.path.getsize(path)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--server", default="", help="the app's server (needed for --token posting, or for candles when --candles-dir is not given)")
    ap.add_argument("--token", default="", help="KRONOS_INGEST_TOKEN of that server")
    ap.add_argument("--candles-dir", default="", help="folder written by tools/kronos/export-candles.ts (no server needed)")
    ap.add_argument("--out", default="", help="write the forecasts to this JSON file (the server-free app downloads it)")
    ap.add_argument("--kronos-dir", required=True)
    ap.add_argument("--model", default="Kronos-small", choices=sorted(MODELS))
    ap.add_argument("--assets", default="XAUUSD,BTCUSD,EURUSD")
    ap.add_argument("--tfs", default="1h,4h")
    ap.add_argument("--samples", type=int, default=8)
    ap.add_argument("--pred-len", type=int, default=24)
    ap.add_argument("--lookback", type=int, default=400)
    ap.add_argument("--dry-run", action="store_true", help="compute and print, but do not write or post")
    a = ap.parse_args()

    post = bool(a.server and a.token and a.token != "none")
    if not a.dry_run and not a.out and not post:
        ap.error("give --out FILE and/or --server URL with --token (or --dry-run)")
    if not a.candles_dir and not a.server:
        ap.error("give --candles-dir (no server needed) or --server (candles from its /api/ohlc)")

    t0 = time.time()
    predict_batch, max_ctx = load_predictor(a.model, a.kronos_dir)
    lookback = min(a.lookback, max_ctx)
    print(f"model {a.model} loaded in {time.time() - t0:.1f}s (lookback {lookback}, {a.samples} samples, {a.pred_len} steps)", flush=True)

    forecasts = []
    for asset in [s.strip() for s in a.assets.split(",") if s.strip()]:
        for tf in [s.strip() for s in a.tfs.split(",") if s.strip()]:
            t1 = time.time()
            try:
                if a.candles_dir:
                    data = load_candles_file(a.candles_dir, asset, tf)
                else:
                    data = fetch_candles(a.server, asset, tf, limit=max(lookback + 8, 120))
                candles = data["candles"]
                interval = int(data.get("intervalSec") or TF_SECONDS[tf])
                paths = sample_paths(predict_batch, candles, interval, a.pred_len, a.samples, lookback)
                forecasts.append({"asset": asset, "tf": tf, "intervalSec": interval, "asOfSec": int(candles[-1]["time"]), "predLen": a.pred_len, "model": a.model, "paths": paths})
                print(f"  {asset} {tf}: {len(paths)} paths in {time.time() - t1:.1f}s", flush=True)
            except Exception as e:  # one failing asset must not stop the others
                print(f"  {asset} {tf}: SKIPPED ({e})", flush=True)

    if not forecasts:
        print("no forecasts were produced", file=sys.stderr)
        return 1
    if a.dry_run:
        print(f"dry run: {len(forecasts)} forecasts not published")
        return 0

    ok = False
    if a.out:
        size = write_payload(a.out, build_payload(forecasts, int(time.time() * 1000)))
        print(f"wrote {a.out}: {len(forecasts)} forecasts, {size / 1024:.1f} KB", flush=True)
        ok = True
    if post:
        res = http_json(f"{a.server.rstrip('/')}/api/kronos/ingest", method="POST", body={"forecasts": forecasts}, headers={"x-kronos-token": a.token}, timeout=120)
        print(f"posted: accepted {res.get('accepted')}, rejected {res.get('rejected')}", flush=True)
        ok = ok or bool(res.get("accepted"))
    print(f"total {time.time() - t0:.1f}s")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
