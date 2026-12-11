import type { Candle, Swing, SwingLabel } from "./types.ts";

const REL_EPS = 1e-9;

/** -1 / 0 / 1 comparison that treats prices equal within a tiny relative tolerance as equal. */
function cmp(a: number, b: number): -1 | 0 | 1 {
  if (Math.abs(a - b) <= REL_EPS * Math.max(Math.abs(a), Math.abs(b))) return 0;
  return a > b ? 1 : -1;
}

/**
 * Fractal swing pivots.
 *
 *  swing HIGH at i : high[i] >  high[i-k] for k = 1..left   (strict on the left)
 *                    high[i] >= high[i+k] for k = 1..right  (non-strict on the right)
 *  swing LOW  at i : mirror image.
 *
 * Strict-left / non-strict-right means a plateau of equal highs yields exactly ONE pivot
 * (the first bar of the plateau), so results are unambiguous.
 *
 * `confirmedIndex = i + right`: the pivot only becomes known once `right` further candles have
 * CLOSED. A pivot's status depends only on candles i-left .. i+right, so adding more candles
 * later can never create, move or delete it (no repainting).
 *
 * Output is sorted by (index, high-before-low).
 */
export function findSwings(candles: Candle[], left: number, right: number): Swing[] {
  const L = Math.max(1, Math.floor(left));
  const R = Math.max(1, Math.floor(right));
  const n = candles.length;
  const out: Swing[] = [];
  for (let i = L; i + R < n; i++) {
    const c = candles[i];
    let isHigh = true;
    let isLow = true;
    for (let k = 1; k <= L && (isHigh || isLow); k++) {
      if (!(c.high > candles[i - k].high)) isHigh = false;
      if (!(c.low < candles[i - k].low)) isLow = false;
    }
    for (let k = 1; k <= R && (isHigh || isLow); k++) {
      if (!(c.high >= candles[i + k].high)) isHigh = false;
      if (!(c.low <= candles[i + k].low)) isLow = false;
    }
    if (isHigh) out.push({ index: i, time: c.time, price: c.high, type: "high", confirmedIndex: i + R });
    if (isLow) out.push({ index: i, time: c.time, price: c.low, type: "low", confirmedIndex: i + R });
  }
  return out;
}

/**
 * Attach HH/LH/EQH (highs) and HL/LL/EQL (lows) by comparing each pivot with the previous
 * pivot of the SAME type. The first pivot of each type has no label. Pure and causal:
 * a label depends only on that pivot and the one before it.
 */
export function labelSwings(swings: Swing[]): Swing[] {
  let prevHigh: Swing | null = null;
  let prevLow: Swing | null = null;
  return swings.map((s) => {
    const out: Swing = { ...s };
    if (s.type === "high") {
      if (prevHigh) {
        const r = cmp(s.price, prevHigh.price);
        out.label = (r > 0 ? "HH" : r < 0 ? "LH" : "EQH") as SwingLabel;
      }
      prevHigh = s;
    } else {
      if (prevLow) {
        const r = cmp(s.price, prevLow.price);
        out.label = (r > 0 ? "HL" : r < 0 ? "LL" : "EQL") as SwingLabel;
      }
      prevLow = s;
    }
    return out;
  });
}

/** Last confirmed swing of a given type (optionally only those confirmed at or before `atIndex`). */
export function lastSwing(swings: Swing[], type: "high" | "low", atIndex = Infinity): Swing | null {
  for (let i = swings.length - 1; i >= 0; i--) {
    const s = swings[i];
    if (s.type === type && s.confirmedIndex <= atIndex) return s;
  }
  return null;
}

/** Summarise the last two highs and last two lows, e.g. "HH+HL", "LH+LL", "HH+LL", "LH+HL". */
export function swingPattern(swings: Swing[]): string {
  let h: SwingLabel | undefined;
  let l: SwingLabel | undefined;
  for (let i = swings.length - 1; i >= 0 && (h === undefined || l === undefined); i--) {
    const s = swings[i];
    if (s.type === "high" && h === undefined && s.label) h = s.label;
    if (s.type === "low" && l === undefined && s.label) l = s.label;
  }
  if (h === undefined || l === undefined) return "insufficient";
  return `${h}+${l}`;
}
