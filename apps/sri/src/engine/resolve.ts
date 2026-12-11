import type { Candle, Direction } from "./types.ts";

/** The part of a TradePlan the resolver needs (so journal entries can be resolved too). */
export interface ResolvablePlan {
  direction: Direction;
  orderType: "MARKET" | "LIMIT";
  entry: number;
  stopLoss: number;
  takeProfits: ReadonlyArray<number>;
}

export interface ResolveOptions {
  /** which take-profit decides a WIN (1 = TP1, 2 = TP2, 3 = TP3). Default 1. */
  target?: 1 | 2 | 3;
  /** a LIMIT order that has not filled after this many candles is cancelled. Default 48. */
  maxWaitBars?: number;
  /** a filled trade still open after this many candles (fill candle included) is closed at that candle's close. Default: never. */
  maxHoldBars?: number;
  /**
   * First candle to consider (default 0). Lets a caller keep one big candle array and resolve a plan
   * against "everything after the signal candle" without copying; returned indexes are always
   * indexes into the array that was passed in.
   */
  start?: number;
}

/**
 *  PENDING     limit not filled yet (or market not started) and nothing ended it - ask again with more candles
 *  NOT_FILLED  limit cancelled: it was not filled within `maxWaitBars` candles
 *  OPEN        filled, neither stop nor target reached yet
 *  WIN / LOSS  target / stop reached
 *  TIMEOUT     closed at market after `maxHoldBars`
 *  INVALID     the plan's levels are inconsistent (nothing was evaluated)
 */
export type ResolveStatus = "PENDING" | "NOT_FILLED" | "OPEN" | "WIN" | "LOSS" | "TIMEOUT" | "INVALID";

export interface Resolution {
  status: ResolveStatus;
  target: 1 | 2 | 3;
  /** indexes refer to the `candles` array passed in */
  filledIndex: number | null;
  filledTime: number | null;
  /** candle on which the trade ended (exit / cancellation); null while PENDING / OPEN */
  endIndex: number | null;
  exitPrice: number | null;
  /** realised R multiple at exit (loss = -1 unless a gap made it worse); null unless WIN / LOSS / TIMEOUT */
  r: number | null;
  /** the deciding candle touched both the stop and the target; the stop was assumed first */
  ambiguous: boolean;
  /** best / worst excursion (in R) seen while the trade was open */
  mfeR: number;
  maeR: number;
  reason: string;
}

/**
 * Decide what happened to a trade plan, using ONLY candles that come after the analysis candle.
 *
 * The rules are deliberately pessimistic, because OHLC candles hide the order of events inside a bar:
 *  - MARKET entries fill at the plan's entry at the start of the first candle supplied;
 *  - LIMIT entries fill on the first candle whose range touches the entry price (at the limit price);
 *  - on the candle that fills a limit, only the adverse side counts: a stop touched there is a LOSS, and a
 *    target counts only if that candle CLOSED beyond it (the close proves price got there after the fill;
 *    a mere high may have happened before the fill);
 *  - if a candle touches both stop and target the stop wins and `ambiguous` is set;
 *  - a candle that GAPS through the stop exits at its open (R below -1), one that gaps through the
 *    target exits at the target price (no free extra profit);
 *  - a pending limit simply waits (targets of a pullback entry can lie behind the current price, so
 *    "target reached before the fill" is not a meaningful cancel rule) until it fills or `maxWaitBars` runs out.
 *
 * Pure and causal: the result for a prefix of candles equals the result for the full series as long
 * as the trade had already ended inside the prefix.
 */
export function resolveTrade(plan: ResolvablePlan, candles: ReadonlyArray<Candle>, opts: ResolveOptions = {}): Resolution {
  const target = opts.target === 2 || opts.target === 3 ? opts.target : 1;
  const maxWait = opts.maxWaitBars !== undefined && opts.maxWaitBars >= 0 ? opts.maxWaitBars : 48;
  const maxHold = opts.maxHoldBars !== undefined && opts.maxHoldBars >= 1 ? opts.maxHoldBars : Infinity;
  const start = opts.start !== undefined && opts.start >= 0 ? Math.floor(opts.start) : 0;
  // a journal entry is read back from storage: a damaged one must come out as INVALID, never as a thrown error
  const planOk = plan !== null && typeof plan === "object" && Array.isArray(plan.takeProfits);
  const long = planOk && plan.direction === "BULL";
  const sgn = long ? 1 : -1;
  const tp = planOk ? plan.takeProfits[target - 1] : NaN;
  const risk = planOk ? Math.abs(plan.entry - plan.stopLoss) : NaN;

  const base: Resolution = {
    status: "PENDING",
    target,
    filledIndex: null,
    filledTime: null,
    endIndex: null,
    exitPrice: null,
    r: null,
    ambiguous: false,
    mfeR: 0,
    maeR: 0,
    reason: "Waiting for price",
  };
  const levelsOk =
    planOk &&
    Number.isFinite(plan.entry) &&
    Number.isFinite(plan.stopLoss) &&
    Number.isFinite(tp) &&
    risk > 0 &&
    (long ? plan.stopLoss < plan.entry && tp > plan.entry : plan.stopLoss > plan.entry && tp < plan.entry);
  if (!levelsOk) return { ...base, status: "INVALID", reason: "Entry / stop / target are inconsistent for this direction" };

  const rOf = (price: number) => (sgn * (price - plan.entry)) / risk;
  const res = base;
  let filledIdx = -1;

  for (let i = start; i < candles.length; i++) {
    const c = candles[i];
    let fillCandle = false;

    if (filledIdx === -1) {
      if (plan.orderType === "MARKET") {
        filledIdx = i;
      } else {
        if (i - start >= maxWait) {
          return { ...res, status: "NOT_FILLED", endIndex: i, reason: `Limit not filled within ${maxWait} candles` };
        }
        const touched = long ? c.low <= plan.entry : c.high >= plan.entry;
        if (!touched) continue;
        filledIdx = i;
        fillCandle = true;
      }
      res.filledIndex = i;
      res.filledTime = c.time;
    }

    // excursions while the trade is open (fill candle: adverse side only)
    const worst = long ? c.low : c.high;
    const best = long ? c.high : c.low;
    res.maeR = Math.min(res.maeR, rOf(worst));
    if (!fillCandle) res.mfeR = Math.max(res.mfeR, rOf(best));

    const slHit = long ? c.low <= plan.stopLoss : c.high >= plan.stopLoss;
    const tpHit = fillCandle ? (long ? c.close >= tp : c.close <= tp) : long ? c.high >= tp : c.low <= tp;

    // gaps: the stop fills at the (worse) open, the target never better than its own price
    if (long ? c.open <= plan.stopLoss : c.open >= plan.stopLoss) {
      return { ...res, status: "LOSS", endIndex: i, exitPrice: c.open, r: rOf(c.open), reason: "Gapped through the stop" };
    }
    if (!fillCandle && (long ? c.open >= tp : c.open <= tp)) {
      return { ...res, status: "WIN", endIndex: i, exitPrice: tp, r: rOf(tp), reason: `Gapped through TP${target}` };
    }
    if (slHit) {
      return {
        ...res,
        status: "LOSS",
        endIndex: i,
        exitPrice: plan.stopLoss,
        r: -1,
        ambiguous: tpHit,
        reason: tpHit ? `Candle touched both stop and TP${target}; stop assumed first` : "Stop-loss hit",
      };
    }
    if (tpHit) {
      return { ...res, status: "WIN", endIndex: i, exitPrice: tp, r: rOf(tp), reason: `TP${target} hit` };
    }
    if (i - filledIdx + 1 >= maxHold) {
      return { ...res, status: "TIMEOUT", endIndex: i, exitPrice: c.close, r: rOf(c.close), reason: `Closed at market after ${maxHold} candles` };
    }
  }

  if (filledIdx === -1) return { ...res, status: "PENDING", reason: "Limit order not filled yet" };
  return { ...res, status: "OPEN", reason: "In the trade; stop and target not reached yet" };
}
