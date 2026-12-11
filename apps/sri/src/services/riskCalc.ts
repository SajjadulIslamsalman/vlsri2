/**
 * Risk and capital maths for the Rules page. Pure functions: no network, no storage, easy to test.
 * Every result is arithmetic on the numbers the user typed. Nothing here predicts the market.
 */

export interface Ok<T> { ok: true; v: T }
export interface Fail { ok: false; reason: string }
const fail = (reason: string): Fail => ({ ok: false, reason });
const pos = (x: number) => Number.isFinite(x) && x > 0;
export const round = (x: number, d = 2) => Number(x.toFixed(d));

/**
 * Dollars gained or lost per 1.0 of PRICE movement on 1 standard lot. Brokers differ (contract sizes, crypto lots), so the
 * Rules page lets the user overwrite this number. Yen / CAD pairs depend on the current price, so they use it.
 */
export function valuePerUnit(symbol: string, price: number): number {
  switch (symbol) {
    case "XAUUSD": return 100;
    case "XAGUSD": return 5000;
    case "EURUSD": case "GBPUSD": case "AUDUSD": return 100_000;
    case "USDJPY": case "USDCAD": return pos(price) ? 100_000 / price : 0;
    case "GBPJPY": return 100_000 / 150; // needs the USDJPY rate; 150 is a rough stand-in, shown as approximate
    case "BTCUSD": case "ETHUSD": case "SOLUSD": return 1;
    default: return 0;
  }
}

export interface SizeInput { balance: number; riskPct: number; entry: number; stop: number; valuePerUnit: number; lotStep?: number; minLot?: number }
export interface SizeResult { riskAmount: number; stopDistance: number; lots: number; lotsRounded: number; actualRisk: number }

/** Lot size so that hitting the stop loses `riskPct` of the balance. Rounded DOWN to the lot step so the risk never goes above the limit. */
export function positionSize(i: SizeInput): Ok<SizeResult> | Fail {
  if (!pos(i.balance)) return fail("Enter the account balance.");
  if (!pos(i.riskPct) || i.riskPct > 100) return fail("Risk per trade must be between 0 and 100 %.");
  if (!pos(i.entry) || !pos(i.stop)) return fail("Enter the entry and the stop-loss price.");
  if (i.entry === i.stop) return fail("Entry and stop-loss cannot be the same price.");
  if (!pos(i.valuePerUnit)) return fail("Enter the value per 1.0 price move for 1 lot.");
  const step = pos(i.lotStep ?? 0.01) ? (i.lotStep ?? 0.01) : 0.01;
  const riskAmount = (i.balance * i.riskPct) / 100;
  const stopDistance = Math.abs(i.entry - i.stop);
  const lots = riskAmount / (stopDistance * i.valuePerUnit);
  const lotsRounded = Math.floor(lots / step + 1e-9) * step;
  const minLot = i.minLot ?? step;
  if (lotsRounded < minLot - 1e-12) return fail(`Even the smallest lot (${minLot}) risks more than ${round(riskAmount)}. Use a smaller stop or accept a bit more risk.`);
  const dec = step < 0.01 ? 3 : 2;
  const lr = round(lotsRounded, dec);
  return { ok: true, v: { riskAmount: round(riskAmount), stopDistance: round(stopDistance, 6), lots: round(lots, 4), lotsRounded: lr, actualRisk: round(lr * stopDistance * i.valuePerUnit) } };
}

export interface DayInput { balance: number; riskPct: number; dailyLossPct: number; rr: number; winRatePct: number }
export interface DayResult {
  riskPerTrade: number; dailyLossLimit: number; lossesBeforeStop: number;
  breakevenWinRatePct: number; expectancyR: number; expectedPerTrade: number;
  /** chance (%) of losing `lossesBeforeStop` trades in a row at the typed win rate */
  stopOutChancePct: number;
}

export function dayPlan(i: DayInput): Ok<DayResult> | Fail {
  if (!pos(i.balance)) return fail("Enter the account balance.");
  if (!pos(i.riskPct) || i.riskPct > 100) return fail("Risk per trade must be between 0 and 100 %.");
  if (!pos(i.dailyLossPct) || i.dailyLossPct > 100) return fail("Daily loss limit must be between 0 and 100 %.");
  if (!pos(i.rr)) return fail("Enter the reward : risk ratio (for example 2).");
  if (!(i.winRatePct >= 0 && i.winRatePct <= 100)) return fail("Win rate must be between 0 and 100 %.");
  const riskPerTrade = (i.balance * i.riskPct) / 100;
  const dailyLossLimit = (i.balance * i.dailyLossPct) / 100;
  const lossesBeforeStop = Math.floor(dailyLossLimit / riskPerTrade + 1e-9);
  const w = i.winRatePct / 100;
  const expectancyR = w * i.rr - (1 - w);
  return { ok: true, v: {
    riskPerTrade: round(riskPerTrade), dailyLossLimit: round(dailyLossLimit), lossesBeforeStop,
    breakevenWinRatePct: round(100 / (1 + i.rr), 1), expectancyR: round(expectancyR, 3), expectedPerTrade: round(expectancyR * riskPerTrade),
    stopOutChancePct: lossesBeforeStop > 0 ? round(Math.pow(1 - w, lossesBeforeStop) * 100, 2) : 100,
  } };
}

export interface TargetInput { balance: number; targetPct: number; riskPct: number; rr: number; winRatePct: number }
export interface TargetResult { targetAmount: number; winsNeeded: number; tradesNeeded: number | null }

/** How many winners (and, at the typed win rate, how many trades) it takes to reach a profit target. */
export function targetPlan(i: TargetInput): Ok<TargetResult> | Fail {
  if (!pos(i.balance)) return fail("Enter the account balance.");
  if (!pos(i.targetPct)) return fail("Enter the profit target in %.");
  if (!pos(i.riskPct) || i.riskPct > 100) return fail("Risk per trade must be between 0 and 100 %.");
  if (!pos(i.rr)) return fail("Enter the reward : risk ratio (for example 2).");
  const risk = (i.balance * i.riskPct) / 100;
  const targetAmount = (i.balance * i.targetPct) / 100;
  const winsNeeded = Math.ceil(targetAmount / (risk * i.rr) - 1e-9);
  const w = i.winRatePct / 100;
  const exp = w * i.rr - (1 - w);
  return { ok: true, v: { targetAmount: round(targetAmount), winsNeeded, tradesNeeded: exp > 0 ? Math.ceil(targetAmount / (risk * exp) - 1e-9) : null } };
}

/** What a funded-account firm requires. Any field can be unknown (null) when the site did not say. */
export interface FundedRules {
  firm: string | null;
  accountSize: number | null;
  profitTargetPct: number | null;
  dailyLossPct: number | null;
  maxDrawdownPct: number | null;
  drawdownType: "static" | "trailing" | "unknown";
  minTradingDays: number | null;
  maxTradingDays: number | null;
  profitSplitPct: number | null;
  newsRule: string | null;
  weekendRule: string | null;
  consistencyRule: string | null;
  otherRules: string[];
  /** which account type of the firm this is, e.g. "2-Step Challenge" */
  planName?: string | null;
  /** 0 = instant funded, 1/2/3 = number of evaluation steps */
  steps?: number | null;
  /** sizes the firm sells for this account type */
  accountSizes?: number[];
  /** profit target of the second step, when there is one */
  phase2TargetPct?: number | null;
}

export interface ChallengePlan {
  dailyLossAmount: number | null; maxLossAmount: number | null; profitTargetAmount: number | null;
  suggestedRiskPct: number | null; perDayTargetPct: number | null; notes: string[];
}

/** Turns the firm's percentages into dollars and suggests a risk per trade that keeps both loss limits far away. */
export function challengePlan(r: FundedRules): ChallengePlan {
  const size = r.accountSize;
  const amt = (p: number | null) => (size && p != null ? round((size * p) / 100) : null);
  const limits = [r.dailyLossPct != null ? r.dailyLossPct / 3 : null, r.maxDrawdownPct != null ? r.maxDrawdownPct / 10 : null, 1].filter((x): x is number => x != null && x > 0);
  const raw = limits.length ? Math.min(...limits) : null;
  const suggestedRiskPct = raw != null ? Math.max(0.1, Math.floor(raw * 4 + 1e-9) / 4) : null;
  const notes: string[] = [];
  if (r.drawdownType === "trailing") notes.push("Trailing drawdown: the loss limit moves up when your balance grows, so protect profits early.");
  if (r.drawdownType === "unknown" && r.maxDrawdownPct != null) notes.push("The site did not say whether the drawdown is trailing or fixed. Check it before you trade.");
  if (r.dailyLossPct != null && suggestedRiskPct != null) notes.push(`With ${suggestedRiskPct}% risk you can lose about ${Math.floor(r.dailyLossPct / suggestedRiskPct)} trades in a row before the daily limit.`);
  if (r.minTradingDays) notes.push(`You must trade at least ${r.minTradingDays} days, so do not rush the target.`);
  return {
    dailyLossAmount: amt(r.dailyLossPct), maxLossAmount: amt(r.maxDrawdownPct), profitTargetAmount: amt(r.profitTargetPct),
    suggestedRiskPct, perDayTargetPct: r.profitTargetPct != null && r.minTradingDays ? round(r.profitTargetPct / r.minTradingDays, 2) : null, notes,
  };
}

// ───────────────────────── today's trade log ─────────────────────────

export type DayState = "SAFE" | "CAUTION" | "STOP";
export interface DayStatusInput { balance: number; dailyLossPct: number; dailyTargetPct?: number; maxLossStreak: number; maxTrades: number; trades: number[] }
export interface DayStatus {
  pnl: number; lossLimit: number; /** dollars lost so far today (0 when the day is in profit) */ lossUsed: number; /** 0..100+ share of the loss limit that is used */ lossUsedPct: number;
  remaining: number; count: number; wins: number; losses: number; streak: number; state: DayState; reasons: string[]; targetAmount: number | null; targetPct: number | null;
}

/** Where the trader stands today. `trades` are profit/loss amounts in dollars, oldest first. A limit of 0 means "no such limit". */
export function dayStatus(i: DayStatusInput): DayStatus {
  const lossLimit = pos(i.balance) && pos(i.dailyLossPct) ? (i.balance * i.dailyLossPct) / 100 : 0;
  const t = i.trades.filter((x) => Number.isFinite(x));
  const pnl = t.reduce((a, b) => a + b, 0);
  const lossUsed = Math.max(0, -pnl);
  let streak = 0;
  for (let k = t.length - 1; k >= 0 && t[k] < 0; k--) streak++;
  const lossUsedPct = lossLimit > 0 ? (lossUsed / lossLimit) * 100 : 0;
  const reasons: string[] = [];
  if (lossLimit > 0 && lossUsed >= lossLimit - 1e-9) reasons.push("The daily loss limit is reached.");
  if (i.maxLossStreak > 0 && streak >= i.maxLossStreak) reasons.push(`${streak} losses in a row (your rule: stop after ${i.maxLossStreak}).`);
  if (i.maxTrades > 0 && t.length >= i.maxTrades) reasons.push(`${t.length} trades taken (your limit: ${i.maxTrades}).`);
  const caution = lossUsedPct >= 50 || (i.maxLossStreak > 1 && streak === i.maxLossStreak - 1) || (i.maxTrades > 0 && t.length === i.maxTrades - 1);
  const targetAmount = pos(i.balance) && i.dailyTargetPct && i.dailyTargetPct > 0 ? (i.balance * i.dailyTargetPct) / 100 : null;
  return {
    pnl: round(pnl), lossLimit: round(lossLimit), lossUsed: round(lossUsed), lossUsedPct: round(lossUsedPct, 1), remaining: round(Math.max(0, lossLimit - lossUsed)),
    count: t.length, wins: t.filter((x) => x > 0).length, losses: t.filter((x) => x < 0).length, streak,
    state: reasons.length ? "STOP" : caution ? "CAUTION" : "SAFE", reasons, targetAmount: targetAmount != null ? round(targetAmount) : null,
    targetPct: targetAmount ? round((Math.max(0, pnl) / targetAmount) * 100, 1) : null,
  };
}

// ───────────────────────── challenge simulator ─────────────────────────

/** small seeded random generator so the same inputs always show the same picture */
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export interface SimInput { riskPct: number; rr: number; winRatePct: number; targetPct: number; maxDdPct: number; trades?: number; runs?: number; seed?: number }
export interface SimResult {
  passPct: number; failPct: number; unfinishedPct: number; medianTradesToPass: number | null;
  /** equity in % of the start balance after each trade: 10th, 50th and 90th percentile over all runs */
  p10: number[]; p50: number[]; p90: number[]; trades: number; runs: number;
}

/**
 * Plays the same strategy many times. Each trade risks a fixed % of the START balance and wins `rr` times that with
 * the chance you typed. A run PASSES when equity reaches the target, FAILS when it falls by the max drawdown, and is
 * UNFINISHED if neither happens within `trades`. It shows what your own numbers imply, it does not predict anything.
 */
export function simulate(i: SimInput): Ok<SimResult> | Fail {
  if (!pos(i.riskPct) || i.riskPct > 50) return fail("Risk per trade must be between 0 and 50 %.");
  if (!pos(i.rr) || i.rr > 50) return fail("Enter the reward : risk ratio (for example 2).");
  if (!(i.winRatePct >= 0 && i.winRatePct <= 100)) return fail("Win rate must be between 0 and 100 %.");
  if (!pos(i.targetPct) || i.targetPct > 500) return fail("Enter the profit target in %.");
  if (!pos(i.maxDdPct) || i.maxDdPct > 100) return fail("Enter the maximum drawdown in %.");
  const trades = Math.max(10, Math.min(300, Math.trunc(i.trades ?? 100)));
  const runs = Math.max(50, Math.min(2000, Math.trunc(i.runs ?? 500)));
  const rnd = mulberry32(i.seed ?? 12345);
  const w = i.winRatePct / 100;
  const paths: Float64Array[] = [];
  let pass = 0, fail_ = 0;
  const passAt: number[] = [];
  for (let r = 0; r < runs; r++) {
    const path = new Float64Array(trades + 1);
    let eq = 100, done: "P" | "F" | null = null;
    path[0] = eq;
    for (let t = 1; t <= trades; t++) {
      if (!done) {
        eq += rnd() < w ? i.riskPct * i.rr : -i.riskPct;
        if (eq >= 100 + i.targetPct) { done = "P"; pass++; passAt.push(t); }
        else if (eq <= 100 - i.maxDdPct) { done = "F"; fail_++; }
      }
      path[t] = eq;
    }
    paths.push(path);
  }
  const pick = (q: number) => Array.from({ length: trades + 1 }, (_, t) => { const col = paths.map((p) => p[t]).sort((a, b) => a - b); return round(col[Math.min(col.length - 1, Math.floor(q * col.length))], 2); });
  passAt.sort((a, b) => a - b);
  return { ok: true, v: {
    passPct: round((pass / runs) * 100, 1), failPct: round((fail_ / runs) * 100, 1), unfinishedPct: round(((runs - pass - fail_) / runs) * 100, 1),
    medianTradesToPass: passAt.length ? passAt[Math.floor(passAt.length / 2)] : null, p10: pick(0.1), p50: pick(0.5), p90: pick(0.9), trades, runs,
  } };
}
