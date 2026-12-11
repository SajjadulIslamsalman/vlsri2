import type { Bias, ConfluenceItem, EngineOptions, StructureEvent, SweepEvent } from "./types.ts";

export interface BiasInput {
  trend: 1 | -1 | 0;
  lastEvent: StructureEvent | null;
  /** index of the last analysed (closed) candle */
  lastIndex: number;
  price: number;
  emaFast: number | null;
  emaSlow: number | null;
  rsi: number | null;
  sweeps: SweepEvent[];
  /**
   * false when the candle that made the latest structure break was small (no displacement): a close one tick beyond a swing
   * is not a break anyone traded. Such a break earns no point. Omitted = true (the pure scoring tests do not know candles).
   */
  lastEventDisplaced?: boolean;
  opts: EngineOptions;
}

export interface BiasResult {
  /** signed sum of the directional items: + favours longs, - favours shorts */
  net: number;
  items: ConfluenceItem[];
  warnings: string[];
}

/** |net| at or above this makes the bias BULLISH / BEARISH (a trade plan needs opts.minNetScoreForPlan). */
export const BIAS_THRESHOLD = 2;

export function biasFromNet(net: number): Bias {
  if (net >= BIAS_THRESHOLD) return "BULLISH";
  if (net <= -BIAS_THRESHOLD) return "BEARISH";
  return "NEUTRAL";
}

/**
 * Transparent, rule-based directional score. Every point is listed in `items`.
 * This is a checklist, NOT a probability: it says how many independent conditions agree,
 * nothing about the chance a trade wins.
 *
 *  structure trend           +-2   last close-break of a swing was up / down
 *  recent structure break    +-1   BOS or CHOCH within `eventRecencyBars`, made by a displacement candle
 *  momentum                  +-1   price > fast EMA > slow EMA (or the mirror) and/or RSI on the matching side of 50;
 *                                  EMA and RSI measure the same thing, so together they earn ONE point, not two
 *  recent liquidity sweep    +-1   latest sweep within `eventRecencyBars` whose swept level was NOT later closed through
 *
 * The conditions are related (a trend usually brings the EMA stack and RSI with it), so the checklist is a filter for obvious
 * disagreement, not proof of an edge. Maximum |net| before the entry zone is looked at: 5.
 */
export function scoreBias(i: BiasInput): BiasResult {
  const items: ConfluenceItem[] = [];
  const warnings: string[] = [];

  if (i.trend === 1) items.push({ label: "Structure trend is up (last close-break was above a swing high)", points: 2 });
  else if (i.trend === -1) items.push({ label: "Structure trend is down (last close-break was below a swing low)", points: -2 });

  if (i.lastEvent) {
    const age = i.lastIndex - i.lastEvent.index;
    if (age <= i.opts.eventRecencyBars) {
      const up = i.lastEvent.direction === "BULL";
      if (i.lastEventDisplaced === false) {
        warnings.push(`The latest ${i.lastEvent.type} ${up ? "up" : "down"} was made by a small candle (no displacement), so it earns no point`);
      } else {
        items.push({
          label: `Recent ${i.lastEvent.type} ${up ? "up" : "down"} (${age} bar${age === 1 ? "" : "s"} ago)`,
          points: up ? 1 : -1,
        });
      }
    }
  }

  let emaPts = 0;
  let rsiPts = 0;

  if (i.emaFast !== null && i.emaSlow !== null) {
    if (i.price > i.emaFast && i.emaFast > i.emaSlow) {
      emaPts = 1;
      items.push({ label: `Price above EMA${i.opts.emaFast}, which is above EMA${i.opts.emaSlow}`, points: 1 });
    } else if (i.price < i.emaFast && i.emaFast < i.emaSlow) {
      emaPts = -1;
      items.push({ label: `Price below EMA${i.opts.emaFast}, which is below EMA${i.opts.emaSlow}`, points: -1 });
    }
  }

  if (i.rsi !== null) {
    if (i.rsi > 70) warnings.push(`RSI(${i.opts.rsiPeriod}) is overbought (${i.rsi.toFixed(1)}): long entries are late / stretched`);
    else if (i.rsi < 30) warnings.push(`RSI(${i.opts.rsiPeriod}) is oversold (${i.rsi.toFixed(1)}): short entries are late / stretched`);
    else if (i.rsi > 50) { rsiPts = 1; items.push({ label: `RSI(${i.opts.rsiPeriod}) ${i.rsi.toFixed(1)} is in the bullish half`, points: 1 }); }
    else if (i.rsi < 50) { rsiPts = -1; items.push({ label: `RSI(${i.opts.rsiPeriod}) ${i.rsi.toFixed(1)} is in the bearish half`, points: -1 }); }
  }
  // EMA stack and the RSI half-line both just say "price has been rising/falling": count that fact once.
  if (emaPts !== 0 && emaPts === rsiPts) {
    items.push({ label: "EMA and RSI describe the same momentum: counted once, not twice", points: -emaPts });
  }

  // a sweep whose level was later CLOSED through is a breakout that worked, not a trap: it must not vote for a reversal
  const liveSweeps = i.sweeps.filter((x) => !x.failed);
  if (liveSweeps.length > 0) {
    const sw = liveSweeps[liveSweeps.length - 1];
    const age = i.lastIndex - sw.index;
    if (age <= i.opts.eventRecencyBars) {
      const bull = sw.direction === "BULL";
      items.push({
        label: `${bull ? "Sell-side" : "Buy-side"} liquidity sweep ${age} bar${age === 1 ? "" : "s"} ago (price closed back ${bull ? "above" : "below"} the swept swing)`,
        points: bull ? 1 : -1,
      });
    }
  }

  const net = items.reduce((s, it) => s + it.points, 0);
  return { net, items, warnings };
}
