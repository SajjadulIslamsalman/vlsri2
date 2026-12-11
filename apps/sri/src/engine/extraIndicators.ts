import type { Candle } from "./types.ts";
import { atr, ema, sma, trueRange } from "./indicators.ts";

/** Additional causal indicators for the strategy library. Same convention: aligned 1:1, warm-up = NaN. */
const nan = (n: number) => new Array<number>(n).fill(Number.NaN);
export const ok = (x: number | undefined): x is number => typeof x === "number" && Number.isFinite(x);

export function stdev(values: number[], period: number): number[] {
  const out = nan(values.length);
  for (let i = period - 1; i < values.length; i++) {
    let m = 0;
    for (let j = i - period + 1; j <= i; j++) m += values[j];
    m /= period;
    let v = 0;
    for (let j = i - period + 1; j <= i; j++) v += (values[j] - m) ** 2;
    out[i] = Math.sqrt(v / period);
  }
  return out;
}

export function highest(values: number[], period: number): number[] {
  const out = nan(values.length);
  for (let i = period - 1; i < values.length; i++) { let m = -Infinity; for (let j = i - period + 1; j <= i; j++) m = Math.max(m, values[j]); out[i] = m; }
  return out;
}
export function lowest(values: number[], period: number): number[] {
  const out = nan(values.length);
  for (let i = period - 1; i < values.length; i++) { let m = Infinity; for (let j = i - period + 1; j <= i; j++) m = Math.min(m, values[j]); out[i] = m; }
  return out;
}

export function stochastic(c: Candle[], k = 14, d = 3, smooth = 3) {
  const hh = highest(c.map((x) => x.high), k), ll = lowest(c.map((x) => x.low), k);
  const raw = c.map((x, i) => (ok(hh[i]) && hh[i] > ll[i] ? ((x.close - ll[i]) / (hh[i] - ll[i])) * 100 : Number.NaN));
  const kLine = smaNan(raw, smooth);
  return { k: kLine, d: smaNan(kLine, d) };
}

/** SMA that skips a NaN warm-up prefix. */
export function smaNan(values: number[], period: number): number[] {
  const first = values.findIndex((v) => ok(v));
  const out = nan(values.length);
  if (first < 0) return out;
  const part = sma(values.slice(first), period);
  part.forEach((v, i) => { out[first + i] = v; });
  return out;
}
export function emaNan(values: number[], period: number): number[] {
  const first = values.findIndex((v) => ok(v));
  const out = nan(values.length);
  if (first < 0) return out;
  ema(values.slice(first), period).forEach((v, i) => { out[first + i] = v; });
  return out;
}

export function macd(closes: number[], fast = 12, slow = 26, sig = 9) {
  const f = ema(closes, fast), s = ema(closes, slow);
  const line = closes.map((_, i) => (ok(f[i]) && ok(s[i]) ? f[i] - s[i] : Number.NaN));
  const signal = emaNan(line, sig);
  return { line, signal, hist: line.map((v, i) => (ok(v) && ok(signal[i]) ? v - signal[i] : Number.NaN)) };
}

export function cci(c: Candle[], period = 20): number[] {
  const tp = c.map((x) => (x.high + x.low + x.close) / 3);
  const m = sma(tp, period);
  const out = nan(c.length);
  for (let i = period - 1; i < c.length; i++) {
    let md = 0;
    for (let j = i - period + 1; j <= i; j++) md += Math.abs(tp[j] - m[i]);
    md /= period;
    out[i] = md > 0 ? (tp[i] - m[i]) / (0.015 * md) : 0;
  }
  return out;
}

export function awesome(c: Candle[]): number[] {
  const mid = c.map((x) => (x.high + x.low) / 2);
  const a = sma(mid, 5), b = sma(mid, 34);
  return mid.map((_, i) => (ok(a[i]) && ok(b[i]) ? a[i] - b[i] : Number.NaN));
}

export function demarker(c: Candle[], period = 14): number[] {
  const up = c.map((x, i) => (i === 0 ? 0 : Math.max(0, x.high - c[i - 1].high)));
  const dn = c.map((x, i) => (i === 0 ? 0 : Math.max(0, c[i - 1].low - x.low)));
  const su = sma(up, period), sd = sma(dn, period);
  return c.map((_, i) => (ok(su[i]) && su[i] + sd[i] > 0 ? su[i] / (su[i] + sd[i]) : Number.NaN));
}

export function ultimate(c: Candle[]): number[] {
  const bp = c.map((x, i) => (i === 0 ? 0 : x.close - Math.min(x.low, c[i - 1].close)));
  const tr = trueRange(c);
  const avg = (p: number) => { const a = sma(bp, p), b = sma(tr, p); return c.map((_, i) => (ok(a[i]) && b[i] > 0 && ok(b[i]) ? a[i] / b[i] : Number.NaN)); };
  const a7 = avg(7), a14 = avg(14), a28 = avg(28);
  return c.map((_, i) => (ok(a28[i]) && ok(a14[i]) && ok(a7[i]) ? (100 * (4 * a7[i] + 2 * a14[i] + a28[i])) / 7 : Number.NaN));
}

export function roc(closes: number[], period = 12): number[] {
  return closes.map((x, i) => (i >= period && closes[i - period] !== 0 ? ((x - closes[i - period]) / closes[i - period]) * 100 : Number.NaN));
}

export function rvi(c: Candle[], period = 10) {
  const num = c.map((x, i) => (i < 3 ? Number.NaN : (x.close - x.open + 2 * (c[i - 1].close - c[i - 1].open) + 2 * (c[i - 2].close - c[i - 2].open) + (c[i - 3].close - c[i - 3].open)) / 6));
  const den = c.map((x, i) => (i < 3 ? Number.NaN : (x.high - x.low + 2 * (c[i - 1].high - c[i - 1].low) + 2 * (c[i - 2].high - c[i - 2].low) + (c[i - 3].high - c[i - 3].low)) / 6));
  const n = smaNan(num, period), d = smaNan(den, period);
  const line = c.map((_, i) => (ok(n[i]) && ok(d[i]) && d[i] !== 0 ? n[i] / d[i] : Number.NaN));
  const signal = line.map((_, i) => (i < 3 || ![0, 1, 2, 3].every((k) => ok(line[i - k])) ? Number.NaN : (line[i] + 2 * line[i - 1] + 2 * line[i - 2] + line[i - 3]) / 6));
  return { line, signal };
}

export function williamsR(c: Candle[], period = 14): number[] {
  const hh = highest(c.map((x) => x.high), period), ll = lowest(c.map((x) => x.low), period);
  return c.map((x, i) => (ok(hh[i]) && hh[i] > ll[i] ? ((hh[i] - x.close) / (hh[i] - ll[i])) * -100 : Number.NaN));
}

export function tsi(closes: number[], long = 25, short = 13, sig = 7) {
  const m = closes.map((x, i) => (i === 0 ? Number.NaN : x - closes[i - 1]));
  const am = m.map((x) => (ok(x) ? Math.abs(x) : Number.NaN));
  const d1 = emaNan(emaNan(m, long), short), d2 = emaNan(emaNan(am, long), short);
  const line = closes.map((_, i) => (ok(d1[i]) && ok(d2[i]) && d2[i] !== 0 ? (100 * d1[i]) / d2[i] : Number.NaN));
  return { line, signal: emaNan(line, sig) };
}

export function fisher(c: Candle[], period = 10) {
  const mid = c.map((x) => (x.high + x.low) / 2);
  const hh = highest(mid, period), ll = lowest(mid, period);
  const line = nan(c.length);
  let v = 0, f = 0;
  for (let i = 0; i < c.length; i++) {
    if (!ok(hh[i])) continue;
    const r = hh[i] > ll[i] ? (mid[i] - ll[i]) / (hh[i] - ll[i]) - 0.5 : 0;
    v = Math.max(-0.999, Math.min(0.999, 0.66 * r + 0.67 * v));
    f = 0.5 * Math.log((1 + v) / (1 - v)) + 0.5 * f;
    line[i] = f;
  }
  return { line, signal: line.map((_, i) => (i > 0 ? line[i - 1] : Number.NaN)) };
}

export function bollinger(closes: number[], period = 20, mult = 2) {
  const mid = sma(closes, period), sd = stdev(closes, period);
  return { mid, upper: mid.map((m, i) => m + mult * sd[i]), lower: mid.map((m, i) => m - mult * sd[i]), sd };
}

export function keltner(c: Candle[], period = 20, mult = 1.5) {
  const mid = ema(c.map((x) => x.close), period), a = atr(c, period);
  return { mid, upper: mid.map((m, i) => m + mult * a[i]), lower: mid.map((m, i) => m - mult * a[i]) };
}

export function adx(c: Candle[], period = 14) {
  const n = c.length, tr = trueRange(c);
  const pdm = c.map((x, i) => { if (i === 0) return 0; const up = x.high - c[i - 1].high, dn = c[i - 1].low - x.low; return up > dn && up > 0 ? up : 0; });
  const mdm = c.map((x, i) => { if (i === 0) return 0; const up = x.high - c[i - 1].high, dn = c[i - 1].low - x.low; return dn > up && dn > 0 ? dn : 0; });
  const wilder = (v: number[]) => { const o = nan(n); if (n <= period) return o; let s = 0; for (let i = 1; i <= period; i++) s += v[i]; o[period] = s; for (let i = period + 1; i < n; i++) o[i] = o[i - 1] - o[i - 1] / period + v[i]; return o; };
  const str = wilder(tr), sp = wilder(pdm), sm = wilder(mdm);
  const pdi = c.map((_, i) => (ok(str[i]) && str[i] > 0 ? (100 * sp[i]) / str[i] : Number.NaN));
  const mdi = c.map((_, i) => (ok(str[i]) && str[i] > 0 ? (100 * sm[i]) / str[i] : Number.NaN));
  const dx = c.map((_, i) => (ok(pdi[i]) && pdi[i] + mdi[i] > 0 ? (100 * Math.abs(pdi[i] - mdi[i])) / (pdi[i] + mdi[i]) : Number.NaN));
  return { adx: emaNan(dx, period), pdi, mdi };
}

export function choppiness(c: Candle[], period = 14): number[] {
  const tr = trueRange(c), hh = highest(c.map((x) => x.high), period), ll = lowest(c.map((x) => x.low), period);
  const out = nan(c.length);
  for (let i = period - 1; i < c.length; i++) {
    let s = 0; for (let j = i - period + 1; j <= i; j++) s += tr[j];
    out[i] = hh[i] > ll[i] ? (100 * Math.log10(s / (hh[i] - ll[i]))) / Math.log10(period) : Number.NaN;
  }
  return out;
}

/** SuperTrend: dir +1 up / -1 down per bar. */
export function supertrend(c: Candle[], period = 10, mult = 3) {
  const a = atr(c, period), dir = new Array<number>(c.length).fill(0), line = nan(c.length);
  let fu = 0, fl = 0;
  for (let i = 0; i < c.length; i++) {
    if (!ok(a[i])) continue;
    const hl2 = (c[i].high + c[i].low) / 2, bu = hl2 + mult * a[i], bl = hl2 - mult * a[i];
    if (i === 0 || !ok(line[i - 1]) || dir[i - 1] === 0) { fu = bu; fl = bl; dir[i] = c[i].close >= hl2 ? 1 : -1; }
    else {
      fu = bu < fu || c[i - 1].close > fu ? bu : fu;
      fl = bl > fl || c[i - 1].close < fl ? bl : fl;
      dir[i] = dir[i - 1] === 1 ? (c[i].close < fl ? -1 : 1) : (c[i].close > fu ? 1 : -1);
    }
    line[i] = dir[i] === 1 ? fl : fu;
  }
  return { dir, line };
}

/** Parabolic SAR: dir +1 / -1 per bar. */
export function psar(c: Candle[], step = 0.02, max = 0.2) {
  const n = c.length, dir = new Array<number>(n).fill(0), sar = nan(n);
  if (n < 3) return { dir, sar };
  let up = c[1].close >= c[0].close, af = step, ep = up ? c[0].high : c[0].low, s = up ? c[0].low : c[0].high;
  for (let i = 1; i < n; i++) {
    s = s + af * (ep - s);
    if (up) {
      s = Math.min(s, c[i - 1].low, i > 1 ? c[i - 2].low : c[i - 1].low);
      if (c[i].low < s) { up = false; s = ep; ep = c[i].low; af = step; } else if (c[i].high > ep) { ep = c[i].high; af = Math.min(max, af + step); }
    } else {
      s = Math.max(s, c[i - 1].high, i > 1 ? c[i - 2].high : c[i - 1].high);
      if (c[i].high > s) { up = true; s = ep; ep = c[i].high; af = step; } else if (c[i].low < ep) { ep = c[i].low; af = Math.min(max, af + step); }
    }
    dir[i] = up ? 1 : -1; sar[i] = s;
  }
  return { dir, sar };
}

export function kama(closes: number[], er = 10, fast = 2, slow = 30): number[] {
  const out = nan(closes.length);
  if (closes.length <= er) return out;
  const fs = 2 / (fast + 1), ss = 2 / (slow + 1);
  out[er] = closes[er];
  for (let i = er + 1; i < closes.length; i++) {
    let vol = 0; for (let j = i - er + 1; j <= i; j++) vol += Math.abs(closes[j] - closes[j - 1]);
    const eff = vol > 0 ? Math.abs(closes[i] - closes[i - er]) / vol : 0;
    const sc = (eff * (fs - ss) + ss) ** 2;
    out[i] = out[i - 1] + sc * (closes[i] - out[i - 1]);
  }
  return out;
}

export function wma(values: number[], period: number): number[] {
  const out = nan(values.length), den = (period * (period + 1)) / 2;
  for (let i = period - 1; i < values.length; i++) { let s = 0; for (let j = 0; j < period; j++) s += values[i - j] * (period - j); out[i] = s / den; }
  return out;
}
export function hma(closes: number[], period = 21): number[] {
  const half = wma(closes, Math.floor(period / 2)), full = wma(closes, period);
  const diff = closes.map((_, i) => (ok(half[i]) && ok(full[i]) ? 2 * half[i] - full[i] : Number.NaN));
  const first = diff.findIndex((v) => ok(v));
  const out = nan(closes.length);
  if (first < 0) return out;
  wma(diff.slice(first), Math.round(Math.sqrt(period))).forEach((v, i) => { out[first + i] = v; });
  return out;
}

export function cmo(closes: number[], period = 14): number[] {
  const out = nan(closes.length);
  for (let i = period; i < closes.length; i++) {
    let u = 0, d = 0;
    for (let j = i - period + 1; j <= i; j++) { const x = closes[j] - closes[j - 1]; if (x > 0) u += x; else d -= x; }
    out[i] = u + d > 0 ? (100 * (u - d)) / (u + d) : 0;
  }
  return out;
}

/** Linear regression value/slope over the last `period` closes ending at i, plus residual sigma. */
export function linreg(closes: number[], i: number, period: number) {
  if (i < period - 1) return null;
  const xs = period, mx = (xs - 1) / 2;
  let my = 0; for (let j = 0; j < xs; j++) my += closes[i - xs + 1 + j]; my /= xs;
  let sxy = 0, sxx = 0;
  for (let j = 0; j < xs; j++) { sxy += (j - mx) * (closes[i - xs + 1 + j] - my); sxx += (j - mx) ** 2; }
  const slope = sxy / sxx, icpt = my - slope * mx;
  let se = 0; for (let j = 0; j < xs; j++) se += (closes[i - xs + 1 + j] - (icpt + slope * j)) ** 2;
  return { value: icpt + slope * (xs - 1), slope, sigma: Math.sqrt(se / xs) };
}

export function ichimoku(c: Candle[]) {
  const hh = (p: number) => highest(c.map((x) => x.high), p), ll = (p: number) => lowest(c.map((x) => x.low), p);
  const h9 = hh(9), l9 = ll(9), h26 = hh(26), l26 = ll(26), h52 = hh(52), l52 = ll(52);
  const tenkan = c.map((_, i) => (h9[i] + l9[i]) / 2), kijun = c.map((_, i) => (h26[i] + l26[i]) / 2);
  const spanA = c.map((_, i) => (tenkan[i] + kijun[i]) / 2), spanB = c.map((_, i) => (h52[i] + l52[i]) / 2);
  /** the cloud drawn at bar i was computed 26 bars earlier */
  const cloudAt = (i: number) => (i - 26 >= 0 && ok(spanA[i - 26]) && ok(spanB[i - 26]) ? { top: Math.max(spanA[i - 26], spanB[i - 26]), bottom: Math.min(spanA[i - 26], spanB[i - 26]) } : null);
  return { tenkan, kijun, cloudAt };
}

export function mfi(c: Candle[], period = 14): number[] {
  const tp = c.map((x) => (x.high + x.low + x.close) / 3), out = nan(c.length);
  for (let i = period; i < c.length; i++) {
    let p = 0, n = 0;
    for (let j = i - period + 1; j <= i; j++) { const f = tp[j] * (c[j].volume ?? 0); if (tp[j] > tp[j - 1]) p += f; else if (tp[j] < tp[j - 1]) n += f; }
    out[i] = n === 0 ? (p === 0 ? 50 : 100) : 100 - 100 / (1 + p / n);
  }
  return out;
}
export function cmf(c: Candle[], period = 20): number[] {
  const mfv = c.map((x) => (x.high > x.low ? (((x.close - x.low) - (x.high - x.close)) / (x.high - x.low)) * (x.volume ?? 0) : 0));
  const v = c.map((x) => x.volume ?? 0), a = sma(mfv, period), b = sma(v, period);
  return c.map((_, i) => (ok(a[i]) && b[i] > 0 ? a[i] / b[i] : Number.NaN));
}
export function klinger(c: Candle[]): { line: number[]; signal: number[] } {
  let trend = 1, cm = 0, prevDm = 0;
  const vf = c.map((x, i) => {
    if (i === 0) { prevDm = x.high - x.low; return 0; }
    const hlc = x.high + x.low + x.close, phlc = c[i - 1].high + c[i - 1].low + c[i - 1].close;
    const t = hlc > phlc ? 1 : -1, dm = x.high - x.low;
    cm = t === trend ? cm + dm : prevDm + dm; trend = t; prevDm = dm;
    return (x.volume ?? 0) * Math.abs(cm > 0 ? 2 * (dm / cm - 1) : 0) * t * 100;
  });
  const e34 = emaNan(vf, 34), e55 = emaNan(vf, 55);
  const line = vf.map((_, i) => (ok(e34[i]) && ok(e55[i]) ? e34[i] - e55[i] : Number.NaN));
  return { line, signal: emaNan(line, 13) };
}
