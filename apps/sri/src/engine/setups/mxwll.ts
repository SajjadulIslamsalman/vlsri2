import type { Candle } from "../types.ts";
import { atr } from "../indicators.ts";
import { makeSignal, num, flag, str, tickSize, priceFmt } from "./common.ts";
import type { SetupDef, SetupSignal } from "./types.ts";

interface Pivots { top: number[]; bot: number[] }

/** Mxwll swing detector: bar [length] is a top if its high is above the next `length` bars' highs (and a bottom likewise). */
function pivots(c: Candle[], length: number): Pivots {
  const n = c.length;
  const top = new Array<number>(n).fill(0), bot = new Array<number>(n).fill(0);
  let state = -1, prev = -1;
  for (let t = length + 1; t < n; t++) {
    let up = -Infinity, dn = Infinity;
    for (let k = t - length + 1; k <= t; k++) { up = Math.max(up, c[k].high); dn = Math.min(dn, c[k].low); }
    const cHi = c[t - length].high, cLo = c[t - length].low;
    prev = state;
    if (cHi > up) state = 0; else if (cLo < dn) state = 1;
    if (state === 0 && prev !== 0) top[t] = cHi;
    if (state === 1 && prev !== 1) bot[t] = cLo;
  }
  return { top, bot };
}

/**
 * SRI Mxwll Suite (Smart Money Concepts). Swing detection, HH/LH/HL/LL, BoS / CHoCH (close beyond the last swing), FVG,
 * order-block zones, previous-day range and auto fibs are in the original. The Pine script draws; it has no entry rule.
 * This port uses its structure: a BoS or CHoCH confirmed by a candle CLOSE is the trigger, the stop goes beyond the last
 * opposite swing, and an optional FVG filter asks for a fair-value gap in the same direction.
 */
export const mxwll: SetupDef = {
  id: "mxwll",
  name: "SRI Mxwll Suite",
  emoji: "🏛️",
  short: "Smart-money structure: BoS / CHoCH",
  about:
    "Finds swing highs/lows, then waits for a candle to CLOSE beyond the last swing. A break against the trend is a CHoCH (reversal), with the trend a BoS (continuation). The stop sits beyond the last opposite swing. This script draws only; the entry rule is this app's.",
  inputs: [
    { key: "mode", label: "Structure size", kind: "select", def: "External (25)", options: ["Internal (3)", "Internal (5)", "Internal (8)", "External (10)", "External (25)", "External (50)"], group: "Structure" },
    { key: "kind", label: "Trade which breaks", kind: "select", def: "All", options: ["All", "BoS only", "CHoCH only"], group: "Structure" },
    { key: "fvg", label: "Need a same-way FVG nearby", kind: "bool", def: false, group: "Filters" },
    { key: "fvgBack", label: "FVG look-back (candles)", kind: "int", def: 12, min: 3, max: 100, group: "Filters" },
    { key: "buffer", label: "Stop buffer (× ATR)", kind: "float", def: 0.2, min: 0, max: 3, step: 0.05, group: "Risk" },
    { key: "maxRisk", label: "Skip if stop is wider than (× ATR)", kind: "float", def: 6, min: 1, max: 30, step: 0.5, group: "Risk" },
    { key: "rr1", label: "TP1 (× risk)", kind: "float", def: 1.5, min: 0.2, max: 10, step: 0.1, group: "Targets" },
    { key: "rr2", label: "TP2 (× risk)", kind: "float", def: 2.5, min: 0.2, max: 10, step: 0.1, group: "Targets" },
    { key: "rr3", label: "TP3 (× risk)", kind: "float", def: 4, min: 0.2, max: 10, step: 0.1, group: "Targets" },
  ],
  run(candles: Candle[], p) {
    const n = candles.length;
    const len = Number((str(p, "mode").match(/\((\d+)\)/) ?? [])[1] ?? 25);
    if (n < len * 3 + 20) return { signals: [], state: [], note: `Need at least ${len * 3 + 20} candles for this size.` };
    const a = atr(candles, 14);
    const tick = tickSize(candles);
    const f = priceFmt(candles);
    const { top, bot } = pivots(candles, len);
    let upAx = Number.NaN, dnAx = Number.NaN; // last known swing high / low
    let upOpen = true, dnOpen = true; // a level can only break once
    let moving = 0;
    const out: SetupSignal[] = [];
    const kind = str(p, "kind");
    const wantFvg = flag(p, "fvg"); const back = num(p, "fvgBack");
    const hasFvg = (t: number, bull: boolean) => {
      for (let i = Math.max(2, t - back); i <= t; i++) {
        if (bull ? candles[i].low > candles[i - 2].high : candles[i].high < candles[i - 2].low) return true;
      }
      return false;
    };
    let lastHH = "", lastLL = "";
    for (let t = 0; t < n; t++) {
      if (top[t] !== 0) { lastHH = Number.isFinite(upAx) ? (top[t] > upAx ? "HH" : "LH") : "HH"; upAx = top[t]; upOpen = true; }
      if (bot[t] !== 0) { lastLL = Number.isFinite(dnAx) ? (bot[t] < dnAx ? "LL" : "HL") : "LL"; dnAx = bot[t]; dnOpen = true; }
      const c = candles[t];
      const prev = t > 0 ? candles[t - 1].close : c.close;
      if (Number.isFinite(upAx) && upOpen && prev <= upAx && c.close > upAx) {
        const isChoch = moving < 0;
        upOpen = false;
        const label = isChoch ? "CHoCH" : "BoS";
        moving = 1;
        const okKind = kind === "All" || (kind === "BoS only" && !isChoch) || (kind === "CHoCH only" && isChoch);
        if (okKind && Number.isFinite(dnAx) && a[t] > 0 && (!wantFvg || hasFvg(t, true))) {
          const sl = dnAx - num(p, "buffer") * a[t];
          if (c.close - sl <= num(p, "maxRisk") * a[t]) {
            const s = makeSignal(c, t, "BUY", c.close, sl, [num(p, "rr1"), num(p, "rr2"), num(p, "rr3")],
              [`${label}: closed above the swing high ${f(upAx)}`, `Stop below the last swing low ${f(dnAx)}`, ...(wantFvg ? ["Bullish FVG nearby"] : [])]);
            if (s) out.push(s);
          }
        }
      }
      if (Number.isFinite(dnAx) && dnOpen && prev >= dnAx && c.close < dnAx) {
        const isChoch = moving > 0;
        dnOpen = false;
        const label = isChoch ? "CHoCH" : "BoS";
        moving = -1;
        const okKind = kind === "All" || (kind === "BoS only" && !isChoch) || (kind === "CHoCH only" && isChoch);
        if (okKind && Number.isFinite(upAx) && a[t] > 0 && (!wantFvg || hasFvg(t, false))) {
          const sl = upAx + num(p, "buffer") * a[t];
          if (sl - c.close <= num(p, "maxRisk") * a[t]) {
            const s = makeSignal(c, t, "SELL", c.close, sl, [num(p, "rr1"), num(p, "rr2"), num(p, "rr3")],
              [`${label}: closed below the swing low ${f(dnAx)}`, `Stop above the last swing high ${f(upAx)}`, ...(wantFvg ? ["Bearish FVG nearby"] : [])]);
            if (s) out.push(s);
          }
        }
      }
    }
    void tick;
    return {
      signals: out,
      state: [
        { label: "Structure", value: moving > 0 ? "Bullish ▲" : moving < 0 ? "Bearish ▼" : "No break yet", tone: moving > 0 ? "bull" : moving < 0 ? "bear" : "neutral" },
        { label: "Last swing high", value: Number.isFinite(upAx) ? `${f(upAx)} ${lastHH}` : "n/a", tone: "bear" },
        { label: "Last swing low", value: Number.isFinite(dnAx) ? `${f(dnAx)} ${lastLL}` : "n/a", tone: "bull" },
      ],
    };
  },
};
