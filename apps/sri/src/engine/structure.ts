import type { Candle, Direction, StructureEvent, Swing, SweepEvent } from "./types.ts";

/**
 * For every swing: index of the first candle AFTER its confirmation whose CLOSE is beyond the
 * swing price (above a high / below a low), or -1 if it is still unbroken.
 * (Closes between the pivot and its confirmation can never be beyond it, by definition of a pivot.)
 */
export function swingBreakIndexes(candles: Candle[], swings: Swing[]): number[] {
  const n = candles.length;
  return swings.map((s) => {
    for (let t = s.confirmedIndex + 1; t < n; t++) {
      const close = candles[t].close;
      if (s.type === "high" ? close > s.price : close < s.price) return t;
    }
    return -1;
  });
}

export interface StructureResult {
  events: StructureEvent[];
  /** +1 = last break was upward, -1 = downward, 0 = no break yet */
  trend: 1 | -1 | 0;
}

/**
 * Causal BOS / CHoCH state machine.
 *
 * Walking forward one closed candle at a time:
 *  1. swings whose confirmedIndex has been reached become "known"; the most recent known swing
 *     high / low is the reference level on each side;
 *  2. a candle whose CLOSE is beyond the reference high (low) breaks structure - once per level;
 *  3. the first break defines the trend and is labelled BOS; a break in the direction of the
 *     current trend is a BOS (continuation), a break against it is a CHOCH (reversal).
 *
 * Only candles <= t and swings confirmed <= t are consulted at step t, so the event list of a
 * prefix of the series is always a prefix of the event list of the full series.
 */
export function detectStructure(candles: Candle[], swings: Swing[]): StructureResult {
  const events: StructureEvent[] = [];
  const n = candles.length;
  let ptr = 0;
  let refHigh: Swing | null = null;
  let refLow: Swing | null = null;
  let highBroken = false;
  let lowBroken = false;
  let trend: 1 | -1 | 0 = 0;

  for (let t = 0; t < n; t++) {
    while (ptr < swings.length && swings[ptr].confirmedIndex <= t) {
      const s = swings[ptr++];
      if (s.type === "high") {
        refHigh = s;
        highBroken = false;
      } else {
        refLow = s;
        lowBroken = false;
      }
    }
    const c = candles[t];
    if (refHigh !== null && !highBroken && c.close > refHigh.price) {
      highBroken = true;
      events.push({
        type: trend === -1 ? "CHOCH" : "BOS",
        direction: "BULL",
        index: t,
        time: c.time,
        level: refHigh.price,
        swingIndex: refHigh.index,
      });
      trend = 1;
    }
    if (refLow !== null && !lowBroken && c.close < refLow.price) {
      lowBroken = true;
      events.push({
        type: trend === 1 ? "CHOCH" : "BOS",
        direction: "BEAR",
        index: t,
        time: c.time,
        level: refLow.price,
        swingIndex: refLow.index,
      });
      trend = -1;
    }
  }
  return { events, trend };
}

/**
 * Liquidity sweeps: a candle's WICK pokes beyond a confirmed, still-unbroken swing level but the
 * candle CLOSES back on the original side.
 *   high swing swept -> BEAR sweep (buy-side liquidity taken)
 *   low  swing swept -> BULL sweep (sell-side liquidity taken)
 * Each swing is swept at most once (its first wick-through). When one candle sweeps several swings
 * on the same side, a single event is emitted for the deepest level.
 *
 * `minSwingIndex` skips swings older than that candle index (bounds the work and the relevance).
 */
export function detectSweeps(
  candles: Candle[],
  swings: Swing[],
  breakIdx: number[],
  minSwingIndex = 0,
): SweepEvent[] {
  const n = candles.length;
  type Hit = { t: number; dir: Direction; swing: Swing; failed: boolean };
  const hits: Hit[] = [];
  for (let si = 0; si < swings.length; si++) {
    const s = swings[si];
    if (s.index < minSwingIndex) continue;
    const end = breakIdx[si] === -1 ? n : breakIdx[si];
    for (let t = s.confirmedIndex + 1; t < end; t++) {
      const c = candles[t];
      if (s.type === "high" ? c.high > s.price : c.low < s.price) {
        // t < break index, so close is still on the original side => genuine sweep
        hits.push({ t, dir: s.type === "high" ? "BEAR" : "BULL", swing: s, failed: breakIdx[si] !== -1 });
        break;
      }
    }
  }
  const best = new Map<string, Hit>();
  for (const h of hits) {
    const key = `${h.t}:${h.dir}`;
    const cur = best.get(key);
    if (!cur) {
      best.set(key, h);
    } else {
      const deeper = h.dir === "BEAR" ? h.swing.price > cur.swing.price : h.swing.price < cur.swing.price;
      if (deeper) best.set(key, h);
    }
  }
  const out: SweepEvent[] = [];
  for (const h of best.values()) {
    out.push({
      direction: h.dir,
      index: h.t,
      time: candles[h.t].time,
      level: h.swing.price,
      swingIndex: h.swing.index,
      failed: h.failed,
    });
  }
  out.sort((a, b) => a.index - b.index || (a.direction < b.direction ? -1 : 1));
  return out;
}
