import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_OPTIONS, analyzeMarket } from "../../src/engine/index.ts";
import type { Candle, TechnicalReport } from "../../src/engine/index.ts";
import { findNonFinite, flat, mulberry32, PERMISSIVE, randomWalk } from "./helpers.ts";

const close = (a: number, b: number, tol: number, msg: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tol ${tol})`);

/** A sweep of random-walk scenarios: different seeds, volatility, drift, price level. */
function scenarios(count: number) {
  const out: { seed: number; candles: Candle[] }[] = [];
  const r = mulberry32(99);
  for (let i = 0; i < count; i++) {
    const seed = 1000 + i;
    const start = [4000, 150.25, 1.0845, 65000, 22.5][i % 5];
    const vol = start * (0.0008 + r() * 0.0025);
    const drift = (r() - 0.5) * vol * 0.12;
    out.push({ seed, candles: randomWalk(seed, 200 + Math.floor(r() * 250), { start, vol, drift }) });
  }
  return out;
}

function checkReportInvariants(rep: TechnicalReport, label: string) {
  assert.equal(findNonFinite(rep), null, `${label}: non-finite number in report at ${findNonFinite(rep)}`);
  assert.equal(JSON.parse(JSON.stringify(rep)) !== null, true);
  const sum = rep.confluence.items.reduce((s, i) => s + i.points, 0);
  assert.equal(rep.confluence.net, sum, `${label}: net == sum(items)`);
  assert.equal(rep.confluence.score, Math.min(10, Math.abs(sum)));
  if (rep.status !== "OK") {
    assert.equal(rep.plan, null);
    assert.ok(rep.noTradeReasons.length > 0);
    return;
  }
  assert.equal(rep.plan === null, rep.noTradeReasons.length > 0, `${label}: plan xor noTradeReasons`);
  const p = rep.plan;
  if (!p) return;
  const d = rep.params.decimals;
  const tick = 10 ** -d;
  const long = p.direction === "BULL";
  assert.equal(long, rep.bias === "BULLISH", `${label}: plan follows bias`);
  for (const v of [p.entry, p.stopLoss, ...p.takeProfits]) {
    assert.equal(Number(v.toFixed(d)), v, `${label}: ${v} is rounded to ${d} decimals`);
  }
  if (long) {
    assert.ok(p.stopLoss < p.entry && p.entry < p.takeProfits[0] && p.takeProfits[0] < p.takeProfits[1] && p.takeProfits[1] < p.takeProfits[2], `${label}: long ordering`);
  } else {
    assert.ok(p.stopLoss > p.entry && p.entry > p.takeProfits[0] && p.takeProfits[0] > p.takeProfits[1] && p.takeProfits[1] > p.takeProfits[2], `${label}: short ordering`);
  }
  close(p.risk, Math.abs(p.entry - p.stopLoss), tick / 2, `${label}: risk`);
  const atr = rep.atr!;
  const slack = tick / atr + 1e-9;
  assert.ok(p.riskAtr >= rep.params.minRiskAtr - slack - 0.01, `${label}: risk ${p.riskAtr} ATR below minimum`);
  assert.ok(p.riskAtr <= rep.params.maxRiskAtr + slack + 0.01, `${label}: risk ${p.riskAtr} ATR above maximum`);
  // targets: the reported R is the real distance in R, each target offers at least its minimum, and each is >= half an R
  // beyond the previous one (their prices come from opposing structure or, with none in reach, from plain R multiples)
  const minR = [Math.max(rep.params.rr[0], rep.params.minTp1R), rep.params.rr[1], rep.params.rr[2]];
  const rTol = 0.02 + tick / p.risk;
  p.takeProfits.forEach((tp, i) => {
    close(p.rr[i], Math.abs(tp - p.entry) / p.risk, rTol, `${label}: reported R multiple ${i + 1}`);
    assert.ok(p.rr[i] >= minR[i] - rTol, `${label}: TP${i + 1} offers ${p.rr[i]}R, needs ${minR[i]}R`);
    if (i > 0) assert.ok(p.rr[i] - p.rr[i - 1] >= 0.5 - 2 * rTol, `${label}: TP${i + 1} is not half an R beyond TP${i}`);
  });
  assert.ok(Array.isArray(p.tpSources) && p.tpSources.length === 3, `${label}: every target says where it comes from`);
  assert.ok(p.rr[0] >= rep.params.minTp1R - rTol, `${label}: the first target is never a noise-sized scalp`);
  const price = rep.price!;
  if (p.orderType === "MARKET") assert.equal(p.entry, price, `${label}: market entry is the last close`);
  else if (long) assert.ok(p.entry < price, `${label}: long limit must be below price`);
  else assert.ok(p.entry > price, `${label}: short limit must be above price`);
  // stop must be on the losing side of the structural anchor idea: beyond the entry by construction
  assert.ok(p.basis.length > 0 && p.invalidation.length > 0);
}

test("property: every report over 250 random markets satisfies the plan / numeric invariants", () => {
  let ok = 0;
  let withPlan = 0;
  let longs = 0;
  let shorts = 0;
  for (const { seed, candles } of scenarios(250)) {
    const rep = analyzeMarket(candles, PERMISSIVE);
    checkReportInvariants(rep, `seed ${seed}`);
    ok++;
    if (rep.plan) {
      withPlan++;
      if (rep.plan.direction === "BULL") longs++;
      else shorts++;
    }
  }
  assert.equal(ok, 250);
  // guard against a vacuous test: the engine must actually produce plans on both sides
  assert.ok(withPlan >= 25, `only ${withPlan}/250 reports had a plan`);
  assert.ok(longs >= 8 && shorts >= 8, `long ${longs} / short ${shorts}`);
});

test("determinism: identical input => byte-identical report; input is never mutated", () => {
  for (const { seed, candles } of scenarios(20)) {
    const snapshot = JSON.stringify(candles);
    const a = JSON.stringify(analyzeMarket(candles));
    const b = JSON.stringify(analyzeMarket(candles));
    const c = JSON.stringify(analyzeMarket(structuredClone(candles)));
    assert.equal(a, b, `seed ${seed}: two runs differ`);
    assert.equal(a, c, `seed ${seed}: clone differs`);
    assert.equal(JSON.stringify(candles), snapshot, `seed ${seed}: input was mutated`);
  }
});

test("unsorted / duplicated input gives the same report as clean input", () => {
  const c = randomWalk(5, 260, { vol: 6, drift: 0.3 });
  const shuffled = [...c.slice(100), ...c.slice(0, 100), c[150], c[10]];
  assert.equal(JSON.stringify(analyzeMarket(shuffled)), JSON.stringify(analyzeMarket(c)));
});

test("mirror symmetry: flipping the market upside-down flips every directional output", () => {
  const C = 8000;
  const mirror = (c: Candle): Candle => ({
    time: c.time,
    open: C - c.open,
    high: C - c.low,
    low: C - c.high,
    close: C - c.close,
  });
  let compared = 0;
  let plans = 0;
  for (let i = 0; i < 60; i++) {
    const candles = randomWalk(500 + i, 260, { vol: 6, drift: ((i % 7) - 3) * 0.08 });
    const a = analyzeMarket(candles, PERMISSIVE);
    const b = analyzeMarket(candles.map(mirror), PERMISSIVE);
    const tag = `case ${i}`;
    const flip = { BULL: "BEAR", BEAR: "BULL", BULLISH: "BEARISH", BEARISH: "BULLISH", NEUTRAL: "NEUTRAL" } as Record<string, string>;
    assert.equal(b.bias, flip[a.bias], `${tag}: bias`);
    assert.equal(b.structure.trend, { UPTREND: "DOWNTREND", DOWNTREND: "UPTREND", RANGE: "RANGE" }[a.structure.trend], `${tag}: trend`);
    assert.equal(b.confluence.net + a.confluence.net, 0, `${tag}: net must cancel out`);
    assert.deepEqual(
      b.structure.recentEvents.map((e) => [e.type, flip[e.direction], e.index]),
      a.structure.recentEvents.map((e) => [e.type, e.direction, e.index]),
      `${tag}: events`,
    );
    assert.deepEqual(
      b.sweeps.map((s) => [flip[s.direction], s.index]),
      a.sweeps.map((s) => [s.direction, s.index]),
      `${tag}: sweeps`,
    );
    assert.equal(b.zones.orderBlocks.length, a.zones.orderBlocks.length, `${tag}: OB count`);
    assert.equal(b.zones.fvg.length, a.zones.fvg.length, `${tag}: FVG count`);
    assert.equal(b.zones.support.length, a.zones.resistance.length, `${tag}: SR support<->resistance`);
    assert.equal(b.zones.resistance.length, a.zones.support.length, `${tag}: SR resistance<->support`);
    assert.equal(b.structure.swingPattern.split("+").map((x) => ({ HH: "LL", LL: "HH", HL: "LH", LH: "HL", EQH: "EQL", EQL: "EQH" }[x] ?? x)).reverse().join("+"), a.structure.swingPattern, `${tag}: swing pattern`);
    assert.equal(b.plan === null, a.plan === null, `${tag}: plan presence`);
    if (a.plan && b.plan) {
      plans++;
      assert.equal(b.plan.direction, flip[a.plan.direction]);
      assert.equal(b.plan.orderType, a.plan.orderType);
      close(b.plan.entry, C - a.plan.entry, 0.011, `${tag}: entry`);
      close(b.plan.stopLoss, C - a.plan.stopLoss, 0.011, `${tag}: stop`);
      b.plan.takeProfits.forEach((tp, k) => close(tp, C - a.plan!.takeProfits[k], 0.011, `${tag}: tp${k + 1}`));
    }
    compared++;
  }
  assert.equal(compared, 60);
  assert.ok(plans >= 5, `mirror test must exercise plans (got ${plans})`);
});

test("shift invariance: adding a constant to every price moves levels but not structure", () => {
  for (let i = 0; i < 30; i++) {
    const candles = randomWalk(700 + i, 240, { vol: 5, drift: ((i % 5) - 2) * 0.1 });
    const shifted = candles.map((c) => ({ ...c, open: c.open + 1000, high: c.high + 1000, low: c.low + 1000, close: c.close + 1000 }));
    const a = analyzeMarket(candles);
    const b = analyzeMarket(shifted);
    assert.equal(b.bias, a.bias);
    assert.equal(b.structure.trend, a.structure.trend);
    assert.deepEqual(
      b.structure.recentEvents.map((e) => [e.type, e.direction, e.index]),
      a.structure.recentEvents.map((e) => [e.type, e.direction, e.index]),
    );
    assert.equal(b.plan === null, a.plan === null, `case ${i}: plan presence`);
    if (a.plan && b.plan) {
      close(b.plan.entry, a.plan.entry + 1000, 0.011, "entry");
      close(b.plan.stopLoss, a.plan.stopLoss + 1000, 0.011, "stop");
    }
  }
});

test("closed-candle contract: a still-forming last candle is ignored and flagged", () => {
  const c = randomWalk(8, 240, { vol: 6 });
  const interval = 3600;
  const lastClosed = c[c.length - 2];
  const nowSec = lastClosed.time + interval + 600; // 10 min into the final candle
  const withForming = analyzeMarket(c, {}, { intervalSec: interval, nowSec });
  const without = analyzeMarket(c.slice(0, -1), {}, { intervalSec: interval });
  assert.equal(withForming.asOfTime, lastClosed.time);
  assert.ok(withForming.warnings.some((w) => /not closed yet/.test(w)));
  assert.deepEqual({ ...withForming, warnings: [] }, { ...without, warnings: [] });

  // once the candle has closed it is used
  const later = analyzeMarket(c, {}, { intervalSec: interval, nowSec: c[c.length - 1].time + interval });
  assert.equal(later.asOfTime, c[c.length - 1].time);
});

test("changing a candle that is still forming can never change the report (no repaint on live data)", () => {
  const c = randomWalk(12, 240, { vol: 6 });
  const interval = 3600;
  const nowSec = c[c.length - 1].time + 1200; // last candle is forming
  const base = JSON.stringify(analyzeMarket(c, {}, { intervalSec: interval, nowSec }));
  for (const [dh, dl, dc] of [
    [50, -50, 40],
    [200, -300, -250],
    [0, -999, -999],
  ]) {
    const mutated = c.map((x) => ({ ...x }));
    const l = mutated[mutated.length - 1];
    l.high += dh;
    l.low += dl;
    l.close += dc;
    assert.equal(JSON.stringify(analyzeMarket(mutated, {}, { intervalSec: interval, nowSec })), base);
  }
});

test("insufficient or unusable data returns an honest INSUFFICIENT_DATA report, never a plan", () => {
  const few = analyzeMarket(randomWalk(1, 30));
  assert.equal(few.status, "INSUFFICIENT_DATA");
  assert.equal(few.plan, null);
  assert.match(few.noTradeReasons[0], /at least 80/);
  assert.equal(analyzeMarket([]).status, "INSUFFICIENT_DATA");

  const flatline = analyzeMarket(flat(Array.from({ length: 120 }, () => 100)));
  assert.equal(flatline.status, "INSUFFICIENT_DATA");
  assert.match(flatline.noTradeReasons[0], /ATR/);
  assert.equal(findNonFinite(flatline), null);

  const junk = analyzeMarket([{ time: 1 }, null, undefined, { time: 2, open: -1, high: 1, low: 1, close: 1 }] as never);
  assert.equal(junk.status, "INSUFFICIENT_DATA");
});

test("options: nonsense values fall back to defaults, decimals are chosen from the price level", () => {
  const c = randomWalk(3, 220, { start: 1.0845, vol: 0.0012 });
  const rep = analyzeMarket(c, {
    swingLeft: -3,
    swingRight: Number.NaN,
    rr: [3, 2, 1],
    maxRiskAtr: -1,
    minBars: 0,
  } as never);
  assert.equal(rep.params.swingLeft, DEFAULT_OPTIONS.swingLeft);
  assert.equal(rep.params.swingRight, DEFAULT_OPTIONS.swingRight);
  assert.deepEqual(rep.params.rr, DEFAULT_OPTIONS.rr);
  assert.equal(rep.params.maxRiskAtr, DEFAULT_OPTIONS.maxRiskAtr);
  assert.equal(rep.params.decimals, 5, "FX-sized prices get 5 decimals");
  assert.equal(analyzeMarket(randomWalk(3, 220)).params.decimals, 2);
  assert.equal(analyzeMarket(randomWalk(3, 220), { decimals: 3 }).params.decimals, 3);
  // explicit undefined must not override defaults
  assert.equal(analyzeMarket(randomWalk(3, 220), { swingLeft: undefined }).params.swingLeft, 3);
});

test("maxBars bounds the analysed window", () => {
  const rep = analyzeMarket(randomWalk(4, 900), { maxBars: 300 });
  assert.equal(rep.barsUsed, 300);
  assert.ok(rep.structure.swings.length <= 12);
  assert.ok(rep.zones.fvg.length <= 5 && rep.zones.orderBlocks.length <= 4);
});

test("a trending staircase is classified in the right direction and never produces a counter-trend plan", () => {
  const stairs = (dir: 1 | -1) => {
    const closes: number[] = [];
    let p = 4000;
    for (let leg = 0; leg < 14; leg++) {
      for (let i = 0; i < 6; i++) closes.push((p += dir * 4)); // impulse
      for (let i = 0; i < 3; i++) closes.push((p -= dir * 3)); // pullback
    }
    return closes.map((v, i) => ({
      time: 1_700_000_000 + i * 3600,
      open: i === 0 ? v : closes[i - 1],
      high: Math.max(v, i === 0 ? v : closes[i - 1]) + 1.2,
      low: Math.min(v, i === 0 ? v : closes[i - 1]) - 1.2,
      close: v,
    }));
  };
  const up = analyzeMarket(stairs(1));
  const down = analyzeMarket(stairs(-1));
  assert.equal(up.structure.trend, "UPTREND");
  assert.equal(up.bias, "BULLISH");
  assert.notEqual(up.plan?.direction, "BEAR");
  assert.equal(down.structure.trend, "DOWNTREND");
  assert.equal(down.bias, "BEARISH");
  assert.notEqual(down.plan?.direction, "BULL");
  checkReportInvariants(up, "up staircase");
  checkReportInvariants(down, "down staircase");
});
