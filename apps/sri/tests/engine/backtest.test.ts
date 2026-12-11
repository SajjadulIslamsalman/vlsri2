import { test } from "node:test";
import assert from "node:assert/strict";
import { runBacktest } from "../../src/engine/index.ts";
import type { BacktestTrade } from "../../src/engine/index.ts";
import { microWalk, PERMISSIVE, randomWalk } from "./helpers.ts";

const closedTrades = (t: BacktestTrade[]) => t.filter((x) => x.status === "WIN" || x.status === "LOSS" || x.status === "TIMEOUT");

test("trades never overlap: scanning resumes on the candle where the previous trade ended", () => {
  const r = runBacktest(randomWalk(1, 3000, { vol: 6 }));
  assert.ok(r.trades.length > 20, `only ${r.trades.length} trades`);
  let prevEnd = -1;
  for (const t of r.trades) {
    assert.ok(t.signalIndex >= prevEnd, `signal ${t.signalIndex} starts before the previous trade ended (${prevEnd})`);
    assert.ok(t.signalIndex >= 79, "warm-up respected");
    if (t.filledIndex !== null) assert.ok(t.filledIndex > t.signalIndex, "a trade can only fill AFTER the signal candle");
    if (t.exitIndex !== null) assert.ok(t.exitIndex > t.signalIndex);
    prevEnd = t.exitIndex ?? Infinity;
  }
});

test("statistics are consistent with the trade list (independent recomputation)", () => {
  const r = runBacktest(randomWalk(2, 3500, { vol: 6 }), { target: 2 });
  const closed = closedTrades(r.trades);
  const rs = closed.map((t) => t.r as number);
  const s = r.stats;
  assert.equal(s.signals, r.trades.length);
  assert.equal(s.wins + s.losses + s.timeouts, closed.length);
  assert.equal(s.wins, closed.filter((t) => t.status === "WIN").length);
  assert.ok(Math.abs(s.totalR - rs.reduce((a, b) => a + b, 0)) < 1e-9);
  assert.ok(Math.abs((s.expectancyR as number) - s.totalR / closed.length) < 1e-12);
  assert.ok(Math.abs((s.winRate as number) - s.wins / closed.length) < 1e-12);
  const gain = rs.filter((x) => x > 0).reduce((a, b) => a + b, 0);
  const loss = -rs.filter((x) => x < 0).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs((s.profitFactor as number) - gain / loss) < 1e-9);
  let cum = 0;
  let peak = 0;
  let dd = 0;
  for (const x of rs) {
    cum += x;
    peak = Math.max(peak, cum);
    dd = Math.max(dd, peak - cum);
  }
  assert.ok(Math.abs(s.maxDrawdownR - dd) < 1e-9);
  assert.equal(s.byDirection.BULL.closed + s.byDirection.BEAR.closed, closed.length);
  // every WIN is exactly the chosen target's own multiple of that trade's risk; every LOSS is at least -1R
  for (const t of closed) {
    const risk = Math.abs(t.entry - t.stopLoss);
    const target2R = Math.abs(t.takeProfits[1] - t.entry) / risk;
    if (t.status === "WIN") assert.ok(Math.abs((t.r as number) - target2R) < 0.06, `win R ${t.r} vs TP2 ${target2R}`);
    if (t.status === "LOSS") assert.ok((t.r as number) <= -1 + 1e-9);
  }
});

test("deterministic: same candles + options => identical result", () => {
  const c = randomWalk(3, 2500, { vol: 6 });
  assert.equal(JSON.stringify(runBacktest(c, { target: 1 })), JSON.stringify(runBacktest(c, { target: 1 })));
});

test("spread is charged in R (spread / risk) on filled trades only", () => {
  const c = randomWalk(4, 3000, { vol: 6 });
  const free = runBacktest(c);
  const costly = runBacktest(c, { spread: 0.5 });
  assert.equal(costly.trades.length, free.trades.length);
  let checked = 0;
  free.trades.forEach((t, i) => {
    const u = costly.trades[i];
    if (t.r === null) {
      assert.equal(u.r, null);
      return;
    }
    const risk = Math.abs(t.entry - t.stopLoss);
    assert.ok(Math.abs((t.r as number) - (u.r as number) - 0.5 / risk) < 1e-9);
    assert.equal(u.rawR, t.rawR, "raw R is the pre-cost number");
    checked++;
  });
  assert.ok(checked > 20);
  assert.ok((costly.stats.expectancyR as number) < (free.stats.expectancyR as number));
});

test("stride only changes how often the engine looks; results stay valid", () => {
  const c = randomWalk(5, 3000, { vol: 6 });
  const r = runBacktest(c, { stride: 5 });
  assert.ok(r.trades.length > 5);
  assert.equal(r.params.stride, 5);
});

test("too little data yields an empty, well-formed result", () => {
  const r = runBacktest(randomWalk(6, 50));
  assert.equal(r.trades.length, 0);
  assert.equal(r.stats.signals, 0);
  assert.equal(r.stats.expectancyR, null);
  assert.equal(r.stats.winRate, null);
});

test("NO LEAKAGE: on a driftless martingale price path the rule set has no positive expectancy", () => {
  // Candles come from one fine-grained Gaussian random walk, so there is nothing to predict.
  // Any rule that peeks at the future would show a large positive expectancy here; a causal one
  // can only lose a little to the resolver's pessimistic tie-breaks. Seeds are fixed => deterministic.
  const seeds = Array.from({ length: 8 }, (_, i) => 300 + i);
  const paths = seeds.map((s) => microWalk(s, 4000));
  for (const target of [1, 2, 3] as const) {
    const rs: number[] = [];
    for (const p of paths) {
      for (const t of closedTrades(runBacktest(p, { target, engine: PERMISSIVE }).trades)) rs.push(t.r as number);
    }
    assert.ok(rs.length > 800, `target ${target}: only ${rs.length} trades`);
    const mean = rs.reduce((a, b) => a + b, 0) / rs.length;
    const sd = Math.sqrt(rs.reduce((a, b) => a + (b - mean) ** 2, 0) / (rs.length - 1));
    const se = sd / Math.sqrt(rs.length);
    assert.ok(mean <= 2 * se, `target ${target}: mean ${mean.toFixed(3)}R is significantly POSITIVE on noise (se ${se.toFixed(3)}) - look-ahead leak?`);
    assert.ok(mean > -0.35, `target ${target}: mean ${mean.toFixed(3)}R is implausibly negative - resolver too pessimistic?`);
  }
});
