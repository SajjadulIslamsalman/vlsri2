import type { Candle } from "../types.ts";
import { atr } from "../indicators.ts";
import { makeSignal, num, flag, tickSize, priceFmt } from "./common.ts";
import type { SetupDef, SetupSignal } from "./types.ts";

interface Lvl { price: number; type: "A" | "V" | "Gap"; fresh: boolean; active: boolean; born: number }

/**
 * FX SnR Levels. The Pine script only DRAWS levels (A = resistance from a pivot high of closes, V = support from a pivot
 * low of closes, Gap = open gap between two same-colour candles). Level building and the fresh/unfresh/crossed rules are
 * ported as written. The script gives no signal, so the trade rule is ours and is stated in the app: a fresh level that a
 * candle wicks into and then CLOSES back on the right side of = rejection.
 */
export const snrLevels: SetupDef = {
  id: "snr",
  name: "SnR Levels",
  emoji: "🧱",
  short: "Fresh support/resistance rejection",
  about:
    "Builds A (resistance), V (support) and Gap levels from closed candles. A level is 'fresh' until a wick touches it and 'dead' once a candle closes through it. This script draws levels only; the signal here is this app's rule: a candle wicks into a fresh level and closes back away from it. Stop is beyond that wick.",
  inputs: [
    { key: "pivot", label: "Pivot look-back", kind: "int", def: 5, min: 1, max: 30, group: "Levels" },
    { key: "maxLevels", label: "Max active levels", kind: "int", def: 30, min: 5, max: 100, group: "Levels" },
    { key: "gapTicks", label: "Minimum gap (ticks)", kind: "float", def: 2, min: 0, max: 100, step: 0.5, group: "Levels" },
    { key: "useA", label: "Use A levels (resistance)", kind: "bool", def: true, group: "Levels" },
    { key: "useV", label: "Use V levels (support)", kind: "bool", def: true, group: "Levels" },
    { key: "useGap", label: "Use gap levels", kind: "bool", def: true, group: "Levels" },
    { key: "buffer", label: "Stop buffer (× ATR)", kind: "float", def: 0.25, min: 0, max: 3, step: 0.05, group: "Risk" },
    { key: "rr1", label: "TP1 (× risk)", kind: "float", def: 1.5, min: 0.2, max: 10, step: 0.1, group: "Targets" },
    { key: "rr2", label: "TP2 (× risk)", kind: "float", def: 2.5, min: 0.2, max: 10, step: 0.1, group: "Targets" },
    { key: "rr3", label: "TP3 (× risk)", kind: "float", def: 4, min: 0.2, max: 10, step: 0.1, group: "Targets" },
  ],
  run(candles: Candle[], p) {
    const n = candles.length;
    const L = num(p, "pivot");
    if (n < L * 2 + 20) return { signals: [], state: [], note: "Not enough candles for this setup yet." };
    const tick = tickSize(candles);
    const f = priceFmt(candles);
    const a = atr(candles, 14);
    const levels: Lvl[] = [];
    const out: SetupSignal[] = [];
    const near = (x: number) => levels.some((l) => l.active && Math.abs(l.price - x) < tick * 10);
    const add = (price: number, type: Lvl["type"], born: number) => {
      if (near(price)) return;
      levels.push({ price, type, fresh: true, active: true, born });
      if (levels.length > num(p, "maxLevels")) {
        let rm = levels.findIndex((l) => !l.active);
        if (rm < 0) rm = 0;
        levels.splice(rm, 1);
      }
    };
    for (let t = 0; t < n; t++) {
      const c = candles[t];
      // 1) existing levels react to this candle (before new ones are born, as in the script's order of work)
      for (const lv of levels) {
        if (!lv.active || lv.born >= t) continue;
        const prevC = t > 0 ? candles[t - 1].close : c.close;
        const crossed = (c.open <= lv.price && c.close > lv.price) || (prevC < lv.price && c.close > lv.price) || (c.open >= lv.price && c.close < lv.price) || (prevC > lv.price && c.close < lv.price);
        if (crossed) { lv.active = false; continue; }
        const touched = lv.type === "A" ? c.high >= lv.price : lv.type === "V" ? c.low <= lv.price : c.high >= lv.price && c.low <= lv.price;
        if (touched && lv.fresh) {
          lv.fresh = false;
          // rejection of a level that was fresh until this very candle
          const wasRes = lv.type === "A" || (lv.type === "Gap" && c.close < lv.price);
          const wasSup = lv.type === "V" || (lv.type === "Gap" && c.close > lv.price);
          if (wasRes && c.close < lv.price && a[t] > 0) {
            const sl = c.high + num(p, "buffer") * a[t];
            const s = makeSignal(c, t, "SELL", c.close, sl, [num(p, "rr1"), num(p, "rr2"), num(p, "rr3")],
              [`Wick into a fresh ${lv.type === "A" ? "resistance (A)" : "gap"} level at ${f(lv.price)}`, "Candle closed back below it", "Stop above the wick"]);
            if (s && flag(p, lv.type === "A" ? "useA" : "useGap")) out.push(s);
          } else if (wasSup && c.close > lv.price && a[t] > 0) {
            const sl = c.low - num(p, "buffer") * a[t];
            const s = makeSignal(c, t, "BUY", c.close, sl, [num(p, "rr1"), num(p, "rr2"), num(p, "rr3")],
              [`Wick into a fresh ${lv.type === "V" ? "support (V)" : "gap"} level at ${f(lv.price)}`, "Candle closed back above it", "Stop below the wick"]);
            if (s && flag(p, lv.type === "V" ? "useV" : "useGap")) out.push(s);
          }
        }
      }
      // 2) new levels become known `L` candles after the pivot (no repaint)
      const pc = t - L;
      if (pc >= L) {
        let isHigh = true, isLow = true;
        for (let k = pc - L; k <= pc + L; k++) {
          if (k === pc) continue;
          if (candles[k].close >= candles[pc].close) isHigh = false;
          if (candles[k].close <= candles[pc].close) isLow = false;
        }
        if (isHigh && flag(p, "useA")) add(candles[pc].close, "A", t);
        if (isLow && flag(p, "useV")) add(candles[pc].close, "V", t);
      }
      if (t > 0 && flag(p, "useGap")) {
        const pb = candles[t - 1].close > candles[t - 1].open, cb = c.close > c.open;
        const pr = candles[t - 1].close < candles[t - 1].open, cr = c.close < c.open;
        const gapMin = tick * num(p, "gapTicks");
        if (pb && cb && c.open - candles[t - 1].close >= gapMin) add(candles[t - 1].close, "Gap", t);
        else if (pr && cr && candles[t - 1].close - c.open >= gapMin) add(candles[t - 1].close, "Gap", t);
      }
    }
    const price = candles[n - 1].close;
    const live = levels.filter((l) => l.active);
    const above = live.filter((l) => l.price > price).sort((x, y) => x.price - y.price)[0];
    const below = live.filter((l) => l.price < price).sort((x, y) => y.price - x.price)[0];
    return {
      signals: out,
      state: [
        { label: "Active levels", value: `${live.length} (${live.filter((l) => l.fresh).length} fresh)` },
        { label: "Nearest above", value: above ? `${f(above.price)} (${above.type}${above.fresh ? ", fresh" : ""})` : "none", tone: "bear" },
        { label: "Nearest below", value: below ? `${f(below.price)} (${below.type}${below.fresh ? ", fresh" : ""})` : "none", tone: "bull" },
      ],
    };
  },
};
