import type { Candle, Direction, EngineOptions } from "./types.ts";
import { analyzeMarket, DEFAULT_OPTIONS } from "./analyze.ts";
import { resolveTrade } from "./resolve.ts";
import type { ResolveStatus } from "./resolve.ts";

export interface BacktestOptions {
  /** which take-profit decides a win (1..3). Default 1. */
  target?: 1 | 2 | 3;
  /** first analysis happens after this many candles. Default: engine minBars. */
  warmup?: number;
  /** analyse every `stride`-th candle while no trade is active. Default 1. */
  stride?: number;
  maxWaitBars?: number;
  maxHoldBars?: number;
  /** round-trip cost in PRICE units, charged against every filled trade (converted to R by the trade's risk). Default 0. */
  spread?: number;
  engine?: Partial<EngineOptions>;
  intervalSec?: number;
}

export interface BacktestTrade {
  signalIndex: number;
  signalTime: number;
  direction: Direction;
  orderType: "MARKET" | "LIMIT";
  entry: number;
  stopLoss: number;
  takeProfits: [number, number, number];
  /** |confluence net| at signal time (a checklist count, not a probability) */
  confluence: number;
  status: ResolveStatus;
  filledIndex: number | null;
  exitIndex: number | null;
  /** realised R after costs; null for trades that never filled / are still open */
  r: number | null;
  /** realised R before costs */
  rawR: number | null;
  ambiguous: boolean;
  mfeR: number;
  maeR: number;
  barsInTrade: number | null;
}

export interface BacktestStats {
  signals: number;
  filled: number;
  notFilled: number;
  stillOpen: number;
  wins: number;
  losses: number;
  timeouts: number;
  /** wins / (wins + losses + timeouts), by outcome (target reached), before costs */
  winRate: number | null;
  avgR: number | null;
  /** average R per CLOSED trade (this is the expectancy) */
  expectancyR: number | null;
  totalR: number;
  /** gross R won / gross R lost (null when nothing was lost) */
  profitFactor: number | null;
  /** largest peak-to-trough fall of cumulative R, in R */
  maxDrawdownR: number;
  /** standard error of expectancyR (sample std / sqrt(n)) */
  expectancyStdErr: number | null;
  ambiguous: number;
  byDirection: Record<Direction, { closed: number; winRate: number | null; expectancyR: number | null }>;
}

export interface BacktestResult {
  trades: BacktestTrade[];
  stats: BacktestStats;
  params: { target: 1 | 2 | 3; warmup: number; stride: number; maxWaitBars: number; maxHoldBars: number | null; spread: number };
}

function summarise(trades: BacktestTrade[]): BacktestStats {
  const closed = trades.filter((t) => t.status === "WIN" || t.status === "LOSS" || t.status === "TIMEOUT");
  const rs = closed.map((t) => t.r as number);
  // wins / losses are by OUTCOME (target or stop reached); R is after costs
  const wins = closed.filter((t) => t.status === "WIN").length;
  const sum = rs.reduce((a, b) => a + b, 0);
  const mean = rs.length > 0 ? sum / rs.length : null;
  let std: number | null = null;
  if (rs.length > 1 && mean !== null) {
    const v = rs.reduce((a, b) => a + (b - mean) ** 2, 0) / (rs.length - 1);
    std = Math.sqrt(v);
  }
  const gain = rs.filter((x) => x > 0).reduce((a, b) => a + b, 0);
  const lossAbs = Math.abs(rs.filter((x) => x < 0).reduce((a, b) => a + b, 0));
  let peak = 0;
  let cum = 0;
  let maxDd = 0;
  for (const r of rs) {
    cum += r;
    peak = Math.max(peak, cum);
    maxDd = Math.max(maxDd, peak - cum);
  }
  const dir = (d: Direction) => {
    const c = closed.filter((t) => t.direction === d);
    const w = c.filter((t) => t.status === "WIN").length;
    return {
      closed: c.length,
      winRate: c.length > 0 ? w / c.length : null,
      expectancyR: c.length > 0 ? c.reduce((a, t) => a + (t.r as number), 0) / c.length : null,
    };
  };
  return {
    signals: trades.length,
    filled: trades.filter((t) => t.filledIndex !== null).length,
    notFilled: trades.filter((t) => t.status === "NOT_FILLED").length,
    stillOpen: trades.filter((t) => t.status === "OPEN" || t.status === "PENDING").length,
    wins,
    losses: closed.filter((t) => t.status === "LOSS").length,
    timeouts: closed.filter((t) => t.status === "TIMEOUT").length,
    winRate: closed.length > 0 ? wins / closed.length : null,
    avgR: mean,
    expectancyR: mean,
    totalR: sum,
    profitFactor: lossAbs > 0 ? gain / lossAbs : null,
    maxDrawdownR: maxDd,
    expectancyStdErr: std !== null ? std / Math.sqrt(rs.length) : null,
    ambiguous: trades.filter((t) => t.ambiguous).length,
    byDirection: { BULL: dir("BULL"), BEAR: dir("BEAR") },
  };
}

/**
 * Walk-forward backtest of the deterministic engine.
 *
 * At every step the engine sees ONLY the candles up to and including the current one (a rolling window of
 * at most `maxBars`), exactly what a live system would have. If it produces a plan, the plan is resolved
 * against the candles AFTER the signal candle with `resolveTrade`'s pessimistic rules. Only one trade is
 * active at a time: scanning resumes on the candle where the previous trade ended.
 *
 * The result measures the rule set itself (win rate, expectancy in R, drawdown). It says nothing about
 * what an LLM or a discretionary trader would add, and it ignores slippage and swap unless `spread` is given.
 */
export function runBacktest(candles: Candle[], opts: BacktestOptions = {}): BacktestResult {
  const engine = { ...DEFAULT_OPTIONS, ...(opts.engine ?? {}) };
  const target = opts.target === 2 || opts.target === 3 ? opts.target : 1;
  const warmup = Math.max(engine.minBars, Math.floor(opts.warmup ?? engine.minBars));
  const stride = Math.max(1, Math.floor(opts.stride ?? 1));
  const maxWaitBars = opts.maxWaitBars !== undefined && opts.maxWaitBars >= 0 ? opts.maxWaitBars : 48;
  const maxHoldBars = opts.maxHoldBars !== undefined && opts.maxHoldBars >= 1 ? opts.maxHoldBars : null;
  const spread = opts.spread !== undefined && opts.spread > 0 ? opts.spread : 0;
  const n = candles.length;
  const trades: BacktestTrade[] = [];
  const window = Math.max(engine.maxBars, engine.minBars);

  let t = warmup - 1;
  while (t < n - 1) {
    const slice = candles.slice(Math.max(0, t + 1 - window), t + 1);
    const rep = analyzeMarket(slice, opts.engine ?? {}, opts.intervalSec ? { intervalSec: opts.intervalSec } : {});
    if (rep.status !== "OK" || !rep.plan) {
      t += stride;
      continue;
    }
    const plan = rep.plan;
    const res = resolveTrade(plan, candles, { target, maxWaitBars, maxHoldBars: maxHoldBars ?? undefined, start: t + 1 });
    const costR = res.filledIndex !== null && plan.risk > 0 ? spread / plan.risk : 0;
    const closed = res.status === "WIN" || res.status === "LOSS" || res.status === "TIMEOUT";
    trades.push({
      signalIndex: t,
      signalTime: candles[t].time,
      direction: plan.direction,
      orderType: plan.orderType,
      entry: plan.entry,
      stopLoss: plan.stopLoss,
      takeProfits: plan.takeProfits,
      confluence: Math.abs(rep.confluence.net),
      status: res.status,
      filledIndex: res.filledIndex,
      exitIndex: res.endIndex,
      r: closed && res.r !== null ? res.r - costR : null,
      rawR: closed ? res.r : null,
      ambiguous: res.ambiguous,
      mfeR: res.mfeR,
      maeR: res.maeR,
      barsInTrade: res.filledIndex !== null && res.endIndex !== null ? res.endIndex - res.filledIndex + 1 : null,
    });
    // resume scanning where the trade ended; if it never ended (data ran out) we are done
    if (res.endIndex === null) break;
    t = Math.max(t + 1, res.endIndex); // always make progress
  }

  return {
    trades,
    stats: summarise(trades),
    params: { target, warmup, stride, maxWaitBars, maxHoldBars, spread },
  };
}
