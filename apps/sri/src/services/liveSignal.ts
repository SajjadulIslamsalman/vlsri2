/**
 * Live check of an engine plan against the REAL current price and the candle that is still forming. Pure.
 *
 * Why this exists: the engine reads CLOSED candles only, so its structure never repaints. That is right for finding the
 * setup, but a signal is only useful if it is still valid at the price you can trade NOW. A plan made on the last closed
 * candle can already be stale a few minutes later: price ran through the stop, ran away to the first target without ever
 * touching the entry, or the market entry became a chase. This module answers, for the live price:
 *
 *   WAIT       a limit order that price has not reached yet (the order is still good)
 *   NEAR       price is at the entry (limit) or a market entry still has real reward-to-risk
 *   TRIGGERED  price touched the entry and the idea is alive (in drawdown, above the stop)
 *   RUNNING    triggered and in profit, no target reached yet
 *   TARGET     one of the targets has been reached
 *   MISSED     price went to the first target without filling the entry, or a market entry would now be a chase
 *   INVALID    price traded through the stop
 *   EXPIRED    a limit order that has waited too long
 *
 * The candle that is still forming is used only for its high and low (did price touch the entry or the stop since the
 * signal?). It never feeds the engine, so the no-repaint rule is untouched.
 */
import type { TradePlan } from "../engine/index.ts";

export type LiveState = "WAIT" | "NEAR" | "TRIGGERED" | "RUNNING" | "TARGET" | "MISSED" | "INVALID" | "EXPIRED";

export interface LiveOptions {
  /** an entry within this many ATR of price counts as "near" */
  nearAtr: number;
  /** a market entry is refused when reward-to-risk to TP1, measured from the live price, is below this */
  minLiveRR: number;
  /** a limit order that has waited more than this many bars is stale */
  maxWaitBars: number;
  /** a spread above this share of the risk is a warning */
  maxSpreadShare: number;
}

export const LIVE_DEFAULTS: LiveOptions = { nearAtr: 0.35, minLiveRR: 1.2, maxWaitBars: 12, maxSpreadShare: 0.2 };

export interface LiveInput {
  plan: TradePlan;
  atr: number;
  /** open time (unix s) of the last CLOSED candle the plan was built on */
  asOfSec: number;
  intervalSec: number;
  nowSec: number;
  /** last real price */
  price: number;
  bid?: number | null;
  ask?: number | null;
  /** high / low of the candle that is still forming (since the signal); optional */
  formingHigh?: number | null;
  formingLow?: number | null;
  options?: Partial<LiveOptions>;
}

export interface LiveCheck {
  state: LiveState;
  /** a NEW order can still be placed for this plan (WAIT or NEAR) */
  tradable: boolean;
  headline: string;
  detail: string;
  /** distance from the live price to the entry in ATR; positive while the entry is still ahead of price, negative once price is past it */
  entryDistAtr: number;
  /** the order that can be placed now, or null */
  order: { type: "LIMIT" | "MARKET"; price: number } | null;
  /** reward-to-risk to TP1 if the order above fills at its price (null without an order) */
  rrNow: number | null;
  /** how many targets the live price / forming candle has reached (0..3) */
  targetsReached: 0 | 1 | 2 | 3;
  /** bars since the plan's candle */
  barsOld: number;
  /** spread as a share of the risk (null when bid/ask are unknown) */
  spreadShare: number | null;
  warnings: string[];
}

const r2 = (x: number) => Math.round(x * 100) / 100;
const fin = (x: number | null | undefined): x is number => typeof x === "number" && Number.isFinite(x);

export function evaluateLive(i: LiveInput): LiveCheck {
  const o: LiveOptions = { ...LIVE_DEFAULTS, ...(i.options ?? {}) };
  const { plan, atr, price } = i;
  const long = plan.direction === "BULL";
  const s = long ? 1 : -1;
  const [tp1, tp2, tp3] = plan.takeProfits;
  const sl = plan.stopLoss;
  const entry = plan.entry;
  const barsOld = i.intervalSec > 0 ? Math.max(0, Math.floor((i.nowSec - (i.asOfSec + i.intervalSec)) / i.intervalSec)) : 0;
  const warnings: string[] = [];

  // extremes seen since the signal: the forming candle plus the live price itself
  const hi = Math.max(price, fin(i.formingHigh) ? i.formingHigh : price);
  const lo = Math.min(price, fin(i.formingLow) ? i.formingLow : price);
  const favourable = long ? hi : lo; // best price in the plan's direction
  const adverse = long ? lo : hi; // worst price in the plan's direction

  const stopHit = long ? adverse <= sl : adverse >= sl;
  const entryTouched = plan.orderType === "MARKET" ? true : long ? adverse <= entry : adverse >= entry;
  const reached = (tp: number) => (long ? favourable >= tp : favourable <= tp);
  const targetsReached: 0 | 1 | 2 | 3 = reached(tp3) ? 3 : reached(tp2) ? 2 : reached(tp1) ? 1 : 0;

  // price relative to the entry, in ATR: positive = the entry is still ahead of price (price has to come to it)
  const entryDistAtr = atr > 0 ? r2(((price - entry) * s) / atr) : 0;
  const ask = fin(i.ask) ? i.ask : null;
  const bid = fin(i.bid) ? i.bid : null;
  const spread = ask !== null && bid !== null && ask > bid ? ask - bid : null;

  const make = (c: Partial<LiveCheck> & Pick<LiveCheck, "state" | "headline" | "detail">): LiveCheck => ({
    tradable: false,
    entryDistAtr,
    order: null,
    rrNow: null,
    targetsReached,
    barsOld,
    spreadShare: null,
    warnings,
    ...c,
  });
  const spreadShareFor = (px: number) => {
    const risk = Math.abs(px - sl);
    return spread !== null && risk > 0 ? r2(spread / risk) : null;
  };

  // 1. the stop has been traded through
  if (stopHit) {
    return make({
      state: "INVALID",
      headline: "INVALID: price traded through the stop",
      detail: `Price ${long ? "fell to" : "rose to"} ${adverse}, beyond the stop ${sl}. This setup is finished; wait for a new one.`,
    });
  }

  // 2. a pending order that price has already filled
  if (plan.orderType === "LIMIT" && entryTouched) {
    if (targetsReached > 0) {
      return make({
        state: "TARGET",
        headline: `TARGET ${targetsReached} reached`,
        detail: `The entry ${entry} was touched and price then reached TP${targetsReached}. The order is no longer available.`,
      });
    }
    const inProfit = (price - entry) * s >= 0;
    return make({
      state: inProfit ? "RUNNING" : "TRIGGERED",
      headline: inProfit ? "RUNNING: entry filled, in profit" : "TRIGGERED: entry filled, price is at the entry",
      detail: `Price touched the entry ${entry} (limit filled). Stop ${sl}, first target ${tp1}.`,
    });
  }

  // 3. price already ran to the first target without the entry being touched
  if (plan.orderType === "LIMIT" && reached(tp1)) {
    return make({
      state: "MISSED",
      headline: "MISSED: price reached the first target without filling the entry",
      detail: `The limit at ${entry} was never touched and price already hit TP1 ${tp1}. Do not chase it; wait for a new setup.`,
    });
  }

  // 4. a market plan: how is it from the live price?
  if (plan.orderType === "MARKET") {
    if (targetsReached > 0) {
      return make({
        state: "MISSED",
        headline: `MISSED: price already reached TP${targetsReached}`,
        detail: `The setup was built at ${entry}; price has since reached TP${targetsReached}. There is no room left from here.`,
      });
    }
    const px = long ? (ask ?? price) : (bid ?? price); // a buyer pays the ask, a seller gets the bid
    const risk = (px - sl) * s;
    const reward = (tp1 - px) * s;
    const rrNow = risk > 0 ? r2(reward / risk) : null;
    const moved = atr > 0 ? r2(((price - entry) * s) / atr) : 0;
    if (rrNow === null || rrNow < o.minLiveRR) {
      return make({
        state: "MISSED",
        headline: `MISSED: price moved ${moved} ATR since the signal`,
        detail: `Entering at ${px} now leaves ${rrNow === null ? "no" : rrNow.toFixed(2)}R to the first target (minimum ${o.minLiveRR}R). The better price has gone; wait for a pullback or a new setup.`,
        rrNow,
      });
    }
    const share = spreadShareFor(px);
    if (share !== null && share > o.maxSpreadShare) warnings.push(`The spread is ${(share * 100).toFixed(0)}% of the risk: costs eat a large part of the reward`);
    return make({
      state: "NEAR",
      tradable: true,
      headline: "READY: enter at the market now",
      detail: `Price is at the entry zone. From ${px}: risk to the stop ${r2(Math.abs(px - sl))}, ${rrNow.toFixed(2)}R to the first target.`,
      order: { type: "MARKET", price: px },
      rrNow,
      spreadShare: share,
    });
  }

  // 5. a limit order that is still waiting
  if (barsOld > o.maxWaitBars) {
    return make({
      state: "EXPIRED",
      headline: `EXPIRED: waiting ${barsOld} bars without a fill`,
      detail: `A limit order that price has not reached for ${barsOld} bars (limit ${o.maxWaitBars}) is stale. Price may have changed the structure; wait for a fresh signal.`,
    });
  }
  const share = spreadShareFor(entry);
  if (share !== null && share > o.maxSpreadShare) warnings.push(`The spread is ${(share * 100).toFixed(0)}% of the risk: costs eat a large part of the reward`);
  const rrLimit = plan.rr[0];
  const near = atr > 0 && entryDistAtr <= o.nearAtr;
  const distText = atr > 0 ? `${entryDistAtr.toFixed(2)} ATR` : `${r2(Math.abs(price - entry))}`;
  return make({
    state: near ? "NEAR" : "WAIT",
    tradable: true,
    headline: near ? "NEAR: price is at the entry, the limit order is live" : `WAIT: price is ${distText} from the entry`,
    detail: near
      ? `Place the limit at ${entry}; stop ${sl}, first target ${tp1} (${rrLimit}R).`
      : `Price has to ${long ? "fall" : "rise"} ${r2(Math.abs(price - entry))} to the entry ${entry}. Place the limit and wait; it expires after ${o.maxWaitBars} bars.`,
    order: { type: "LIMIT", price: entry },
    rrNow: rrLimit,
    spreadShare: share,
  });
}

/** Short colour hint for the UI. */
export function liveTone(state: LiveState): "good" | "info" | "warn" | "bad" {
  if (state === "NEAR" || state === "RUNNING") return "good";
  if (state === "WAIT" || state === "TRIGGERED") return "info";
  if (state === "TARGET") return "warn";
  return "bad"; // MISSED, INVALID, EXPIRED
}
