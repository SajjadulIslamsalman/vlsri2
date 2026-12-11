import type { Candle } from "../types.ts";
import { atr as atrArr, sma, ema } from "../indicators.ts";
import type { InputDef, Params, SetupSignal } from "./types.ts";

export const defaultsOf = (inputs: InputDef[]): Params => Object.fromEntries(inputs.map((i) => [i.key, i.def]));

/** Merge saved values over defaults, dropping unknown keys and clamping numbers to the input's range. */
export function normalizeParams(inputs: InputDef[], saved: unknown): Params {
  const out = defaultsOf(inputs);
  if (!saved || typeof saved !== "object") return out;
  const s = saved as Record<string, unknown>;
  for (const d of inputs) {
    const v = s[d.key];
    if (d.kind === "bool") { if (typeof v === "boolean") out[d.key] = v; }
    else if (d.kind === "select") { if (typeof v === "string" && d.options.includes(v)) out[d.key] = v; }
    else if (typeof v === "number" && Number.isFinite(v)) {
      let x = v;
      if (d.min !== undefined) x = Math.max(d.min, x);
      if (d.max !== undefined) x = Math.min(d.max, x);
      out[d.key] = d.kind === "int" ? Math.round(x) : x;
    }
  }
  return out;
}

export const num = (p: Params, k: string): number => Number(p[k]);
export const flag = (p: Params, k: string): boolean => p[k] === true;
export const str = (p: Params, k: string): string => String(p[k]);

/** smallest price step, guessed from the decimals the candles use (never below 1e-8) */
export function tickSize(candles: Candle[]): number {
  let dec = 0;
  // data feeds often carry float noise (4050.699951171875): never show more digits than the price level needs
  const ref = Math.abs(candles[candles.length - 1]?.close ?? 0);
  const maxDec = ref >= 100 ? (ref >= 1000 ? 2 : 3) : ref >= 1 ? 5 : 6;
  for (const c of candles.slice(-50)) {
    for (const raw of [c.open, c.high, c.low, c.close]) {
      const v = Number(raw.toFixed(maxDec));
      const s = String(v);
      const i = s.indexOf(".");
      if (i >= 0 && !s.includes("e")) dec = Math.max(dec, Math.min(8, s.length - i - 1));
    }
  }
  return Math.pow(10, -Math.max(1, dec));
}

export const rrLevels = (side: "BUY" | "SELL", entry: number, risk: number, r1: number, r2: number, r3: number) => {
  const s = side === "BUY" ? 1 : -1;
  return { sl: entry - s * risk, tp1: entry + s * risk * r1, tp2: entry + s * risk * r2, tp3: entry + s * risk * r3 };
};

export function makeSignal(c: Candle, index: number, side: "BUY" | "SELL", entry: number, sl: number, rr: [number, number, number], reasons: string[], confidence?: number): SetupSignal | null {
  const risk = Math.abs(entry - sl);
  if (!(risk > 0) || !Number.isFinite(risk)) return null;
  const l = rrLevels(side, entry, risk, rr[0], rr[1], rr[2]);
  return { side, index, time: c.time, entry, sl: l.sl, tp1: l.tp1, tp2: l.tp2, tp3: l.tp3, reasons, confidence };
}

/** Pine ta.supertrend: dir -1 = uptrend (line under price), +1 = downtrend. */
export function supertrend(candles: Candle[], factor: number, period: number): { value: number[]; dir: number[] } {
  const n = candles.length;
  const a = atrArr(candles, period);
  const value = new Array<number>(n).fill(Number.NaN);
  const dir = new Array<number>(n).fill(0);
  let pu = Number.NaN, pl = Number.NaN, pv = Number.NaN, pd = 1;
  for (let i = 0; i < n; i++) {
    if (!(a[i] > 0)) continue;
    const hl2 = (candles[i].high + candles[i].low) / 2;
    let up = hl2 + factor * a[i];
    let lo = hl2 - factor * a[i];
    const prevClose = i > 0 ? candles[i - 1].close : candles[i].close;
    if (Number.isFinite(pl)) lo = lo > pl || prevClose < pl ? lo : pl;
    if (Number.isFinite(pu)) up = up < pu || prevClose > pu ? up : pu;
    let d: number;
    if (!Number.isFinite(pv)) d = 1;
    else if (pv === pu) d = candles[i].close > up ? -1 : 1;
    else d = candles[i].close < lo ? 1 : -1;
    const v = d === -1 ? lo : up;
    value[i] = v; dir[i] = d;
    pu = up; pl = lo; pv = v; pd = d;
  }
  void pd;
  return { value, dir };
}

export function mfi(candles: Candle[], period: number): number[] {
  const n = candles.length;
  const out = new Array<number>(n).fill(Number.NaN);
  const tp = candles.map((c) => (c.high + c.low + c.close) / 3);
  const vol = candles.map((c) => (c.volume && c.volume > 0 ? c.volume : 1)); // no volume feed -> equal weights (documented in the setup)
  for (let i = period; i < n; i++) {
    let pos = 0, neg = 0;
    for (let k = i - period + 1; k <= i; k++) {
      const f = tp[k] * vol[k];
      if (tp[k] > tp[k - 1]) pos += f; else if (tp[k] < tp[k - 1]) neg += f;
    }
    out[i] = neg === 0 ? (pos === 0 ? 50 : 100) : 100 - 100 / (1 + pos / neg);
  }
  return out;
}

export { atrArr as atr, sma, ema };

export const fmtTone = (v: number): "bull" | "bear" | "neutral" => (v > 0 ? "bull" : v < 0 ? "bear" : "neutral");

/** price formatter using the decimals the candles use */
export function priceFmt(candles: Candle[]): (v: number) => string {
  const dec = Math.max(1, Math.round(-Math.log10(tickSize(candles))));
  return (v: number) => v.toFixed(dec);
}
