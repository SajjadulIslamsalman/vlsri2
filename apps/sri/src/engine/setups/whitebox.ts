import type { Candle } from "../types.ts";
import { atr, ema, findSwings, detectStructure } from "../index.ts";
import { makeSignal, num, flag, str, supertrend, tickSize } from "./common.ts";
import type { SetupDef, SetupSignal } from "./types.ts";

/**
 * SRI WhiteBox SMC Pro. The only part of this big Pine suite that produces BUY/SELL is the "SRI Gold" engine, ported here:
 *   LT supertrend (factor 3.2, period 20) = the big trend, ST supertrend (1.0, 3) = the fast one.
 *   LT Break : close crosses the LT line.            ST Flip : the fast line flips in the direction of the LT trend.
 * Stop = ATR × multiplier (or the LT line ± a buffer), targets = ratio × risk. The suite's other parts (EMA ribbon,
 * S/R, SMC lite, channel, MTF tables, ML panel) only draw; the EMA ribbon and market structure are shown as context.
 */
export const whitebox: SetupDef = {
  id: "whitebox",
  name: "SRI WhiteBox SMC Pro",
  emoji: "📦",
  short: "Gold engine: LT break + ST flip",
  about:
    "Two supertrend lines. A signal fires when price breaks the slow (LT) line, or when the fast (ST) line flips in the direction the LT trend already points. Stop is ATR-based (or at the LT line), with three targets. EMA 9/21 and market structure are shown as context only.",
  inputs: [
    { key: "ltFactor", label: "LT factor", kind: "float", def: 3.2, min: 0.5, max: 10, step: 0.1, group: "Trend" },
    { key: "ltPeriod", label: "LT period", kind: "int", def: 20, min: 2, max: 100, group: "Trend" },
    { key: "stFactor", label: "ST factor", kind: "float", def: 1, min: 0.2, max: 10, step: 0.1, group: "Trend" },
    { key: "stPeriod", label: "ST period", kind: "int", def: 3, min: 1, max: 50, group: "Trend" },
    { key: "ltBreak", label: "Use LT break signal", kind: "bool", def: true, group: "Signals" },
    { key: "stFlip", label: "Use ST flip signal", kind: "bool", def: true, group: "Signals" },
    { key: "slMode", label: "Stop mode", kind: "select", def: "ATR Based", options: ["ATR Based", "LT Trend Based"], group: "Risk" },
    { key: "atrLen", label: "ATR length", kind: "int", def: 14, min: 1, max: 100, group: "Risk" },
    { key: "atrMult", label: "ATR multiplier", kind: "float", def: 1.5, min: 0.2, max: 10, step: 0.1, group: "Risk" },
    { key: "slBuffer", label: "LT stop buffer (price units)", kind: "float", def: 1, min: 0, max: 10000, step: 0.1, group: "Risk" },
    { key: "rr1", label: "TP1 (× risk)", kind: "float", def: 1.5, min: 0.2, max: 10, step: 0.1, group: "Targets" },
    { key: "rr2", label: "TP2 (× risk)", kind: "float", def: 2.5, min: 0.2, max: 10, step: 0.1, group: "Targets" },
    { key: "rr3", label: "TP3 (× risk)", kind: "float", def: 4, min: 0.2, max: 10, step: 0.1, group: "Targets" },
  ],
  run(candles: Candle[], p) {
    const n = candles.length;
    if (n < num(p, "ltPeriod") * 2 + 10) return { signals: [], state: [], note: "Not enough candles for this setup yet." };
    const lt = supertrend(candles, num(p, "ltFactor"), num(p, "ltPeriod"));
    const st = supertrend(candles, num(p, "stFactor"), num(p, "stPeriod"));
    const a = atr(candles, num(p, "atrLen"));
    const tick = tickSize(candles);
    const out: SetupSignal[] = [];
    for (let t = 1; t < n; t++) {
      if (!Number.isFinite(lt.value[t]) || !Number.isFinite(lt.value[t - 1]) || !Number.isFinite(st.value[t]) || !(a[t] > 0)) continue;
      const c = candles[t];
      const stFlipBuy = st.dir[t] < st.dir[t - 1] && lt.dir[t] < 0;
      const stFlipSell = st.dir[t] > st.dir[t - 1] && lt.dir[t] > 0;
      const ltBuy = c.close > lt.value[t] && candles[t - 1].close <= lt.value[t - 1];
      const ltSell = c.close < lt.value[t] && candles[t - 1].close >= lt.value[t - 1];
      const buy = (flag(p, "stFlip") && stFlipBuy) || (flag(p, "ltBreak") && ltBuy);
      const sell = (flag(p, "stFlip") && stFlipSell) || (flag(p, "ltBreak") && ltSell);
      if (buy === sell) continue; // none, or contradictory on the same candle
      const side = buy ? "BUY" : "SELL";
      const why: string[] = [];
      if (buy ? ltBuy && flag(p, "ltBreak") : ltSell && flag(p, "ltBreak")) why.push(`Price broke the slow (LT) line ${side === "BUY" ? "upward" : "downward"}`);
      if (buy ? stFlipBuy && flag(p, "stFlip") : stFlipSell && flag(p, "stFlip")) why.push(`Fast (ST) line flipped ${side === "BUY" ? "up" : "down"} with the LT trend`);
      let sl: number;
      if (str(p, "slMode") === "LT Trend Based") {
        sl = side === "BUY" ? lt.value[t] - num(p, "slBuffer") : lt.value[t] + num(p, "slBuffer");
        if (side === "BUY" ? sl >= c.close : sl <= c.close) sl = side === "BUY" ? c.close - a[t] * num(p, "atrMult") : c.close + a[t] * num(p, "atrMult");
        why.push("Stop at the LT line (with buffer)");
      } else {
        sl = side === "BUY" ? c.close - a[t] * num(p, "atrMult") : c.close + a[t] * num(p, "atrMult");
        why.push(`Stop = ${num(p, "atrMult")} × ATR(${num(p, "atrLen")})`);
      }
      if (Math.abs(c.close - sl) < tick) continue;
      const s = makeSignal(c, t, side, c.close, sl, [num(p, "rr1"), num(p, "rr2"), num(p, "rr3")], why);
      if (s) out.push(s);
    }
    const closes = candles.map((c) => c.close);
    const e9 = ema(closes, 9), e21 = ema(closes, 21);
    const L = n - 1;
    const struct = detectStructure(candles, findSwings(candles, 5, 5));
    return {
      signals: out,
      state: [
        { label: "LT trend", value: lt.dir[L] < 0 ? "Up ▲" : "Down ▼", tone: lt.dir[L] < 0 ? "bull" : "bear" },
        { label: "ST trend", value: st.dir[L] < 0 ? "Up ▲" : "Down ▼", tone: st.dir[L] < 0 ? "bull" : "bear" },
        { label: "EMA 9 / 21", value: e9[L] > e21[L] ? "9 above 21 ▲" : "9 below 21 ▼", tone: e9[L] > e21[L] ? "bull" : "bear" },
        { label: "Structure", value: struct.trend > 0 ? "Bullish ▲" : struct.trend < 0 ? "Bearish ▼" : "No break yet", tone: struct.trend > 0 ? "bull" : struct.trend < 0 ? "bear" : "neutral" },
      ],
    };
  },
};
