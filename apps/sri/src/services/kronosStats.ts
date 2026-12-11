/**
 * What the Kronos forecast paths say about ONE engine plan.
 *
 * Each path is a sampled future (open/high/low/close per candle) starting right after the last closed candle. For a
 * plan we replay every path the way the journal resolver does: a LIMIT entry must be reached first; once filled, a
 * candle that touches both the stop and the target counts as a STOP (the pessimistic rule). The result is "how many of
 * the sampled futures reach TP before SL". That is model output, not a probability the market will do it.
 */
import type { FcCandle } from "../server/forecastStore.ts";
import type { TradePlan } from "../engine/types.ts";

export interface PlanLike {
  /** the engine says BULL / BEAR; BUY / SELL are accepted as the same thing */
  direction: string;
  orderType: string;
  entry: number;
  stopLoss: number;
  takeProfit: number;
}

const isBuy = (d: string) => d === "BULL" || d === "BUY";

/** The engine's plan, judged against its FIRST target (TP1). */
export const toPlanLike = (p: TradePlan): PlanLike => ({ direction: p.direction, orderType: p.orderType, entry: p.entry, stopLoss: p.stopLoss, takeProfit: p.takeProfits[0] });

/**
 * A forecast belongs to the candle it was made from. Only a forecast made from the CURRENT last closed candle is applied to
 * the chart and to the plan; an older one is shown as outdated (its first steps are already history).
 */
export function forecastAlignment(asOfSec: number, intervalSec: number, lastCandleOpenSec: number): { elapsed: number; usable: boolean } {
  const elapsed = Math.round((lastCandleOpenSec - asOfSec) / intervalSec);
  return { elapsed, usable: elapsed <= 0 };
}

export type PathOutcome = "TP" | "SL" | "OPEN" | "NOFILL";

export function replayPath(path: FcCandle[], plan: PlanLike, lastClose: number): PathOutcome {
  const buy = isBuy(plan.direction);
  let filled = plan.orderType === "MARKET" || (buy ? lastClose <= plan.entry : lastClose >= plan.entry);
  for (const [, h, l] of path) {
    if (!filled) {
      if (buy ? l <= plan.entry : h >= plan.entry) filled = true; // a limit order fills when price trades through it
      else continue;
    }
    const hitSl = buy ? l <= plan.stopLoss : h >= plan.stopLoss;
    const hitTp = buy ? h >= plan.takeProfit : l <= plan.takeProfit;
    if (hitSl) return "SL"; // both in one candle: stop first
    if (hitTp) return "TP";
  }
  return filled ? "OPEN" : "NOFILL";
}

export interface PlanStats {
  paths: number;
  tp: number;
  sl: number;
  open: number;
  noFill: number;
  /** share of FILLED paths that reach TP before SL (null when nothing fills) */
  tpShare: number | null;
  verdict: "agrees" | "disagrees" | "mixed" | "no-fill";
}

/** Thresholds are deliberately plain. They are to be tuned from the evaluation job's results, not from feelings. */
export const AGREE_AT = 0.6;
export const DISAGREE_AT = 0.4;
export const MIN_FILLED_SHARE = 0.3;

export function analyzePlan(paths: FcCandle[][], plan: PlanLike, lastClose: number): PlanStats {
  const s: PlanStats = { paths: paths.length, tp: 0, sl: 0, open: 0, noFill: 0, tpShare: null, verdict: "no-fill" };
  for (const p of paths) {
    const o = replayPath(p, plan, lastClose);
    if (o === "TP") s.tp++; else if (o === "SL") s.sl++; else if (o === "OPEN") s.open++; else s.noFill++;
  }
  const filled = s.tp + s.sl + s.open;
  if (s.paths === 0 || filled / s.paths < MIN_FILLED_SHARE) return s;
  s.tpShare = s.tp / filled;
  s.verdict = s.tpShare >= AGREE_AT ? "agrees" : s.tpShare <= DISAGREE_AT ? "disagrees" : "mixed";
  return s;
}

const quantile = (sorted: number[], q: number) => {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
};

export interface Cone { median: number[]; lo: number[]; hi: number[] }

/** Median and the 20th–80th percentile band of the forecast CLOSE, step by step. */
export function closeCone(paths: FcCandle[][]): Cone | null {
  if (!paths.length) return null;
  const steps = paths[0].length;
  const median: number[] = [], lo: number[] = [], hi: number[] = [];
  for (let i = 0; i < steps; i++) {
    const col = paths.map((p) => p[i][3]).sort((a, b) => a - b);
    median.push(quantile(col, 0.5)); lo.push(quantile(col, 0.2)); hi.push(quantile(col, 0.8));
  }
  return { median, lo, hi };
}

/** share of paths that end above the last close */
export function upShare(paths: FcCandle[][], lastClose: number): number | null {
  if (!paths.length) return null;
  return paths.filter((p) => p[p.length - 1][3] > lastClose).length / paths.length;
}
