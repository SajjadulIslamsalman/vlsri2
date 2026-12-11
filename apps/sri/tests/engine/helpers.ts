import type { Candle } from "../../src/engine/index.ts";

/** Small deterministic PRNG so every property test is reproducible. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface WalkOptions {
  start?: number;
  vol?: number;
  drift?: number;
  t0?: number;
  step?: number;
}

/** Random-walk OHLC candles. Open = previous close, wicks extend both ways. */
export function randomWalk(seed: number, n: number, o: WalkOptions = {}): Candle[] {
  const { start = 4000, vol = 6, drift = 0, t0 = 1_700_000_000, step = 3600 } = o;
  const r = mulberry32(seed);
  const out: Candle[] = [];
  let p = start;
  for (let i = 0; i < n; i++) {
    const open = p;
    const close = open + (r() - 0.5) * 2 * vol + drift;
    const high = Math.max(open, close) + r() * vol * 0.6;
    const low = Math.min(open, close) - r() * vol * 0.6;
    out.push({ time: t0 + i * step, open, high, low, close });
    p = close;
  }
  return out;
}

/** Candles from explicit [open, high, low, close] rows. */
export function ohlc(rows: number[][], t0 = 1_700_000_000, step = 3600): Candle[] {
  return rows.map((r, i) => ({ time: t0 + i * step, open: r[0], high: r[1], low: r[2], close: r[3] }));
}

/** Zero-range candles (open = high = low = close = value): the cleanest way to hand-draw a path. */
export function flat(values: number[], t0 = 1_700_000_000, step = 3600): Candle[] {
  return values.map((v, i) => ({ time: t0 + i * step, open: v, high: v, low: v, close: v }));
}

/** Recursively assert there is no NaN / Infinity anywhere in a JSON-like value. */
export function findNonFinite(x: unknown, path = "$"): string | null {
  if (typeof x === "number") return Number.isFinite(x) ? null : path;
  if (Array.isArray(x)) {
    for (let i = 0; i < x.length; i++) {
      const r = findNonFinite(x[i], `${path}[${i}]`);
      if (r) return r;
    }
    return null;
  }
  if (x && typeof x === "object") {
    for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
      const r = findNonFinite(v, `${path}.${k}`);
      if (r) return r;
    }
  }
  return null;
}

/** Standard normal draw from a uniform PRNG (Box-Muller). */
export function gauss(r: () => number): number {
  const u = Math.max(r(), 1e-12);
  const v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/**
 * Candles aggregated from a fine-grained, driftless Gaussian random walk, so open / high / low / close
 * all come from ONE genuine martingale path (unlike `randomWalk`, whose wicks are independent noise).
 * Any rule that is free of look-ahead has expectancy <= 0 on this data.
 */
export function microWalk(seed: number, n: number, opts: { steps?: number; candleSd?: number; start?: number } = {}): Candle[] {
  const { steps = 60, candleSd = 6, start = 4000 } = opts;
  const r = mulberry32(seed);
  const sd = candleSd / Math.sqrt(steps);
  const out: Candle[] = [];
  let p = start;
  for (let i = 0; i < n; i++) {
    const open = p;
    let hi = p;
    let lo = p;
    for (let k = 0; k < steps; k++) {
      p += gauss(r) * sd;
      if (p > hi) hi = p;
      if (p < lo) lo = p;
    }
    out.push({ time: 1_700_000_000 + i * 3600, open, high: hi, low: lo, close: p });
  }
  return out;
}

/**
 * The engine's behaviour BEFORE the anti-false-signal gates (final-score gate, choppy-market filter, fresh-zone rule,
 * displacement). The statistical tests need many plans to mean anything, so they run with this set; the strict defaults are
 * covered by gates.test.ts.
 */
export const PERMISSIVE = {
  minFinalScore: 4,
  minEfficiencyRatio: 0,
  requireFreshZone: false,
  minSrEntryTouches: 2,
  displacementAtr: 0,
  fvgMinAtr: 0.1,
  maxEntryDistAtr: 1.5,
} as const;
