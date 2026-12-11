import type { Candle, EngineOptions, StructureEvent, Swing, Zone } from "./types.ts";

/** Order-block candle may sit at most this many candles before the impulse's launch extreme. */
const OB_MAX_BACK = 3;
/** Padding (in ATR) added to both sides of a support/resistance cluster. */
const SR_PAD_ATR = 0.05;

/**
 * Follow a zone forward from the candle after it became known:
 *  - touchedIndex: first candle whose range re-enters the zone
 *  - broken: a candle CLOSED beyond the far side (zone invalidated; tracking stops)
 * Causal: the flags at the end of a series depend only on candles that exist.
 */
function trackMitigation(candles: Candle[], z: Zone): void {
  for (let j = z.index + 1; j < candles.length; j++) {
    const c = candles[j];
    if (z.direction === "BULL") {
      if (z.touchedIndex === undefined && c.low <= z.top) z.touchedIndex = j;
      if (c.close < z.bottom) {
        z.broken = true;
        return;
      }
    } else {
      if (z.touchedIndex === undefined && c.high >= z.bottom) z.touchedIndex = j;
      if (c.close > z.top) {
        z.broken = true;
        return;
      }
    }
  }
}

/**
 * Fair value gaps: three-candle imbalance.
 *   bullish: low[i]  > high[i-2]  -> gap = [high[i-2], low[i]]
 *   bearish: high[i] < low[i-2]   -> gap = [high[i], low[i-2]]
 * Gap must be at least `minAtr` x ATR[i]. The zone is known from candle i (the one that completes it).
 */
export function detectFvgs(candles: Candle[], atrArr: number[], minAtr: number): Zone[] {
  const zones: Zone[] = [];
  for (let i = 2; i < candles.length; i++) {
    const a = candles[i - 2];
    const m = candles[i - 1];
    const c = candles[i];
    const atrV = atrArr[i];
    if (!(atrV > 0)) continue;
    let z: Zone | null = null;
    if (c.low > a.high && c.low - a.high >= minAtr * atrV) {
      z = {
        kind: "FVG",
        direction: "BULL",
        bottom: a.high,
        top: c.low,
        anchor: Math.min(a.high, m.low),
        index: i,
        time: c.time,
        originIndex: i - 1,
        originTime: m.time,
        broken: false,
      };
    } else if (c.high < a.low && a.low - c.high >= minAtr * atrV) {
      z = {
        kind: "FVG",
        direction: "BEAR",
        top: a.low,
        bottom: c.high,
        anchor: Math.max(a.low, m.high),
        index: i,
        time: c.time,
        originIndex: i - 1,
        originTime: m.time,
        broken: false,
      };
    }
    if (z) {
      trackMitigation(candles, z);
      zones.push(z);
    }
  }
  return zones;
}

/**
 * Order blocks: for each structure break (BOS or CHOCH) take the last opposite-colour candle
 * before the impulse that produced the break.
 *
 *  - launch extreme m = lowest low (BULL) / highest high (BEAR) strictly between the broken swing
 *    and the breaking candle;
 *  - order-block candle = the last bearish (BULL) / bullish (BEAR) candle at or before m
 *    (at most OB_MAX_BACK candles back, never at or before the broken swing);
 *  - the impulse from that candle to the break must cover at least `minImpulseAtr` x ATR;
 *  - zone = full range of that candle; `anchor` = the launch extreme (SL goes beyond it).
 * The zone becomes known at the breaking candle, and mitigation is tracked only AFTER it.
 */
export function detectOrderBlocks(
  candles: Candle[],
  events: StructureEvent[],
  atrArr: number[],
  minImpulseAtr: number,
): Zone[] {
  const zones: Zone[] = [];
  const seen = new Set<string>();
  for (const e of events) {
    const b = e.index;
    const bull = e.direction === "BULL";
    const lo = e.swingIndex;
    let m = -1;
    for (let k = lo + 1; k < b; k++) {
      if (m === -1) m = k;
      else if (bull ? candles[k].low <= candles[m].low : candles[k].high >= candles[m].high) m = k;
    }
    if (m === -1) continue;
    let ob = -1;
    for (let k = m; k >= Math.max(lo + 1, m - OB_MAX_BACK); k--) {
      const c = candles[k];
      if (bull ? c.close < c.open : c.close > c.open) {
        ob = k;
        break;
      }
    }
    if (ob === -1) continue;
    const atrV = atrArr[b];
    if (!(atrV > 0)) continue;
    let ext = bull ? -Infinity : Infinity;
    for (let k = ob + 1; k <= b; k++) {
      ext = bull ? Math.max(ext, candles[k].high) : Math.min(ext, candles[k].low);
    }
    const impulse = bull ? ext - candles[ob].low : candles[ob].high - ext;
    if (impulse < minImpulseAtr * atrV) continue;
    const key = `${e.direction}:${ob}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const z: Zone = {
      kind: "OB",
      direction: e.direction,
      top: candles[ob].high,
      bottom: candles[ob].low,
      anchor: bull ? candles[m].low : candles[m].high,
      index: b,
      time: candles[b].time,
      originIndex: ob,
      originTime: candles[ob].time,
      broken: false,
    };
    trackMitigation(candles, z);
    zones.push(z);
  }
  return zones;
}

/**
 * Split a price-sorted chain of swings into clusters no wider than `tol`.
 * A chain that is too wide is cut at its largest gap (ties: the gap closest to the chain's centre),
 * recursively. Only price DIFFERENCES are used, so the result is identical for a market and its
 * upside-down mirror image (a greedy scan from the bottom would not be).
 */
function splitWide(pts: Swing[], tol: number, out: Swing[][]): void {
  if (pts.length < 2 || pts[pts.length - 1].price - pts[0].price <= tol) {
    out.push(pts);
    return;
  }
  const centre = (pts[0].price + pts[pts.length - 1].price) / 2;
  let cut = 1;
  let bestGap = -1;
  let bestOff = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const gap = pts[i].price - pts[i - 1].price;
    const off = Math.abs((pts[i].price + pts[i - 1].price) / 2 - centre);
    const tie = bestGap >= 0 && Math.abs(gap - bestGap) <= 1e-9 * Math.max(gap, bestGap);
    if (gap > bestGap && !tie) {
      cut = i;
      bestGap = gap;
      bestOff = off;
    } else if (tie && off < bestOff) {
      cut = i;
      bestOff = off;
    }
  }
  splitWide(pts.slice(0, cut), tol, out);
  splitWide(pts.slice(cut), tol, out);
}

/**
 * Support / resistance zones: 1-D clustering of recent swing prices.
 * Swings are sorted by price and chained while consecutive prices are at most `srTolAtr` x ATR apart;
 * chains wider than that tolerance are split (see splitWide). Clusters with at least
 * `srMinTouches` pivots become a zone, padded by SR_PAD_ATR on each side.
 * A zone whose midpoint is at or below `price` is support (BULL), otherwise resistance (BEAR).
 *
 * Unlike order blocks / FVGs these are a snapshot of the CURRENT picture, not events: they may
 * legitimately change as new swings appear.
 */
export function buildSrZones(
  candles: Candle[],
  swings: Swing[],
  atrV: number,
  price: number,
  o: EngineOptions,
): Zone[] {
  if (!(atrV > 0)) return [];
  const minIdx = candles.length - o.zoneLookback;
  const pts = swings
    .filter((s) => s.index >= minIdx)
    .slice()
    .sort((a, b) => a.price - b.price || a.index - b.index);
  const tol = o.srTolAtr * atrV;
  const pad = SR_PAD_ATR * atrV;
  const clusters: Swing[][] = [];
  let chain: Swing[] = [];
  for (const s of pts) {
    if (chain.length > 0 && s.price - chain[chain.length - 1].price > tol) {
      splitWide(chain, tol, clusters);
      chain = [];
    }
    chain.push(s);
  }
  if (chain.length > 0) splitWide(chain, tol, clusters);

  const zones: Zone[] = [];
  for (const cl of clusters) {
    if (cl.length < o.srMinTouches) continue;
    const lo = cl[0].price;
    const hi = cl[cl.length - 1].price;
    let newest = cl[0];
    let known = cl[0].confirmedIndex;
    for (const s of cl) {
      if (s.index > newest.index) newest = s;
      if (s.confirmedIndex > known) known = s.confirmedIndex;
    }
    const bottom = lo - pad;
    const top = hi + pad;
    const mid = (top + bottom) / 2;
    const bull = mid <= price;
    zones.push({
      kind: "SR",
      direction: bull ? "BULL" : "BEAR",
      top,
      bottom,
      anchor: bull ? bottom : top,
      index: known,
      time: candles[known].time,
      originIndex: newest.index,
      originTime: newest.time,
      broken: false,
      touches: cl.length,
    });
  }
  return zones;
}
