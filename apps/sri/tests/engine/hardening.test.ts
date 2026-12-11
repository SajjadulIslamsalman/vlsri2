import test from "node:test";
import assert from "node:assert/strict";
import { analyzeMarket, resolveTrade } from "../../src/engine/index.ts";
import { findNonFinite, randomWalk } from "./helpers.ts";

test("resolveTrade: a damaged journal plan is INVALID, it never throws", () => {
  const candles = randomWalk(1, 60, { start: 100, vol: 1 });
  const damaged: unknown[] = [
    null,
    undefined,
    {},
    { direction: "BULL" },
    { direction: "BULL", orderType: "MARKET", entry: 100, stopLoss: 99 },                       // no takeProfits
    { direction: "BEAR", orderType: "LIMIT", entry: "x", stopLoss: null, takeProfits: "no" },
    { direction: "BULL", orderType: "MARKET", entry: 100, stopLoss: 99, takeProfits: [] },
    { direction: "BULL", orderType: "MARKET", entry: 100, stopLoss: 99, takeProfits: [NaN] },
    42,
    "plan",
  ];
  for (const p of damaged) {
    const r = resolveTrade(p as never, candles, {});
    assert.equal(r.status, "INVALID", JSON.stringify(p));
    assert.equal(findNonFinite(r), null);
  }
});

test("resolveTrade: a valid plan still resolves as before", () => {
  const candles = randomWalk(2, 80, { start: 100, vol: 2 });
  const r = resolveTrade({ direction: "BULL", orderType: "MARKET", entry: 100, stopLoss: 90, takeProfits: [110, 120, 130] }, candles, {});
  assert.notEqual(r.status, "INVALID");
});

test("analyzeMarket: candle values so large that the ATR overflows give an empty report, not Infinity", () => {
  const cs = randomWalk(3, 120, { start: 500, vol: 3 });
  for (let i = 30; i < 70; i++) cs[i].high = 1e308;
  const rep = analyzeMarket(cs, {}, { intervalSec: 3600 });
  assert.equal(findNonFinite(rep), null, "no Infinity / NaN anywhere in the report");
  assert.equal(rep.plan, null);
});
