import type { Candle } from "../types.ts";
import { trueRange } from "../indicators.ts";
import { makeSignal, mfi, num, flag, tickSize } from "./common.ts";
import type { SetupDef, SetupSignal } from "./types.ts";

/**
 * SRI Dynamic Signals = "AlphaTrend" (ATR trailing line that follows or holds depending on money flow) with a
 * breakout override. Ported from the Pine script bar for bar, including its one-bar look-back, the alternation
 * rule (a BUY only counts after a SELL and the other way round) and SL = the AlphaTrend line.
 * The HTF dashboard of the second script file is not used here.
 */
export const dynamicSignals: SetupDef = {
  id: "dynamic",
  name: "SRI Dynamic Signals",
  emoji: "🌊",
  short: "AlphaTrend line + breakout override",
  about:
    "ATR trailing line (AlphaTrend) that rises when money flow is above 50 and falls below it. A new signal fires when the line turns, or when a very strong candle closes through it. The stop is the line itself. Without a volume feed, money flow uses equal weights.",
  inputs: [
    { key: "atrMult", label: "ATR multiplier", kind: "float", def: 1.8, min: 0.2, max: 10, step: 0.1, group: "Core" },
    { key: "len", label: "ATR / MFI length", kind: "int", def: 14, min: 2, max: 100, group: "Core" },
    { key: "boOn", label: "Breakout override", kind: "bool", def: true, group: "Breakout" },
    { key: "boSens", label: "Breakout sensitivity", kind: "float", def: 2.5, min: 0.5, max: 10, step: 0.1, group: "Breakout" },
    { key: "rr1", label: "TP1 (× risk)", kind: "float", def: 1.5, min: 0.2, max: 10, step: 0.1, group: "Targets" },
    { key: "rr2", label: "TP2 (× risk)", kind: "float", def: 2.5, min: 0.2, max: 10, step: 0.1, group: "Targets" },
    { key: "rr3", label: "TP3 (× risk)", kind: "float", def: 4, min: 0.2, max: 10, step: 0.1, group: "Targets" },
  ],
  run(candles: Candle[], p) {
    const n = candles.length;
    const len = num(p, "len");
    if (n < len * 3 + 10) return { signals: [], state: [], note: "Not enough candles for this setup yet." };
    const mult = num(p, "atrMult");
    const tr = trueRange(candles);
    const mf = mfi(candles, len);
    const tick = tickSize(candles);
    // ATR[t] = SMA of the true range shifted by one bar (Pine: ta.sma(ta.tr[1], AP))
    const ATR = new Array<number>(n).fill(Number.NaN);
    for (let t = len + 1; t < n; t++) { let s = 0; for (let k = t - len + 1; k <= t; k++) s += tr[k - 1]; ATR[t] = s / len; }
    const AT = new Array<number>(n).fill(Number.NaN);
    const dir = new Array<number>(n).fill(1);
    const buy = new Array<boolean>(n).fill(false);
    const sell = new Array<boolean>(n).fill(false);
    let K1 = 0, K2 = 0, O1 = 0, O2 = 0;
    const out: SetupSignal[] = [];
    let curDir = 1;
    let pvLong = false, pvShort = false;
    const start = len + 2;
    for (let t = start; t < n; t++) {
      const m = mf[t - 1];
      if (!(ATR[t] > 0) || !Number.isFinite(m)) continue;
      const upT = candles[t - 1].low - ATR[t] * mult;
      const downT = candles[t - 1].high + ATR[t] * mult;
      const prev = Number.isFinite(AT[t - 1]) ? AT[t - 1] : (m >= 50 ? upT : downT);
      AT[t] = m >= 50 ? (upT < prev ? prev : upT) : (downT > prev ? prev : downT);
      if (t < start + 4) { dir[t] = curDir; continue; }
      if (AT[t - 1] > AT[t - 3]) curDir = 1; else if (AT[t - 1] < AT[t - 3]) curDir = -1;
      const crossUp = candles[t - 1].close > AT[t - 1] && candles[t - 2].close <= AT[t - 2];
      const crossDn = candles[t - 1].close < AT[t - 1] && candles[t - 2].close >= AT[t - 2];
      const bo = flag(p, "boOn") && Math.abs(candles[t - 1].close - candles[t - 2].close) > ATR[t - 1] * num(p, "boSens");
      if (bo && crossUp) curDir = 1; else if (bo && crossDn) curDir = -1;
      dir[t] = curDir;
      const trUp = AT[t - 1] > AT[t - 3] && AT[t - 2] <= AT[t - 4];
      const trDn = AT[t - 1] < AT[t - 3] && AT[t - 2] >= AT[t - 4];
      buy[t] = trUp || (bo && crossUp);
      sell[t] = trDn || (bo && crossDn);
      O1 = buy[t - 1] ? 0 : O1 + 1; O2 = sell[t - 1] ? 0 : O2 + 1;
      K1 = buy[t - 1] ? 0 : K1 + 1; K2 = sell[t - 1] ? 0 : K2 + 1;
      const validLong = buy[t] && O1 > K2;
      const validShort = sell[t] && O2 > K1;
      const rising = (validLong && !pvLong) || (validShort && !pvShort);
      pvLong = validLong; pvShort = validShort;
      if (!rising) continue;
      const side = validLong ? "BUY" : "SELL";
      const entry = candles[t].close;
      let sl = AT[t - 1];
      if (side === "BUY" ? sl >= entry : sl <= entry) continue; // line on the wrong side of price: not a tradable plan
      if (Math.abs(entry - sl) < tick * 10) sl = side === "BUY" ? entry - tick * 10 : entry + tick * 10;
      const why = [
        (trUp || trDn) ? "AlphaTrend line turned " + (side === "BUY" ? "up" : "down") : "Strong candle closed through the AlphaTrend line (breakout override)",
        `Money flow ${m.toFixed(0)} ${m >= 50 ? "(≥ 50: line follows lows)" : "(< 50: line follows highs)"}`,
        "Stop = AlphaTrend line",
      ];
      const s = makeSignal(candles[t], t, side, entry, sl, [num(p, "rr1"), num(p, "rr2"), num(p, "rr3")], why);
      if (s) out.push(s);
    }
    const last = n - 1;
    const d = dir[last];
    const m = mf[last - 1];
    return {
      signals: out,
      state: [
        { label: "Trend", value: d === 1 ? "Bullish ▲" : "Bearish ▼", tone: d === 1 ? "bull" : "bear" },
        { label: "AlphaTrend line", value: Number.isFinite(AT[last]) ? AT[last].toFixed(Math.max(1, Math.round(-Math.log10(tick)))) : "n/a" },
        { label: "Money flow", value: Number.isFinite(m) ? m.toFixed(0) : "n/a", tone: m >= 50 ? "bull" : "bear" },
      ],
    };
  },
};
