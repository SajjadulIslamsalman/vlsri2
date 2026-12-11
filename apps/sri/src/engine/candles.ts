import type { Candle } from "./types.ts";

/** Timeframe label (as used by the UI) -> seconds. */
export const TF_SECONDS: Record<string, number> = {
  "1m": 60,
  "5m": 300,
  "10m": 600,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "2h": 7200,
  "3h": 10800,
  "4h": 14400,
  "6h": 21600,
  "12h": 43200,
  Daily: 86400,
  Weekly: 604800,
};

export function intervalSeconds(tf: string): number | null {
  return Object.prototype.hasOwnProperty.call(TF_SECONDS, tf) ? TF_SECONDS[tf] : null;
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/**
 * Clean raw candles coming from any feed:
 *  - drops rows with missing / non-finite / non-positive prices
 *  - repairs tiny OHLC inconsistencies (high < max(open, close) etc.)
 *  - sorts ascending by time and de-duplicates by time (the LAST row wins,
 *    so a refreshed bar replaces a stale copy of itself)
 * Never mutates its input.
 */
export function normalizeCandles(raw: ReadonlyArray<Partial<Candle> | null | undefined>): Candle[] {
  const rows: Candle[] = [];
  for (const r of raw) {
    if (!r) continue;
    const { time, open, high, low, close } = r;
    if (!isNum(time) || !isNum(open) || !isNum(high) || !isNum(low) || !isNum(close)) continue;
    if (open <= 0 || high <= 0 || low <= 0 || close <= 0) continue;
    const c: Candle = {
      time,
      open,
      close,
      high: Math.max(high, low, open, close),
      low: Math.min(high, low, open, close),
    };
    if (isNum(r.volume)) c.volume = r.volume;
    rows.push(c);
  }
  rows.sort((a, b) => a.time - b.time);
  const out: Candle[] = [];
  for (const c of rows) {
    if (out.length > 0 && out[out.length - 1].time === c.time) out[out.length - 1] = c;
    else out.push(c);
  }
  return out;
}

/** A candle is closed once its whole interval is in the past. */
export function isClosed(c: Candle, intervalSec: number, nowSec: number): boolean {
  return c.time + intervalSec <= nowSec;
}

/** Drop the trailing candle(s) that are still forming. Input must be sorted ascending. */
export function closedOnly(candles: Candle[], intervalSec: number, nowSec: number): Candle[] {
  let end = candles.length;
  while (end > 0 && !isClosed(candles[end - 1], intervalSec, nowSec)) end--;
  return end === candles.length ? candles : candles.slice(0, end);
}

/**
 * Aggregate finer candles into a coarser timeframe (e.g. 1h -> 4h).
 * `originOffsetSec` shifts the bucket boundaries (broker sessions are often not UTC-aligned).
 * Input must be sorted ascending. The last bucket may still be forming — callers
 * must run `closedOnly` afterwards.
 */
export function resample(candles: Candle[], targetSec: number, originOffsetSec = 0): Candle[] {
  const out: Candle[] = [];
  let cur: Candle | null = null;
  let curBucket = Number.NaN;
  for (const c of candles) {
    const bucket = Math.floor((c.time - originOffsetSec) / targetSec) * targetSec + originOffsetSec;
    if (cur !== null && bucket === curBucket) {
      cur.high = Math.max(cur.high, c.high);
      cur.low = Math.min(cur.low, c.low);
      cur.close = c.close;
      if (c.volume !== undefined) cur.volume = (cur.volume ?? 0) + c.volume;
    } else {
      if (cur !== null) out.push(cur);
      cur = { time: bucket, open: c.open, high: c.high, low: c.low, close: c.close };
      if (c.volume !== undefined) cur.volume = c.volume;
      curBucket = bucket;
    }
  }
  if (cur !== null) out.push(cur);
  return out;
}
