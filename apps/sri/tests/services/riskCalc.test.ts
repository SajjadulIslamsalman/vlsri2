import { test } from "node:test";
import assert from "node:assert/strict";
import { positionSize, dayPlan, targetPlan, challengePlan, valuePerUnit, type FundedRules } from "../../src/services/riskCalc.ts";

test("position size: gold, $1000, 1% risk, 5.00 stop -> 0.02 lot and the risk never exceeds the limit", () => {
  const r = positionSize({ balance: 1000, riskPct: 1, entry: 4000, stop: 3995, valuePerUnit: valuePerUnit("XAUUSD", 4000) });
  assert.ok(r.ok);
  assert.equal(r.v.riskAmount, 10);
  assert.equal(r.v.lotsRounded, 0.02);
  assert.ok(r.v.actualRisk <= 10);
});

test("position size rounds DOWN, works for shorts and rejects bad input with a reason", () => {
  const s = positionSize({ balance: 5000, riskPct: 0.5, entry: 1.1, stop: 1.1025, valuePerUnit: 100000 });
  assert.ok(s.ok); assert.ok(s.v.actualRisk <= 25 + 1e-9);
  for (const bad of [{ balance: 0 }, { riskPct: 0 }, { riskPct: 101 }, { stop: 4000 }, { valuePerUnit: 0 }, { entry: NaN }]) {
    const r = positionSize({ balance: 1000, riskPct: 1, entry: 4000, stop: 3995, valuePerUnit: 100, ...bad });
    assert.equal(r.ok, false);
    assert.ok(!r.ok && r.reason.length > 5);
  }
});

test("position size refuses when even the smallest lot is too big", () => {
  const r = positionSize({ balance: 100, riskPct: 1, entry: 4000, stop: 3900, valuePerUnit: 100 });
  assert.equal(r.ok, false);
});

test("day plan: $10,000, 1% risk, 5% daily limit -> stops after 5 losses; breakeven win rate at RR 2 is 33.3%", () => {
  const r = dayPlan({ balance: 10000, riskPct: 1, dailyLossPct: 5, rr: 2, winRatePct: 50 });
  assert.ok(r.ok);
  assert.equal(r.v.riskPerTrade, 100);
  assert.equal(r.v.dailyLossLimit, 500);
  assert.equal(r.v.lossesBeforeStop, 5);
  assert.equal(r.v.breakevenWinRatePct, 33.3);
  assert.equal(r.v.expectancyR, 0.5);
  assert.equal(r.v.expectedPerTrade, 50);
  assert.equal(r.v.stopOutChancePct, 3.13);
});

test("day plan: a bad win rate gives negative expectancy, not a crash", () => {
  const r = dayPlan({ balance: 1000, riskPct: 2, dailyLossPct: 4, rr: 1, winRatePct: 30 });
  assert.ok(r.ok && r.v.expectancyR < 0 && r.v.expectedPerTrade < 0);
  assert.equal(dayPlan({ balance: 1000, riskPct: 2, dailyLossPct: 4, rr: 1, winRatePct: 130 }).ok, false);
});

test("target plan: 10% target, 1% risk, RR 2 -> 5 winners; trades needed uses the win rate", () => {
  const r = targetPlan({ balance: 10000, targetPct: 10, riskPct: 1, rr: 2, winRatePct: 50 });
  assert.ok(r.ok);
  assert.equal(r.v.targetAmount, 1000);
  assert.equal(r.v.winsNeeded, 5);
  assert.equal(r.v.tradesNeeded, 20);
  const none = targetPlan({ balance: 10000, targetPct: 10, riskPct: 1, rr: 1, winRatePct: 40 });
  assert.ok(none.ok && none.v.tradesNeeded === null);
});

const rules = (o: Partial<FundedRules> = {}): FundedRules => ({ firm: "X", accountSize: 100000, profitTargetPct: 10, dailyLossPct: 5, maxDrawdownPct: 10, drawdownType: "static", minTradingDays: 4, maxTradingDays: null, profitSplitPct: 80, newsRule: null, weekendRule: null, consistencyRule: null, otherRules: [], ...o });

test("challenge plan: percentages become dollars, suggested risk stays far from both limits", () => {
  const p = challengePlan(rules());
  assert.equal(p.dailyLossAmount, 5000);
  assert.equal(p.maxLossAmount, 10000);
  assert.equal(p.profitTargetAmount, 10000);
  assert.equal(p.suggestedRiskPct, 1);
  assert.equal(p.perDayTargetPct, 2.5);
  const tight = challengePlan(rules({ dailyLossPct: 2, maxDrawdownPct: 4 }));
  assert.equal(tight.suggestedRiskPct, 0.25 * Math.floor((Math.min(2 / 3, 0.4)) * 4) || 0.25);
});

test("challenge plan with unknown fields stays honest: nulls, no invented numbers", () => {
  const p = challengePlan(rules({ accountSize: null, profitTargetPct: null, dailyLossPct: null, maxDrawdownPct: null, minTradingDays: null, drawdownType: "unknown" }));
  assert.equal(p.dailyLossAmount, null); assert.equal(p.maxLossAmount, null); assert.equal(p.profitTargetAmount, null); assert.equal(p.perDayTargetPct, null);
  assert.equal(p.suggestedRiskPct, 1);
  assert.equal(challengePlan(rules({ drawdownType: "trailing" })).notes.some((n) => /Trailing/.test(n)), true);
});

import { dayStatus, simulate, mulberry32 } from "../../src/services/riskCalc.ts";

test("day status: fresh day is SAFE; half the limit lost is CAUTION; limit reached is STOP", () => {
  const base = { balance: 10000, dailyLossPct: 3, maxLossStreak: 3, maxTrades: 0 };
  assert.equal(dayStatus({ ...base, trades: [] }).state, "SAFE");
  const c = dayStatus({ ...base, trades: [-160] });
  assert.equal(c.state, "CAUTION"); assert.equal(c.lossUsed, 160); assert.equal(c.remaining, 140); assert.equal(c.lossUsedPct, 53.3);
  const s = dayStatus({ ...base, trades: [-100, -200] });
  assert.equal(s.state, "STOP"); assert.match(s.reasons[0], /daily loss limit/);
  assert.equal(dayStatus({ ...base, trades: [100, -50] }).state, "SAFE");
});

test("day status: loss streak and trade count rules, profits do not count as loss", () => {
  const b = { balance: 10000, dailyLossPct: 5, maxLossStreak: 2, maxTrades: 4 };
  assert.equal(dayStatus({ ...b, trades: [-10, -10] }).state, "STOP");
  assert.equal(dayStatus({ ...b, trades: [-10, 50, -10] }).streak, 1);
  assert.equal(dayStatus({ ...b, trades: [-10] }).state, "CAUTION");
  assert.equal(dayStatus({ ...b, trades: [10, 10, 10, 10] }).state, "STOP");
  const g = dayStatus({ ...b, trades: [300] });
  assert.equal(g.lossUsed, 0); assert.equal(g.pnl, 300);
  assert.equal(dayStatus({ ...b, dailyTargetPct: 3, trades: [150] }).targetPct, 50);
  assert.equal(dayStatus({ balance: 0, dailyLossPct: 0, maxLossStreak: 0, maxTrades: 0, trades: [-5, NaN] }).state, "SAFE");
});

test("simulator is deterministic, its shares add up to 100 and a good edge passes more often than a bad one", () => {
  const a = simulate({ riskPct: 1, rr: 2, winRatePct: 50, targetPct: 8, maxDdPct: 10 });
  const b = simulate({ riskPct: 1, rr: 2, winRatePct: 50, targetPct: 8, maxDdPct: 10 });
  assert.ok(a.ok && b.ok);
  assert.deepEqual(a.v, b.v);
  assert.ok(Math.abs(a.v.passPct + a.v.failPct + a.v.unfinishedPct - 100) < 0.2);
  assert.equal(a.v.p50.length, a.v.trades + 1);
  assert.ok(a.v.p10[a.v.trades] <= a.v.p50[a.v.trades] && a.v.p50[a.v.trades] <= a.v.p90[a.v.trades]);
  const bad = simulate({ riskPct: 1, rr: 1, winRatePct: 40, targetPct: 8, maxDdPct: 10 });
  assert.ok(bad.ok && bad.v.passPct < a.v.passPct);
  assert.ok(bad.v.failPct > a.v.failPct);
});

test("simulator: a certain win rate always passes; bad input is rejected with a reason", () => {
  const sure = simulate({ riskPct: 1, rr: 2, winRatePct: 100, targetPct: 8, maxDdPct: 10 });
  assert.ok(sure.ok); assert.equal(sure.v.passPct, 100); assert.equal(sure.v.medianTradesToPass, 4);
  for (const bad of [{ riskPct: 0 }, { rr: 0 }, { winRatePct: 120 }, { targetPct: 0 }, { maxDdPct: 0 }, { riskPct: 80 }]) assert.equal(simulate({ riskPct: 1, rr: 2, winRatePct: 50, targetPct: 8, maxDdPct: 10, ...bad }).ok, false);
  const r = mulberry32(1); const x = r(); assert.ok(x >= 0 && x < 1);
});
