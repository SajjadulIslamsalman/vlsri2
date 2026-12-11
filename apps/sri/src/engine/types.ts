/**
 * SRI deterministic technical-analysis engine — shared types.
 *
 * Design rules (see AGENTS.md "CORE PRINCIPLES"):
 *  - Pure TypeScript, no DOM / Node / React imports, so the same code runs in the
 *    browser, in a web worker, on the server and in `node --test`.
 *  - CLOSED-CANDLE ONLY. Nothing here ever looks at a candle that is still forming,
 *    and a swing pivot is only "known" `right` bars after it formed, so adding new
 *    candles can never change what was already reported (no repaint).
 *  - Every number that reaches the UI or the local LLM is computed here from OHLC
 *    data. The LLM may explain these numbers, it must never invent new ones.
 */

/** One OHLCV candle. `time` is the candle OPEN time in unix seconds (UTC). */
export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export type Direction = "BULL" | "BEAR";
export type Bias = "BULLISH" | "BEARISH" | "NEUTRAL";
export type SwingType = "high" | "low";
export type SwingLabel = "HH" | "LH" | "EQH" | "HL" | "LL" | "EQL";

export interface Swing {
  /** index of the pivot candle */
  index: number;
  time: number;
  price: number;
  type: SwingType;
  /** index at which the pivot became known (index + right). Nothing earlier may use it. */
  confirmedIndex: number;
  /** relation to the previous swing of the same type (HH/LH/EQH or HL/LL/EQL) */
  label?: SwingLabel;
}

export type StructureEventType = "BOS" | "CHOCH";

export interface StructureEvent {
  type: StructureEventType;
  direction: Direction;
  /** index of the candle whose CLOSE broke the level */
  index: number;
  time: number;
  /** price of the broken swing */
  level: number;
  /** index of the broken swing pivot candle */
  swingIndex: number;
}

export interface SweepEvent {
  /**
   * BULL = sell-side liquidity (a swing low) was wicked below and the candle closed back above it.
   * BEAR = buy-side liquidity (a swing high) was wicked above and the candle closed back below it.
   */
  direction: Direction;
  index: number;
  time: number;
  level: number;
  swingIndex: number;
  /**
   * true once a later candle CLOSED beyond the swept level: the "reclaim" failed, so this was a breakout, not a reversal.
   * A failed sweep scores nothing. (Like `broken`/`touchedIndex` on zones, this flag can advance as new candles arrive.)
   */
  failed?: boolean;
}

export type ZoneKind = "OB" | "FVG" | "SR";

export interface Zone {
  kind: ZoneKind;
  /** BULL = demand / support / bullish gap, BEAR = supply / resistance / bearish gap */
  direction: Direction;
  top: number;
  bottom: number;
  /**
   * Structural invalidation level: for a BULL zone, a close below it kills the idea
   * (launch low of the impulse / low of the gap's middle candle / zone bottom);
   * for a BEAR zone, a close above it. Always at or beyond the zone's far edge.
   */
  anchor: number;
  /** candle index at which the zone became known (nothing earlier may use it) */
  index: number;
  time: number;
  /** index of the candle that defines the zone (order-block candle, FVG middle candle, newest swing of an SR cluster) */
  originIndex: number;
  originTime: number;
  /** first later candle whose range re-entered the zone (undefined = untouched / unmitigated) */
  touchedIndex?: number;
  /** a later candle CLOSED beyond the far side of the zone */
  broken: boolean;
  /** SR only: number of swing pivots clustered into the zone */
  touches?: number;
}

export interface ConfluenceItem {
  label: string;
  /** signed: positive favours longs, negative favours shorts */
  points: number;
}

export interface TradePlan {
  direction: Direction;
  orderType: "MARKET" | "LIMIT";
  entry: number;
  stopLoss: number;
  takeProfits: [number, number, number];
  rr: [number, number, number];
  /** |entry - stopLoss| in price units */
  risk: number;
  riskAtr: number;
  basis: string;
  invalidation: string;
  /**
   * Where each take-profit comes from: "LEVEL" = just before a real opposing structure level (swing / zone edge),
   * "R" = a plain reward multiple because no level was in reach. Absent on plans made by older code.
   */
  tpSources?: ["LEVEL" | "R", "LEVEL" | "R", "LEVEL" | "R"];
  /** things on the way to the targets that the trader should know (an opposing level between entry and TP1, ...) */
  notes?: string[];
}

export interface EngineOptions {
  swingLeft: number;
  swingRight: number;
  atrPeriod: number;
  emaFast: number;
  emaSlow: number;
  rsiPeriod: number;
  /** minimum number of CLOSED candles required to produce a report */
  minBars: number;
  /** only the most recent N closed candles are analysed (bounds CPU cost) */
  maxBars: number;
  rr: [number, number, number];
  /** stop-loss buffer beyond the structural level, in ATR */
  slBufferAtr: number;
  minRiskAtr: number;
  maxRiskAtr: number;
  /** a zone further than this (in ATR) from price is not used as an entry */
  maxEntryDistAtr: number;
  decimals: number;
  fvgMinAtr: number;
  obMinImpulseAtr: number;
  /** zones older than this many candles are ignored */
  zoneLookback: number;
  /** a structure event younger than this many candles counts as "recent" */
  eventRecencyBars: number;
  srTolAtr: number;
  /** minimum number of swing pivots clustered together to call a level support/resistance */
  srMinTouches: number;
  /** |net directional confluence| needed before a trade plan is produced */
  minNetScoreForPlan: number;
  /** the first take-profit must offer at least this many R (a 0.5 ATR target on a 0.5 ATR stop is noise, not a trade) */
  minTp1R: number;
  /** an opposing level closer than this many R to the entry blocks the setup (no room to run) */
  blockedRoomR: number;
  /** opposing levels further than this many ATR from the entry are ignored when placing targets */
  maxTargetAtr: number;
  /** a level-based target sits this many ATR BEFORE the level, so it fills before price turns */
  targetBufferAtr: number;
  /** no plan against the structural trend unless a CHOCH in the plan's direction happened recently */
  blockCounterTrend: boolean;
  /**
   * |net confluence| AFTER the entry zone was checked (fresh zone, order block, room, premium/discount) must still reach this,
   * otherwise the plan is dropped. Before this gate existed the score was only tested BEFORE those points were added, so a plan
   * could be issued with a final score below the threshold the user was told about.
   */
  minFinalScore: number;
  /** Kaufman efficiency ratio (0..1, net move / path travelled) over `regimeBars` closes; below this the market is choppy and no plan is made. 0 = off */
  minEfficiencyRatio: number;
  regimeBars: number;
  /** order-block / fair-value-gap entries must be untouched since they formed (the first retest is the strongest) */
  requireFreshZone: boolean;
  /** a support/resistance cluster needs at least this many swing touches before it may serve as an entry */
  minSrEntryTouches: number;
  /** the structure break that earns a confluence point must be a displacement candle: its range >= this many ATR. 0 = off */
  displacementAtr: number;
}

export interface TechnicalReport {
  status: "OK" | "INSUFFICIENT_DATA";
  /** open time of the last CLOSED candle that was analysed (0 when INSUFFICIENT_DATA) */
  asOfTime: number;
  barsUsed: number;
  intervalSec: number;
  price: number | null;
  atr: number | null;
  rsi: number | null;
  emaFast: number | null;
  emaSlow: number | null;
  structure: {
    trend: "UPTREND" | "DOWNTREND" | "RANGE";
    /** e.g. "HH+HL", "LH+LL", "mixed" */
    swingPattern: string;
    lastEvent: StructureEvent | null;
    recentEvents: StructureEvent[];
    lastHigh: Swing | null;
    lastLow: Swing | null;
    swings: Swing[];
    /** 0 = range low, 1 = range high (can fall outside 0..1) */
    pdPosition: number | null;
    pdZone: "PREMIUM" | "DISCOUNT" | "EQUILIBRIUM" | null;
  };
  sweeps: SweepEvent[];
  /** is the market moving (trending) or just oscillating (choppy)? null efficiency when it could not be measured */
  regime?: { efficiency: number | null; bars: number; state: "TRENDING" | "MIXED" | "CHOPPY" };
  zones: {
    support: Zone[];
    resistance: Zone[];
    fvg: Zone[];
    orderBlocks: Zone[];
  };
  bias: Bias;
  /** heuristic, rule-based confluence — NOT a probability of profit */
  confluence: { score: number; net: number; items: ConfluenceItem[] };
  plan: TradePlan | null;
  noTradeReasons: string[];
  /** short human-readable facts, safe to show to users and to feed to the LLM */
  reasons: string[];
  warnings: string[];
  params: EngineOptions;
}
