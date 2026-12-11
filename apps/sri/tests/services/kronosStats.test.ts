import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzePlan, closeCone, forecastAlignment, replayPath, toPlanLike, upShare, type PlanLike } from "../../src/services/kronosStats.ts";
import type { FcCandle } from "../../src/server/forecastStore.ts";

const buy: PlanLike = { direction: "BUY", orderType: "LIMIT", entry: 100, stopLoss: 98, takeProfit: 105 };
const sell: PlanLike = { direction: "SELL", orderType: "LIMIT", entry: 100, stopLoss: 102, takeProfit: 95 };
const c = (o: number, h: number, l: number, cl: number): FcCandle => [o, h, l, cl];

test("BUY limit: filled on the way down, then target first", () => {
  assert.equal(replayPath([c(101, 101.5, 99.8, 100.5), c(100.5, 105.5, 100.2, 105)], buy, 101), "TP");
});
test("BUY limit: filled then stopped", () => {
  assert.equal(replayPath([c(101, 101.2, 99.9, 100), c(100, 100.5, 97.5, 98)], buy, 101), "SL");
});
test("a candle that fills the order AND reaches the stop counts as a stop; one that touches both stop and target is a stop", () => {
  assert.equal(replayPath([c(101, 101, 97.5, 98)], buy, 101), "SL");
  assert.equal(replayPath([c(100, 106, 97, 100)], { ...buy, orderType: "MARKET" }, 100), "SL");
});
test("never reaching the entry is NOFILL; filled with no result inside the horizon is OPEN", () => {
  assert.equal(replayPath([c(103, 104, 102.5, 103.5), c(103.5, 104, 102.2, 103)], buy, 103), "NOFILL");
  assert.equal(replayPath([c(101, 101.5, 99.9, 100.5), c(100.5, 101, 100, 100.8)], buy, 101), "OPEN");
});
test("a price already beyond the entry fills at once (limit above the market for a buy)", () => {
  assert.equal(replayPath([c(99, 106, 99, 105)], buy, 99), "TP");
});
test("SELL mirrors BUY", () => {
  assert.equal(replayPath([c(99, 100.2, 98.8, 99), c(99, 99.5, 94.5, 95)], sell, 99), "TP");
  assert.equal(replayPath([c(99, 102.5, 98.9, 102)], sell, 99), "SL");
});

test("analyzePlan counts outcomes and gives a verdict from the filled paths only", () => {
  const tp = [c(101, 101.2, 99.9, 100.5), c(100.5, 105.5, 100.2, 105)];
  const sl = [c(101, 101.2, 99.9, 100), c(100, 100.5, 97.5, 98)];
  const none = [c(103, 104, 102.5, 103.5), c(103.5, 104, 102.2, 103)];
  const a = analyzePlan([tp, tp, tp, sl, none], buy, 101);
  assert.deepEqual([a.paths, a.tp, a.sl, a.open, a.noFill], [5, 3, 1, 0, 1]);
  assert.equal(a.tpShare, 0.75);
  assert.equal(a.verdict, "agrees");
  assert.equal(analyzePlan([sl, sl, sl, tp], buy, 101).verdict, "disagrees");
  assert.equal(analyzePlan([sl, tp], buy, 101).verdict, "mixed");
});
test("when almost no path fills the verdict is no-fill, not a guess", () => {
  const none = [c(103, 104, 102.5, 103.5)];
  const tp = [c(100, 105.5, 99.5, 105)];
  const a = analyzePlan([none, none, none, none, tp], buy, 103);
  assert.equal(a.verdict, "no-fill");
  assert.equal(a.tpShare, null);
  assert.equal(analyzePlan([], buy, 100).verdict, "no-fill");
});

test("closeCone: median and the 20-80% band per step", () => {
  const mk = (cl: number): FcCandle[] => [c(cl, cl + 1, cl - 1, cl), c(cl, cl + 1, cl - 1, cl + 1)];
  const cone = closeCone([mk(100), mk(101), mk(102), mk(103), mk(104)])!;
  assert.deepEqual(cone.median, [102, 103]);
  assert.ok(cone.lo[0] < cone.median[0] && cone.hi[0] > cone.median[0]);
  assert.equal(closeCone([]), null);
});
test("upShare: how many paths end above the last close", () => {
  const up: FcCandle[] = [c(100, 102, 99, 101)];
  const down: FcCandle[] = [c(100, 101, 98, 99)];
  assert.equal(upShare([up, up, down, down], 100), 0.5);
  assert.equal(upShare([], 100), null);
});

test("the engine's own names work: BULL is a buy, BEAR is a sell, and the plan is judged against TP1", () => {
  const p = toPlanLike({ direction: "BULL", orderType: "LIMIT", entry: 100, stopLoss: 98, takeProfits: [105, 110, 115], rr: [2, 4, 6], risk: 2, riskAtr: 1, basis: "", invalidation: "" } as any);
  assert.deepEqual(p, { direction: "BULL", orderType: "LIMIT", entry: 100, stopLoss: 98, takeProfit: 105 });
  assert.equal(replayPath([c(101, 101.5, 99.8, 100.5), c(100.5, 105.5, 100.2, 105)], p, 101), "TP");
  const bear = toPlanLike({ direction: "BEAR", orderType: "LIMIT", entry: 100, stopLoss: 102, takeProfits: [95, 90, 85] } as any);
  assert.equal(replayPath([c(99, 100.2, 98.8, 99), c(99, 99.5, 94.5, 95)], bear, 99), "TP");
});

test("a forecast is applied only when it was made from the current last closed candle", () => {
  assert.deepEqual(forecastAlignment(1000, 900, 1000), { elapsed: 0, usable: true });
  assert.deepEqual(forecastAlignment(1000, 900, 1900), { elapsed: 1, usable: false });
  assert.equal(forecastAlignment(1000, 900, 2800).elapsed, 2);
  assert.equal(forecastAlignment(2000, 900, 1000).usable, true, "a forecast from a newer candle than the chart's is not older");
});
