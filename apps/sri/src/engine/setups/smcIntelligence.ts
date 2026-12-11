import type { Candle } from "../types.ts";
import { atr, ema, rsi, sma, findSwings, detectStructure } from "../index.ts";
import { makeSignal, num, flag, tickSize } from "./common.ts";
import type { SetupDef, SetupSignal } from "./types.ts";

const FEATURES: { key: string; label: string }[] = [
  { key: "f1", label: "Market structure (BoS/CHoCH trend)" },
  { key: "f2", label: "Momentum (RSI 14)" },
  { key: "f3", label: "Position between last swing low and high" },
  { key: "f4", label: "Position in the 100-candle regression channel" },
  { key: "f5", label: "Candle pressure (where the close sits in the candle)" },
  { key: "f6", label: "Volatility compression (ATR vs its average)" },
  { key: "f7", label: "Trading session (UTC)" },
  { key: "f8", label: "Distance from EMA 50" },
  { key: "f9", label: "Retracement of the last swing leg" },
  { key: "f10", label: "Open fair-value gap nearby" },
];

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

/**
 * SRI SMC Intelligence. The Pine suite's signal is its "Lorentzian AI": it describes the current candle with many features,
 * finds the K most similar past candles (distance = sum of ln(1 + |difference|)), looks at what price did `lookahead` candles
 * after each, and turns the weighted vote into a mode (BUY / SELL / strong versions), cooled near swing levels.
 * Ported with the features that can be computed from OHLC alone (10 of its 18; the others need its HTF tables or its drawn
 * objects). The result is a vote of similar past candles, NOT a win probability. Features run 0..100.
 */
export const smcIntelligence: SetupDef = {
  id: "smcai",
  name: "SRI SMC Intelligence",
  emoji: "🧠",
  short: "AI pattern-recognition signal",
  about:
    "Compares the latest closed candle with the most similar past candles on up to 10 features, and checks what price did after them. If most similar cases went up (or down) strongly enough, it signals. It is a vote of similar history, not a promise: use the signal history below to see how it did on these candles.",
  inputs: [
    { key: "db", label: "History size (candles)", kind: "int", def: 400, min: 100, max: 1000, group: "AI" },
    { key: "ahead", label: "Look-ahead (candles)", kind: "int", def: 4, min: 1, max: 30, group: "AI" },
    { key: "k", label: "Neighbours (K)", kind: "int", def: 8, min: 1, max: 50, group: "AI" },
    { key: "bw", label: "Kernel bandwidth", kind: "float", def: 15, min: 1, max: 100, step: 1, group: "AI" },
    { key: "minProb", label: "Signal when vote is at least (%)", kind: "int", def: 60, min: 51, max: 90, group: "AI", hint: "60 = 'strong' in the original" },
    { key: "hist", label: "Scan last N candles for signals", kind: "int", def: 80, min: 10, max: 300, group: "AI" },
    ...FEATURES.map((f) => ({ key: f.key, label: f.label, kind: "bool" as const, def: true, group: "Features" })),
    { key: "atrMult", label: "Stop = ATR ×", kind: "float", def: 1.5, min: 0.2, max: 10, step: 0.1, group: "Risk" },
    { key: "rr1", label: "TP1 (× risk)", kind: "float", def: 1.5, min: 0.2, max: 10, step: 0.1, group: "Targets" },
    { key: "rr2", label: "TP2 (× risk)", kind: "float", def: 2.5, min: 0.2, max: 10, step: 0.1, group: "Targets" },
    { key: "rr3", label: "TP3 (× risk)", kind: "float", def: 4, min: 0.2, max: 10, step: 0.1, group: "Targets" },
  ],
  run(candles: Candle[], p) {
    const n = candles.length;
    const ahead = num(p, "ahead");
    if (n < 150) return { signals: [], state: [], note: "Not enough candles for this setup yet (needs about 150)." };
    const tick = tickSize(candles);
    const closes = candles.map((c) => c.close);
    const a = atr(candles, 14);
    const aAvg = sma(a.map((x) => (Number.isFinite(x) ? x : 0)), 50);
    const r = rsi(closes, 14);
    const e50 = ema(closes, 50);
    const swings = findSwings(candles, 5, 5);
    const struct = detectStructure(candles, swings);
    const trendAt = new Array<number>(n).fill(0);
    { let ei = 0, tr = 0; for (let t = 0; t < n; t++) { while (ei < struct.events.length && struct.events[ei].index <= t) { tr = struct.events[ei].direction === "BULL" ? 1 : -1; ei++; } trendAt[t] = tr; } }
    // fvg per candle: +1 bullish gap completed at t, -1 bearish
    const gap = new Array<number>(n).fill(0);
    for (let i = 2; i < n; i++) { if (candles[i].low > candles[i - 2].high) gap[i] = 1; else if (candles[i].high < candles[i - 2].low) gap[i] = -1; }
    const on = FEATURES.map((f) => flag(p, f.key));
    if (!on.some(Boolean)) return { signals: [], state: [], note: "Turn at least one feature on." };

    // last confirmed swing high/low at candle t
    const knownHigh = new Array<number>(n).fill(Number.NaN), knownLow = new Array<number>(n).fill(Number.NaN);
    const knownLast = new Array<"high" | "low" | "">(n).fill("");
    const knownPrevLow = new Array<number>(n).fill(Number.NaN), knownPrevHigh = new Array<number>(n).fill(Number.NaN);
    {
      const byConf = [...swings].sort((x, y) => x.confirmedIndex - y.confirmedIndex);
      let si = 0, h = Number.NaN, l = Number.NaN, ph = Number.NaN, pl = Number.NaN, last: "high" | "low" | "" = "";
      for (let t = 0; t < n; t++) {
        while (si < byConf.length && byConf[si].confirmedIndex <= t) {
          const s = byConf[si++];
          if (s.type === "high") { ph = h; h = s.price; } else { pl = l; l = s.price; }
          last = s.type;
        }
        knownHigh[t] = h; knownLow[t] = l; knownLast[t] = last; knownPrevHigh[t] = ph; knownPrevLow[t] = pl;
      }
    }
    const feat = (t: number): number[] | null => {
      const c = candles[t];
      if (!(a[t] > 0) || !Number.isFinite(r[t]) || !Number.isFinite(e50[t]) || !(aAvg[t] > 0)) return null;
      const f = new Array<number>(FEATURES.length).fill(0);
      f[0] = (trendAt[t] + 1) * 50;
      f[1] = r[t];
      const hi = knownHigh[t], lo = knownLow[t];
      f[2] = Number.isFinite(hi) && Number.isFinite(lo) && hi > lo ? clamp((c.close - lo) / (hi - lo), 0, 1) * 100 : 50;
      // regression channel over the last 100 closes
      const W = Math.min(100, t + 1);
      let sx = 0, sy = 0, sxy = 0, sxx = 0;
      for (let k = 0; k < W; k++) { const y = closes[t - W + 1 + k]; sx += k; sy += y; sxy += k * y; sxx += k * k; }
      const slope = (W * sxy - sx * sy) / (W * sxx - sx * sx || 1), icpt = (sy - slope * sx) / W;
      let sd = 0; for (let k = 0; k < W; k++) { const e = closes[t - W + 1 + k] - (icpt + slope * k); sd += e * e; }
      sd = Math.sqrt(sd / W) || 1e-9;
      f[3] = clamp((c.close - (icpt + slope * (W - 1))) / (2 * sd), -1, 1) * 50 + 50;
      f[4] = c.high > c.low ? ((c.close - c.low) / (c.high - c.low)) * 100 : 50;
      f[5] = clamp(a[t] / aAvg[t], 0, 2) * 50;
      const hr = new Date(c.time * 1000).getUTCHours();
      f[6] = (hr < 7 ? 0 : hr < 12 ? 1 : hr < 16 ? 2 : 3) * (100 / 3);
      f[7] = clamp((c.close - e50[t]) / a[t], -3, 3) * (50 / 3) + 50;
      const last = knownLast[t];
      let ret = 50;
      if (last === "high" && Number.isFinite(knownPrevLow[t]) && knownHigh[t] > knownPrevLow[t]) ret = clamp((knownHigh[t] - c.close) / (knownHigh[t] - knownPrevLow[t]), 0, 1) * 100;
      else if (last === "low" && Number.isFinite(knownPrevHigh[t]) && knownPrevHigh[t] > knownLow[t]) ret = clamp((c.close - knownLow[t]) / (knownPrevHigh[t] - knownLow[t]), 0, 1) * 100;
      f[8] = ret;
      let fv = 0;
      for (let j = Math.max(2, t - 20); j <= t && fv === 0; j++) {
        if (gap[j] === 0) continue;
        const bottom = gap[j] === 1 ? candles[j - 2].high : candles[j].high;
        const topP = gap[j] === 1 ? candles[j].low : candles[j - 2].low;
        let filled = false;
        for (let m = j + 1; m <= t; m++) { if (gap[j] === 1 ? candles[m].low <= bottom : candles[m].high >= topP) { filled = true; break; } }
        if (!filled) fv = gap[j];
      }
      f[9] = (fv + 1) * 50;
      return f;
    };
    const F: (number[] | null)[] = new Array(n).fill(null);
    for (let t = 0; t < n; t++) F[t] = feat(t);
    const sess = (t: number) => F[t]![6];
    const vote = (t: number): { prob: number; k: number } | null => {
      const cur = F[t]; if (!cur) return null;
      const from = Math.max(0, t - num(p, "db")), to = t - ahead - 1;
      const dist: { i: number; d: number }[] = [];
      for (let i = from; i <= to; i++) {
        const h = F[i]; if (!h) continue;
        let d = 0;
        for (let k = 0; k < on.length; k++) if (on[k]) d += Math.log(1 + Math.abs(cur[k] - h[k]));
        dist.push({ i, d });
      }
      if (dist.length < num(p, "k")) return null;
      dist.sort((x, y) => x.d - y.d);
      let bull = 0, bear = 0;
      for (const { i, d } of dist.slice(0, num(p, "k"))) {
        const sw = on[6] && sess(i) === sess(t) ? 1.5 : 1;
        const w = Math.exp(-d / num(p, "bw")) * sw;
        const fut = closes[i + ahead], now = closes[i];
        if (fut > now) bull += w; else if (fut < now) bear += w;
      }
      let prob = bull + bear > 0 ? (bull / (bull + bear)) * 100 : 50;
      // cool the vote near a swing level on the side it would run into (same 2-pip rule as the original)
      const pip = tick * 10 * 2;
      if (prob > 52 && Number.isFinite(knownHigh[t]) && Math.abs(candles[t].close - knownHigh[t]) <= pip) prob *= 0.4;
      else if (prob < 48 && Number.isFinite(knownLow[t]) && Math.abs(candles[t].close - knownLow[t]) <= pip) prob = 50 + (prob - 50) * 0.4;
      return { prob, k: Math.min(num(p, "k"), dist.length) };
    };
    const minP = num(p, "minProb");
    const modeOf = (pr: number) => (pr >= minP ? 1 : pr <= 100 - minP ? -1 : 0);
    const out: SetupSignal[] = [];
    const startT = Math.max(ahead + 30, n - num(p, "hist") - 1);
    let prevMode = 0;
    let lastVote: { prob: number; k: number } | null = null;
    for (let t = startT; t < n; t++) {
      const v = vote(t); if (!v) { prevMode = 0; continue; }
      if (t === n - 1) lastVote = v;
      const m = modeOf(v.prob);
      if (m !== 0 && m !== prevMode && a[t] > 0) {
        const side = m > 0 ? "BUY" : "SELL";
        const entry = candles[t].close;
        const risk = a[t] * num(p, "atrMult");
        const conf = m > 0 ? v.prob : 100 - v.prob;
        const s = makeSignal(candles[t], t, side, entry, side === "BUY" ? entry - risk : entry + risk, [num(p, "rr1"), num(p, "rr2"), num(p, "rr3")],
          [`${v.k} most similar past candles: ${conf.toFixed(0)}% went ${side === "BUY" ? "up" : "down"} within ${ahead} candles (weighted)`, `Stop = ${num(p, "atrMult")} × ATR(14)`], conf);
        if (s) out.push(s);
      }
      prevMode = m;
    }
    const L = n - 1;
    return {
      signals: out,
      state: [
        { label: "Similar-candle vote", value: lastVote ? `${lastVote.prob.toFixed(0)}% up · ${(100 - lastVote.prob).toFixed(0)}% down` : "n/a", tone: lastVote ? (lastVote.prob > 52 ? "bull" : lastVote.prob < 48 ? "bear" : "neutral") : "neutral" },
        { label: "Structure", value: trendAt[L] > 0 ? "Bullish ▲" : trendAt[L] < 0 ? "Bearish ▼" : "No break yet", tone: trendAt[L] > 0 ? "bull" : trendAt[L] < 0 ? "bear" : "neutral" },
        { label: "Features on", value: `${on.filter(Boolean).length} of ${FEATURES.length}` },
      ],
    };
  },
};
