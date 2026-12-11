import type { Candle } from "./types.ts";

/**
 * All indicator functions return an array aligned 1:1 with the input.
 * Warm-up positions are NaN. Every value at index i depends ONLY on inputs <= i
 * (causal), which is what makes the engine non-repainting.
 */

export function sma(values: number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(Number.NaN);
  if (period <= 0 || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** EMA seeded with the SMA of the first `period` values. */
export function ema(values: number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(Number.NaN);
  if (period <= 0 || values.length < period) return out;
  const k = 2 / (period + 1);
  let seed = 0;
  for (let i = 0; i < period; i++) seed += values[i];
  let prev = seed / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = prev + k * (values[i] - prev);
    out[i] = prev;
  }
  return out;
}

/** Wilder's RSI. First value at index `period`. avgLoss = 0 -> 100 (50 if flat). */
export function rsi(closes: number[], period = 14): number[] {
  const n = closes.length;
  const out = new Array<number>(n).fill(Number.NaN);
  if (period <= 0 || n <= period) return out;
  const toRsi = (g: number, l: number): number => {
    if (l === 0) return g === 0 ? 50 : 100;
    return 100 - 100 / (1 + g / l);
  };
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  out[period] = toRsi(avgGain, avgLoss);
  for (let i = period + 1; i < n; i++) {
    const d = closes[i] - closes[i - 1];
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = toRsi(avgGain, avgLoss);
  }
  return out;
}

/** True range. TR[0] = high - low. */
export function trueRange(candles: Candle[]): number[] {
  const out = new Array<number>(candles.length);
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (i === 0) {
      out[i] = c.high - c.low;
    } else {
      const pc = candles[i - 1].close;
      out[i] = Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
    }
  }
  return out;
}

/** Wilder's ATR. First value (index period-1) is the SMA of the first `period` true ranges. */
export function atr(candles: Candle[], period = 14): number[] {
  const n = candles.length;
  const out = new Array<number>(n).fill(Number.NaN);
  if (period <= 0 || n < period) return out;
  const tr = trueRange(candles);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += tr[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < n; i++) {
    prev = (prev * (period - 1) + tr[i]) / period;
    out[i] = prev;
  }
  return out;
}

/**
 * Kaufman efficiency ratio over the last `period` closes: |net move| / total path travelled, 0..1.
 * ~1 = a straight line (trend), ~0 = back and forth (chop). null when there is not enough data or the price never moved.
 */
export function efficiencyRatio(closes: number[], period = 20): number | null {
  const n = closes.length;
  if (!(period >= 2) || n < period + 1) return null;
  let path = 0;
  for (let i = n - period; i < n; i++) path += Math.abs(closes[i] - closes[i - 1]);
  if (!(path > 0)) return null;
  return Math.abs(closes[n - 1] - closes[n - 1 - period]) / path;
}
