import type { Candle } from "../types.ts";
import { atr, ema, rsi, findSwings } from "../index.ts";
import { flag, num } from "./common.ts";
import type { InputDef, Params, Quality, QualityCheck, SetupDef, SetupResult, SetupSignal } from "./types.ts";

/** Inputs every setup gets: the AI entry check. */
export const SMART_INPUTS: InputDef[] = [
  { key: "smart", label: "AI entry check", kind: "bool", def: true, group: "AI entry check", hint: "Only let a signal through when the market around it looks right" },
  { key: "minScore", label: "Minimum score (0-100)", kind: "int", def: 65, min: 20, max: 100, group: "AI entry check" },
  { key: "trendRule", label: "Only with the big trend", kind: "bool", def: true, group: "AI entry check" },
  { key: "roomRule", label: "Need room to TP1", kind: "bool", def: true, group: "AI entry check" },
  { key: "minRr", label: "Minimum reward at TP1 (× risk)", kind: "float", def: 1.5, min: 0, max: 5, step: 0.1, group: "AI entry check", hint: "Blocks a signal whose first target is closer than this. 0 = off" },
  { key: "minStopAtr", label: "Minimum stop size (ATR)", kind: "float", def: 1, min: 0, max: 3, step: 0.1, group: "AI entry check", hint: "A stop tighter than normal noise is hit by an ordinary wick. 0 = off" },
];

const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);

/**
 * The AI entry check. For each raw signal it looks ONLY at candles up to the signal candle (no repaint) and answers six
 * plain questions with real numbers. The score is the weighted share of checks that pass. It is a checklist, not a
 * probability of winning. Not covered: news and spreads (use the calendar and your broker for those).
 */
export function assess(candles: Candle[], s: SetupSignal, p: Params, ctx: PrepCtx): Quality {
  const i = s.index;
  const buy = s.side === "BUY";
  const c = candles[i];
  const checks: QualityCheck[] = [];
  // `hard` = the toggle in the settings says "need" / "only", so a failure blocks the signal outright instead of costing a few points
  const add = (label: string, pass: boolean, detail: string, weight: number, enabled = true, hard = false) => { if (enabled) checks.push({ label, pass, detail, weight, ...(hard ? { hard: true } : {}) }); };
  const a = ctx.atr[i];
  const trendOn = flag(p, "trendRule");

  const big = ctx.slowEma[i];
  if (Number.isFinite(big)) {
    const side = buy ? c.close > big : c.close < big;
    add("Big trend", side, `Price ${c.close > big ? "above" : "below"} the ${ctx.slowLen}-candle average`, 25, trendOn, true);
  }
  const mid = ctx.midEma[i], midPrev = ctx.midEma[Math.max(0, i - 5)];
  if (Number.isFinite(mid) && Number.isFinite(midPrev)) {
    const up = mid > midPrev;
    add("Medium trend", buy ? up && c.close > mid : !up && c.close < mid, `EMA 50 is ${up ? "rising" : "falling"}, price ${c.close > mid ? "above" : "below"} it`, 15, trendOn);
  }
  const avgAtr = avg(ctx.atr.slice(Math.max(0, i - 49), i + 1).filter(Number.isFinite));
  if (a > 0 && avgAtr > 0) {
    const r = a / avgAtr;
    add("Volatility normal", r >= 0.5 && r <= 2.5, `ATR is ${r.toFixed(1)}× its 50-candle average (ok between 0.5 and 2.5)`, 15);
  }
  const e20 = ctx.fastEma[i];
  if (a > 0 && Number.isFinite(e20)) {
    const stretch = Math.abs(c.close - e20) / a;
    const rs = ctx.rsi[i];
    const rsOk = !Number.isFinite(rs) || (buy ? rs <= 75 : rs >= 25);
    add("Not chasing", stretch <= 2.5 && rsOk, `Price is ${stretch.toFixed(1)} ATR from EMA 20${Number.isFinite(rs) ? `, RSI ${rs.toFixed(0)}` : ""}`, 15);
  }
  // room: nearest opposing swing known at the signal candle must not sit inside the first target
  {
    const tp1Dist = Math.abs(s.tp1 - s.entry);
    let nearest = Infinity;
    for (const sw of ctx.swings) {
      if (sw.confirmedIndex > i) continue;
      if (buy && sw.type === "high" && sw.price > s.entry) nearest = Math.min(nearest, sw.price - s.entry);
      if (!buy && sw.type === "low" && sw.price < s.entry) nearest = Math.min(nearest, s.entry - sw.price);
    }
    add("Room to TP1", nearest >= tp1Dist, nearest === Infinity ? "No swing level in the way" : `Nearest swing ${(nearest / tp1Dist).toFixed(1)}× the distance to TP1`, 20, flag(p, "roomRule"), true);
  }
  if (a > 0) {
    const risk = Math.abs(s.entry - s.sl) / a;
    add("Stop size sensible", risk >= 0.5 && risk <= 4, `Stop is ${risk.toFixed(1)} ATR away (ok between 0.5 and 4)`, 10);
    // hard floors (weight 0: they never move the score, they only block): a stop inside normal noise and a target that pays
    // less than it risks are the two geometry faults that turn a fair entry into a losing trade
    const minStop = num(p, "minStopAtr");
    add("Stop not inside the noise", risk >= minStop - 1e-9, `Stop is ${risk.toFixed(2)} ATR (needs at least ${minStop})`, 0, minStop > 0, true);
  }
  const riskPx = Math.abs(s.entry - s.sl);
  const minRr = num(p, "minRr");
  if (riskPx > 0) {
    const rr = Math.abs(s.tp1 - s.entry) / riskPx;
    add("Reward at TP1", rr >= minRr - 1e-9, `TP1 pays ${rr.toFixed(2)}R for 1R of risk (needs at least ${minRr}R)`, 0, minRr > 0, true);
  }
  const total = checks.reduce((x, y) => x + y.weight, 0);
  const got = checks.filter((x) => x.pass).reduce((x, y) => x + y.weight, 0);
  const score = total > 0 ? Math.round((got / total) * 100) : 0;
  const blockedBy = checks.filter((x) => x.hard && !x.pass).map((x) => x.label);
  return { score, checks, approved: checks.length > 0 && score >= num(p, "minScore") && blockedBy.length === 0, blockedBy };
}

export interface PrepCtx { atr: number[]; slowEma: number[]; slowLen: number; midEma: number[]; fastEma: number[]; rsi: number[]; swings: ReturnType<typeof findSwings> }

export function prep(candles: Candle[]): PrepCtx {
  const closes = candles.map((c) => c.close);
  const slowLen = candles.length >= 260 ? 200 : candles.length >= 130 ? 100 : 0;
  return {
    atr: atr(candles, 14),
    slowEma: slowLen ? ema(closes, slowLen) : new Array<number>(candles.length).fill(Number.NaN),
    slowLen,
    midEma: ema(closes, 50),
    fastEma: ema(closes, 20),
    rsi: rsi(closes, 14),
    swings: findSwings(candles, 5, 5),
  };
}

/** Wrap a base setup: same signals, plus the AI entry check on each one. */
export function withSmart(base: SetupDef): SetupDef {
  return {
    ...base,
    inputs: [...base.inputs, ...SMART_INPUTS],
    run(candles: Candle[], p: Params): SetupResult {
      const res = base.run(candles, p);
      if (!flag(p, "smart") || res.signals.length === 0) return res;
      const ctx = prep(candles);
      return { ...res, signals: res.signals.map((s) => ({ ...s, quality: assess(candles, s, p, ctx) })) };
    },
  };
}

export const isApproved = (s: SetupSignal) => !s.quality || s.quality.approved;
