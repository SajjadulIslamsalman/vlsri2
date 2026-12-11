import type { Candle } from "../types.ts";
import { atr, ema } from "../indicators.ts";
import { makeSignal, num } from "./common.ts";
import type { SetupDef, SetupSignal } from "./types.ts";

/** FX SNIPER SRI: fast/slow EMA cross, stop = ATR × multiplier, three targets by risk multiples. Ported as written. */
export const fxSniper: SetupDef = {
  id: "sniper",
  name: "Sniper SRI",
  emoji: "🎯",
  short: "EMA 5/13 cross, ATR stop, 3 targets",
  about:
    "A BUY appears when the fast EMA crosses above the slow EMA, a SELL when it crosses below. The stop is ATR × multiplier from the close of the signal candle, and TP1/TP2/TP3 are 1×/2×/3× that risk.",
  inputs: [
    { key: "fast", label: "Fast EMA", kind: "int", def: 5, min: 1, max: 200, group: "Trend" },
    { key: "slow", label: "Slow EMA", kind: "int", def: 13, min: 2, max: 400, group: "Trend" },
    { key: "atrLen", label: "ATR period", kind: "int", def: 14, min: 1, max: 100, group: "Risk" },
    { key: "slMult", label: "Stop = ATR ×", kind: "float", def: 1.5, min: 0.2, max: 10, step: 0.1, group: "Risk" },
    { key: "rr1", label: "TP1 (× risk)", kind: "float", def: 1.5, min: 0.2, max: 10, step: 0.1, group: "Targets" },
    { key: "rr2", label: "TP2 (× risk)", kind: "float", def: 2.5, min: 0.2, max: 10, step: 0.1, group: "Targets" },
    { key: "rr3", label: "TP3 (× risk)", kind: "float", def: 4, min: 0.2, max: 10, step: 0.1, group: "Targets" },
  ],
  run(candles: Candle[], p) {
    const f = num(p, "fast"), s = num(p, "slow");
    if (candles.length < Math.max(s, num(p, "atrLen")) + 5) return { signals: [], state: [], note: "Not enough candles for this setup yet." };
    const closes = candles.map((c) => c.close);
    const ef = ema(closes, f), es = ema(closes, s), a = atr(candles, num(p, "atrLen"));
    const out: SetupSignal[] = [];
    for (let t = 1; t < candles.length; t++) {
      if (![ef[t], es[t], ef[t - 1], es[t - 1], a[t]].every(Number.isFinite)) continue;
      const up = ef[t] > es[t] && ef[t - 1] <= es[t - 1];
      const dn = ef[t] < es[t] && ef[t - 1] >= es[t - 1];
      if (!up && !dn) continue;
      const side = up ? "BUY" : "SELL";
      const risk = a[t] * num(p, "slMult");
      const entry = candles[t].close;
      const sig = makeSignal(candles[t], t, side, entry, side === "BUY" ? entry - risk : entry + risk, [num(p, "rr1"), num(p, "rr2"), num(p, "rr3")],
        [`EMA ${f} crossed ${up ? "above" : "below"} EMA ${s}`, `Stop = ${num(p, "slMult")} × ATR(${num(p, "atrLen")})`]);
      if (sig) out.push(sig);
    }
    const L = candles.length - 1;
    return {
      signals: out,
      state: [
        { label: `EMA ${f} / ${s}`, value: ef[L] > es[L] ? "Fast above slow ▲" : "Fast below slow ▼", tone: ef[L] > es[L] ? "bull" : "bear" },
        { label: "ATR", value: Number.isFinite(a[L]) ? a[L].toPrecision(4) : "n/a" },
      ],
    };
  },
};
