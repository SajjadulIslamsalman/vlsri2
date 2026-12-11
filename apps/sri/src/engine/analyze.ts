import type {
  Candle,
  ConfluenceItem,
  Direction,
  EngineOptions,
  StructureEvent,
  SweepEvent,
  TechnicalReport,
  TradePlan,
  Zone,
} from "./types.ts";
import { closedOnly, normalizeCandles } from "./candles.ts";
import { atr as atrSeries, efficiencyRatio, ema as emaSeries, rsi as rsiSeries } from "./indicators.ts";
import { findSwings, labelSwings, lastSwing, swingPattern } from "./swings.ts";
import { detectStructure, detectSweeps, swingBreakIndexes } from "./structure.ts";
import { buildSrZones, detectFvgs, detectOrderBlocks } from "./zones.ts";
import { biasFromNet, scoreBias } from "./bias.ts";
import { buildPlan, decimalsForPrice, roundTo } from "./plan.ts";

export const DEFAULT_OPTIONS: EngineOptions = {
  swingLeft: 3,
  swingRight: 3,
  atrPeriod: 14,
  emaFast: 21,
  emaSlow: 50,
  rsiPeriod: 14,
  minBars: 80,
  maxBars: 500,
  // Stops and targets are sized to the market's real movement, not to noise. A stop of half an ATR (the old default) is
  // hit by an ordinary wick, and a first target of 1R on such a stop is only half an ATR away. The stop now sits a full
  // ATR from the entry at least, targets go in front of real structure and start at 1.5R (see plan.ts, pickTargets).
  rr: [1.5, 2.5, 4],
  slBufferAtr: 0.35,
  minRiskAtr: 1,
  maxRiskAtr: 3,
  maxEntryDistAtr: 1.5,
  decimals: 2,
  fvgMinAtr: 0.25,
  obMinImpulseAtr: 1.0,
  zoneLookback: 150,
  eventRecencyBars: 12,
  srTolAtr: 0.35,
  srMinTouches: 2,
  minNetScoreForPlan: 4,
  minTp1R: 1.5,
  blockedRoomR: 1,
  maxTargetAtr: 8,
  targetBufferAtr: 0.1,
  blockCounterTrend: true,
  // Anti-false-signal gates (see docs/SIGNALS.md). They are deliberately strict: a skipped trade costs nothing, a bad one costs
  // a full R. The numbers are NOT fitted to real data yet - tune them with the backtest harness before trusting them.
  minFinalScore: 5,
  minEfficiencyRatio: 0.25,
  regimeBars: 20,
  requireFreshZone: true,
  minSrEntryTouches: 3,
  displacementAtr: 1.0,
};

export interface AnalyzeContext {
  /** candle length in seconds; inferred from the data when omitted */
  intervalSec?: number;
  /**
   * Current unix time in seconds. When given, candles that have not finished yet
   * (open time + interval > now) are discarded before analysis. When omitted the caller
   * promises that every candle passed in is already closed.
   */
  nowSec?: number;
}

/** Median of positive gaps between consecutive candle open times (robust to weekend gaps). */
export function inferIntervalSec(candles: Candle[]): number {
  const diffs: number[] = [];
  for (let i = Math.max(1, candles.length - 200); i < candles.length; i++) {
    const d = candles[i].time - candles[i - 1].time;
    if (d > 0) diffs.push(d);
  }
  if (diffs.length === 0) return 0;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)];
}

const posInt = (x: unknown, d: number): number =>
  typeof x === "number" && Number.isFinite(x) && x >= 1 ? Math.floor(x) : d;
const posNum = (x: unknown, d: number): number => (typeof x === "number" && Number.isFinite(x) && x > 0 ? x : d);

/** Merge user options over the defaults and repair anything nonsensical (never throws). */
function mergeOptions(user: Partial<EngineOptions>): EngineOptions {
  const d = DEFAULT_OPTIONS;
  const u: Partial<EngineOptions> = user ?? {};
  const rrOk =
    Array.isArray(u.rr) &&
    u.rr.length === 3 &&
    u.rr.every((x) => typeof x === "number" && Number.isFinite(x) && x > 0) &&
    u.rr[0] < u.rr[1] &&
    u.rr[1] < u.rr[2];
  return {
    swingLeft: posInt(u.swingLeft, d.swingLeft),
    swingRight: posInt(u.swingRight, d.swingRight),
    atrPeriod: posInt(u.atrPeriod, d.atrPeriod),
    emaFast: posInt(u.emaFast, d.emaFast),
    emaSlow: posInt(u.emaSlow, d.emaSlow),
    rsiPeriod: posInt(u.rsiPeriod, d.rsiPeriod),
    minBars: posInt(u.minBars, d.minBars),
    maxBars: posInt(u.maxBars, d.maxBars),
    rr: rrOk ? ([u.rr![0], u.rr![1], u.rr![2]] as [number, number, number]) : ([...d.rr] as [number, number, number]),
    slBufferAtr: typeof u.slBufferAtr === "number" && Number.isFinite(u.slBufferAtr) && u.slBufferAtr >= 0 ? u.slBufferAtr : d.slBufferAtr,
    minRiskAtr: posNum(u.minRiskAtr, d.minRiskAtr),
    maxRiskAtr: posNum(u.maxRiskAtr, d.maxRiskAtr),
    maxEntryDistAtr: posNum(u.maxEntryDistAtr, d.maxEntryDistAtr),
    decimals:
      typeof u.decimals === "number" && Number.isFinite(u.decimals) ? Math.max(0, Math.min(8, Math.floor(u.decimals))) : -1,
    fvgMinAtr: typeof u.fvgMinAtr === "number" && Number.isFinite(u.fvgMinAtr) && u.fvgMinAtr >= 0 ? u.fvgMinAtr : d.fvgMinAtr,
    obMinImpulseAtr:
      typeof u.obMinImpulseAtr === "number" && Number.isFinite(u.obMinImpulseAtr) && u.obMinImpulseAtr >= 0
        ? u.obMinImpulseAtr
        : d.obMinImpulseAtr,
    zoneLookback: posInt(u.zoneLookback, d.zoneLookback),
    eventRecencyBars: posInt(u.eventRecencyBars, d.eventRecencyBars),
    srTolAtr: posNum(u.srTolAtr, d.srTolAtr),
    srMinTouches: posInt(u.srMinTouches, d.srMinTouches),
    minNetScoreForPlan: posInt(u.minNetScoreForPlan, d.minNetScoreForPlan),
    minTp1R: typeof u.minTp1R === "number" && Number.isFinite(u.minTp1R) && u.minTp1R >= 0 ? u.minTp1R : d.minTp1R,
    blockedRoomR: typeof u.blockedRoomR === "number" && Number.isFinite(u.blockedRoomR) && u.blockedRoomR >= 0 ? u.blockedRoomR : d.blockedRoomR,
    maxTargetAtr: posNum(u.maxTargetAtr, d.maxTargetAtr),
    targetBufferAtr:
      typeof u.targetBufferAtr === "number" && Number.isFinite(u.targetBufferAtr) && u.targetBufferAtr >= 0 ? u.targetBufferAtr : d.targetBufferAtr,
    blockCounterTrend: typeof u.blockCounterTrend === "boolean" ? u.blockCounterTrend : d.blockCounterTrend,
    minFinalScore: typeof u.minFinalScore === "number" && Number.isFinite(u.minFinalScore) && u.minFinalScore >= 0 ? u.minFinalScore : d.minFinalScore,
    minEfficiencyRatio:
      typeof u.minEfficiencyRatio === "number" && Number.isFinite(u.minEfficiencyRatio) && u.minEfficiencyRatio >= 0 && u.minEfficiencyRatio <= 1
        ? u.minEfficiencyRatio
        : d.minEfficiencyRatio,
    regimeBars: posInt(u.regimeBars, d.regimeBars),
    requireFreshZone: typeof u.requireFreshZone === "boolean" ? u.requireFreshZone : d.requireFreshZone,
    minSrEntryTouches: posInt(u.minSrEntryTouches, d.minSrEntryTouches),
    displacementAtr: typeof u.displacementAtr === "number" && Number.isFinite(u.displacementAtr) && u.displacementAtr >= 0 ? u.displacementAtr : d.displacementAtr,
  };
}

const fin = (x: number | undefined): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const ago = (n: number): string => `${n} bar${n === 1 ? "" : "s"} ago`;
const signed = (n: number): string => (n > 0 ? `+${n}` : `${n}`);

function emptyReport(
  o: EngineOptions,
  intervalSec: number,
  barsUsed: number,
  reason: string,
  warnings: string[],
): TechnicalReport {
  return {
    status: "INSUFFICIENT_DATA",
    asOfTime: 0,
    barsUsed,
    intervalSec,
    price: null,
    atr: null,
    rsi: null,
    emaFast: null,
    emaSlow: null,
    structure: {
      trend: "RANGE",
      swingPattern: "insufficient",
      lastEvent: null,
      recentEvents: [],
      lastHigh: null,
      lastLow: null,
      swings: [],
      pdPosition: null,
      pdZone: null,
    },
    sweeps: [],
    zones: { support: [], resistance: [], fvg: [], orderBlocks: [] },
    bias: "NEUTRAL",
    confluence: { score: 0, net: 0, items: [] },
    plan: null,
    noTradeReasons: [reason],
    reasons: [],
    warnings,
    params: { ...o, decimals: o.decimals < 0 ? 2 : o.decimals },
  };
}

function roundZone(z: Zone, dec: number): Zone {
  return { ...z, top: roundTo(z.top, dec), bottom: roundTo(z.bottom, dec), anchor: roundTo(z.anchor, dec) };
}

function overlaps(a: Zone, b: Zone): boolean {
  return a.bottom <= b.top && b.bottom <= a.top;
}

/**
 * Deterministic technical analysis of CLOSED candles.
 *
 * Same input + same options => byte-identical output (no randomness, no clock, no I/O).
 * The report at candle t is a pure function of candles 0..t, and the lists of structure events,
 * sweeps and zones created so far never change when later candles are appended (no repainting);
 * only the `broken` / `touchedIndex` flags of older zones may advance as new candles arrive.
 *
 * `index` fields inside the report refer to positions in the analysed window (the last
 * `barsUsed` closed candles). Use the `time` fields to talk to other systems.
 *
 * The confluence number is a transparent rule checklist, NOT a probability of profit.
 */
export function analyzeMarket(
  input: ReadonlyArray<Partial<Candle> | null | undefined>,
  options: Partial<EngineOptions> = {},
  ctx: AnalyzeContext = {},
): TechnicalReport {
  const warnings: string[] = [];
  let candles = normalizeCandles(input);
  const intervalSec = ctx.intervalSec && ctx.intervalSec > 0 ? ctx.intervalSec : inferIntervalSec(candles);

  if (ctx.nowSec !== undefined && intervalSec > 0) {
    const closed = closedOnly(candles, intervalSec, ctx.nowSec);
    if (closed.length !== candles.length) {
      warnings.push(`Ignored ${candles.length - closed.length} candle(s) that had not closed yet`);
      candles = closed;
    }
  }

  const o0 = mergeOptions(options);
  if (candles.length > o0.maxBars) candles = candles.slice(candles.length - o0.maxBars);
  const n = candles.length;
  const decimals = o0.decimals >= 0 ? o0.decimals : decimalsForPrice(n > 0 ? candles[n - 1].close : 0);
  const o: EngineOptions = { ...o0, decimals };

  if (n < o.minBars) {
    return emptyReport(o, intervalSec, n, `Need at least ${o.minBars} closed candles, got ${n}`, warnings);
  }

  const last = n - 1;
  const closes = candles.map((c) => c.close);
  const atrS = atrSeries(candles, o.atrPeriod);
  const emaF = emaSeries(closes, o.emaFast);
  const emaS = emaSeries(closes, o.emaSlow);
  const rsiS = rsiSeries(closes, o.rsiPeriod);
  const price = closes[last];
  const atrLast = atrS[last];
  if (!(atrLast > 0) || !Number.isFinite(atrLast)) {
    return emptyReport(o, intervalSec, n, "ATR is zero or unavailable (flat or unusable price data)", warnings);
  }
  const emaFastV = fin(emaF[last]);
  const emaSlowV = fin(emaS[last]);
  const rsiV = fin(rsiS[last]);

  // ── structure ────────────────────────────────────────────────────────────
  const swings = labelSwings(findSwings(candles, o.swingLeft, o.swingRight));
  const { events, trend } = detectStructure(candles, swings);
  const breakIdx = swingBreakIndexes(candles, swings);
  const minSwingIdx = Math.max(0, n - o.zoneLookback);
  const sweeps = detectSweeps(candles, swings, breakIdx, minSwingIdx);
  const lastEvent: StructureEvent | null = events.length > 0 ? events[events.length - 1] : null;
  const lastHigh = lastSwing(swings, "high");
  const lastLow = lastSwing(swings, "low");
  const pattern = swingPattern(swings);

  let pdPosition: number | null = null;
  let pdZone: "PREMIUM" | "DISCOUNT" | "EQUILIBRIUM" | null = null;
  if (lastHigh && lastLow && lastHigh.price > lastLow.price) {
    const pos = (price - lastLow.price) / (lastHigh.price - lastLow.price);
    pdPosition = roundTo(pos, 3);
    pdZone = pos > 0.55 ? "PREMIUM" : pos < 0.45 ? "DISCOUNT" : "EQUILIBRIUM";
  }

  // ── zones ────────────────────────────────────────────────────────────────
  const minZoneIdx = n - o.zoneLookback;
  const fvgActive = detectFvgs(candles, atrS, o.fvgMinAtr).filter((z) => !z.broken && z.index >= minZoneIdx);
  const obActive = detectOrderBlocks(candles, events, atrS, o.obMinImpulseAtr).filter(
    (z) => !z.broken && z.index >= minZoneIdx,
  );
  const sr = buildSrZones(candles, swings, atrLast, price, o);
  const mid = (z: Zone) => (z.top + z.bottom) / 2;
  const support = sr.filter((z) => z.direction === "BULL").sort((a, b) => price - mid(a) - (price - mid(b)));
  const resistance = sr.filter((z) => z.direction === "BEAR").sort((a, b) => mid(a) - price - (mid(b) - price));

  // ── regime: is price actually travelling, or just oscillating? ───────────
  const er = efficiencyRatio(closes, o.regimeBars);
  const regimeState: "TRENDING" | "MIXED" | "CHOPPY" =
    er === null ? "MIXED" : er >= 0.4 ? "TRENDING" : er < (o.minEfficiencyRatio > 0 ? o.minEfficiencyRatio : 0.2) ? "CHOPPY" : "MIXED";

  // a structure break only earns a point when a real (displacement) candle made it
  let lastEventDisplaced = true;
  if (lastEvent && o.displacementAtr > 0) {
    const bc = candles[lastEvent.index];
    const a = atrS[lastEvent.index] > 0 ? atrS[lastEvent.index] : atrLast;
    if (bc) lastEventDisplaced = bc.high - bc.low >= o.displacementAtr * a;
  }

  // ── bias / confluence ────────────────────────────────────────────────────
  const biasRes = scoreBias({
    trend,
    lastEvent,
    lastIndex: last,
    price,
    emaFast: emaFastV,
    emaSlow: emaSlowV,
    rsi: rsiV,
    sweeps,
    lastEventDisplaced,
    opts: o,
  });
  const bias = biasFromNet(biasRes.net);
  const items: ConfluenceItem[] = [...biasRes.items];
  warnings.push(...biasRes.warnings);
  const noTradeReasons: string[] = [];
  let plan: TradePlan | null = null;
  let planSgn = 0;
  let warnMark = warnings.length;

  if (bias === "NEUTRAL" || Math.abs(biasRes.net) < o.minNetScoreForPlan) {
    noTradeReasons.push(
      `Directional confluence ${signed(biasRes.net)} is below the ±${o.minNetScoreForPlan} needed for a trade plan`,
    );
  } else if (o.minEfficiencyRatio > 0 && er !== null && er < o.minEfficiencyRatio) {
    noTradeReasons.push(
      `Choppy market: over the last ${o.regimeBars} bars price made only ${Math.round(er * 100)}% net progress of the distance it travelled (needs ${Math.round(o.minEfficiencyRatio * 100)}%). Trend rules give false signals here`,
    );
  } else {
    const dir: Direction = bias === "BULLISH" ? "BULL" : "BEAR";
    const sgn = dir === "BULL" ? 1 : -1;
    planSgn = sgn;
    warnMark = warnings.length;
    // Only zones worth trading from: an order block / gap nobody has retested yet, or a level that has held several times.
    const allSide = [...obActive, ...fvgActive, ...sr].filter((z) => z.direction === dir);
    const candidates = allSide.filter(
      (z) => (z.kind === "SR" ? (z.touches ?? 0) >= o.minSrEntryTouches : !o.requireFreshZone || z.touchedIndex === undefined),
    );
    // Opposing structure: unbroken swings and the near edges of opposing zones. Targets go in front of these, and a setup with
    // one right in front of the entry is rejected (there is no room to run).
    const levels: number[] = [];
    for (let i = 0; i < swings.length; i++) {
      const sw = swings[i];
      if (breakIdx[i] !== -1 || sw.index < minSwingIdx) continue;
      if (dir === "BULL" && sw.type === "high") levels.push(sw.price);
      if (dir === "BEAR" && sw.type === "low") levels.push(sw.price);
    }
    for (const oz of [...obActive, ...fvgActive, ...sr]) {
      if (oz.direction === dir) continue;
      levels.push(dir === "BULL" ? oz.bottom : oz.top);
    }
    // A plan against the structural trend is a "falling knife" unless the structure has just flipped (a recent CHOCH our way).
    const against = (dir === "BULL" && trend === -1) || (dir === "BEAR" && trend === 1);
    const flipped = lastEvent !== null && lastEvent.type === "CHOCH" && lastEvent.direction === dir && last - lastEvent.index <= o.eventRecencyBars;
    const res =
      o.blockCounterTrend && against && !flipped
        ? { plan: null, zone: null, reason: `Against the structure: the trend is ${dir === "BULL" ? "down" : "up"} and there is no recent change of character, so no ${dir === "BULL" ? "long" : "short"} is planned` }
        : candidates.length === 0 && allSide.length > 0
          ? { plan: null, zone: null, reason: `Only weak zones nearby: every ${dir === "BULL" ? "demand" : "supply"} zone is already retested or is a level with fewer than ${o.minSrEntryTouches} touches` }
          : buildPlan({ direction: dir, price, atr: atrLast, zones: candidates, barCount: n, opts: o, levels });
    if (res.plan && res.zone) {
      plan = res.plan;
      if (plan.notes) warnings.push(...plan.notes);
      const z = res.zone;
      // plan-quality items, signed in the plan's direction
      if (z.kind === "OB") items.push({ label: "Entry sits on an order block that produced a structure break", points: sgn });
      if (z.kind === "SR" && (z.touches ?? 0) >= 3)
        items.push({ label: `Entry sits on a ${z.touches}-touch ${dir === "BULL" ? "support" : "resistance"} cluster`, points: sgn });
      const other = candidates.find((c) => c !== z && c.kind !== z.kind && overlaps(c, z));
      if (other) items.push({ label: `Entry zone overlaps a ${other.kind === "OB" ? "order block" : other.kind === "FVG" ? "fair value gap" : "support/resistance cluster"}`, points: sgn });
      if (z.kind !== "SR" && z.touchedIndex === undefined) items.push({ label: "Entry zone has not been retested yet", points: sgn });
      // Points are absolute (+ favours longs, - favours shorts): discount favours buying, premium favours selling,
      // whatever the plan's direction is - a short plan taken from discount therefore LOSES a point.
      if (pdZone === "DISCOUNT") items.push({ label: "Price is in the discount half of the current swing range (favours longs)", points: 1 });
      else if (pdZone === "PREMIUM") items.push({ label: "Price is in the premium half of the current swing range (favours shorts)", points: -1 });

      // room to the nearest opposing level
      const entryPx = plan.entry;
      const opposing = levels.filter((l) => (dir === "BULL" ? l > entryPx : l < entryPx));
      if (opposing.length > 0) {
        const nearest = dir === "BULL" ? Math.min(...opposing) : Math.max(...opposing);
        const roomR = Math.abs(nearest - plan.entry) / plan.risk;
        if (roomR < 1) {
          items.push({ label: `Only ${roomR.toFixed(2)}R of room to the nearest opposing level`, points: -sgn });
          warnings.push(
            `Nearest opposing level ${roundTo(nearest, decimals)} is only ${roomR.toFixed(2)}R from entry: TP1 may not be reached`,
          );
        } else if (roomR >= 2) {
          items.push({ label: `${roomR.toFixed(1)}R of free room to the nearest opposing level`, points: sgn });
        }
      }
    } else {
      noTradeReasons.push(res.reason ?? "No usable entry zone");
    }
  }

  const net = items.reduce((s, it) => s + it.points, 0);
  const score = Math.min(10, Math.abs(net));

  // The threshold the user is told about must be tested on the SAME number that is shown: after the entry zone was scored.
  if (plan && net * planSgn < o.minFinalScore) {
    noTradeReasons.push(
      `After checking the entry zone the confluence is ${signed(net)}, below the ${planSgn > 0 ? "+" : "-"}${o.minFinalScore} needed: the plan is withdrawn`,
    );
    plan = null;
    warnings.length = warnMark;
  }

  // ── human-readable facts ─────────────────────────────────────────────────
  const reasons: string[] = [];
  const trendWord = trend === 1 ? "UPTREND" : trend === -1 ? "DOWNTREND" : "RANGE";
  reasons.push(`Structure: ${trendWord}, swing pattern ${pattern}`);
  if (lastEvent) {
    reasons.push(
      `Last structure break: ${lastEvent.type} ${lastEvent.direction === "BULL" ? "up through" : "down through"} ${roundTo(lastEvent.level, decimals)}, ${ago(last - lastEvent.index)}`,
    );
  } else {
    reasons.push("No structure break (close beyond a confirmed swing) in the analysed window");
  }
  if (emaFastV !== null && emaSlowV !== null) {
    reasons.push(
      `EMA${o.emaFast} ${roundTo(emaFastV, decimals)} / EMA${o.emaSlow} ${roundTo(emaSlowV, decimals)}, price ${roundTo(price, decimals)}`,
    );
  }
  if (rsiV !== null) reasons.push(`RSI(${o.rsiPeriod}) ${roundTo(rsiV, 1)}`);
  reasons.push(`ATR(${o.atrPeriod}) ${roundTo(atrLast, decimals)}`);
  if (pdZone && lastLow && lastHigh) {
    reasons.push(
      `Price is in the ${pdZone} of the current swing range ${roundTo(lastLow.price, decimals)}-${roundTo(lastHigh.price, decimals)} (position ${pdPosition})`,
    );
  }
  if (er !== null) reasons.push(`Market regime: ${regimeState} (efficiency ${roundTo(er, 2)} over ${o.regimeBars} bars)`);
  if (sweeps.length > 0) {
    const sw = sweeps[sweeps.length - 1];
    reasons.push(
      `Latest liquidity sweep: ${sw.direction === "BULL" ? "sell-side below" : "buy-side above"} ${roundTo(sw.level, decimals)}, ${ago(last - sw.index)}${sw.failed ? " (failed: price later closed through that level, so it is not counted)" : ""}`,
    );
  }
  reasons.push(`${obActive.length} active order block(s), ${fvgActive.length} active fair value gap(s)`);

  const byRecency = (a: Zone, b: Zone) => b.index - a.index || b.originIndex - a.originIndex;
  const recentSweeps: SweepEvent[] = sweeps.slice(-5);

  return {
    status: "OK",
    asOfTime: candles[last].time,
    barsUsed: n,
    intervalSec,
    price: roundTo(price, decimals),
    atr: roundTo(atrLast, decimals),
    rsi: rsiV === null ? null : roundTo(rsiV, 2),
    emaFast: emaFastV === null ? null : roundTo(emaFastV, decimals),
    emaSlow: emaSlowV === null ? null : roundTo(emaSlowV, decimals),
    structure: {
      trend: trend === 1 ? "UPTREND" : trend === -1 ? "DOWNTREND" : "RANGE",
      swingPattern: pattern,
      lastEvent,
      recentEvents: events.slice(-6),
      lastHigh,
      lastLow,
      swings: swings.slice(-12),
      pdPosition,
      pdZone,
    },
    sweeps: recentSweeps,
    regime: { efficiency: er === null ? null : roundTo(er, 3), bars: o.regimeBars, state: regimeState },
    zones: {
      support: support.slice(0, 3).map((z) => roundZone(z, decimals)),
      resistance: resistance.slice(0, 3).map((z) => roundZone(z, decimals)),
      fvg: fvgActive.slice().sort(byRecency).slice(0, 5).map((z) => roundZone(z, decimals)),
      orderBlocks: obActive.slice().sort(byRecency).slice(0, 4).map((z) => roundZone(z, decimals)),
    },
    bias,
    confluence: { score, net, items },
    plan,
    noTradeReasons,
    reasons,
    warnings,
    params: o,
  };
}
