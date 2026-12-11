import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateLive, liveTone, LIVE_DEFAULTS } from "../../src/services/liveSignal.ts";
import type { TradePlan } from "../../src/engine/index.ts";

const T0 = 1_780_000_000;
const INTERVAL = 900;
const longLimit: TradePlan = { direction: "BULL", orderType: "LIMIT", entry: 100, stopLoss: 98, takeProfits: [103, 105, 108], rr: [1.5, 2.5, 4], risk: 2, riskAtr: 1, basis: "b", invalidation: "i" };
const shortLimit: TradePlan = { direction: "BEAR", orderType: "LIMIT", entry: 100, stopLoss: 102, takeProfits: [97, 95, 92], rr: [1.5, 2.5, 4], risk: 2, riskAtr: 1, basis: "b", invalidation: "i" };
const longMarket: TradePlan = { ...longLimit, orderType: "MARKET", takeProfits: [104, 106, 108], rr: [2, 3, 4] };
const shortMarket: TradePlan = { ...shortLimit, orderType: "MARKET", takeProfits: [96, 94, 92], rr: [2, 3, 4] };

/** the plan's candle closed at T0 + INTERVAL; `bars` more bars have passed since */
const base = (plan: TradePlan, price: number, extra: Record<string, unknown> = {}, bars = 0) => ({
  plan, atr: 2, asOfSec: T0, intervalSec: INTERVAL, nowSec: T0 + INTERVAL + bars * INTERVAL + 30, price, ...extra,
});

test("limit long: price still far above the entry -> WAIT with the limit order and the distance in ATR", () => {
  const c = evaluateLive(base(longLimit, 102));
  assert.equal(c.state, "WAIT");
  assert.equal(c.tradable, true);
  assert.equal(c.entryDistAtr, 1);
  assert.deepEqual(c.order, { type: "LIMIT", price: 100 });
  assert.equal(c.rrNow, 1.5);
  assert.match(c.headline, /1\.00 ATR from the entry/);
});

test("limit long: within 0.35 ATR of the entry -> NEAR", () => {
  assert.equal(evaluateLive(base(longLimit, 100.6)).state, "NEAR");
  assert.equal(evaluateLive(base(longLimit, 100.8)).state, "WAIT"); // 0.4 ATR
});

test("limit long: the forming candle's low touched the entry -> filled (RUNNING in profit, TRIGGERED below the entry)", () => {
  const a = evaluateLive(base(longLimit, 100.4, { formingLow: 99.9 }));
  assert.equal(a.state, "RUNNING");
  assert.equal(a.tradable, false);
  const b = evaluateLive(base(longLimit, 99.5, { formingLow: 99.4 }));
  assert.equal(b.state, "TRIGGERED");
});

test("the stop is traded through -> INVALID, even if only the forming candle's wick did it", () => {
  const a = evaluateLive(base(longLimit, 99.5, { formingLow: 97.9 }));
  assert.equal(a.state, "INVALID");
  assert.match(a.detail, /97\.9/);
  assert.equal(evaluateLive(base(longLimit, 97.5)).state, "INVALID");
  assert.equal(evaluateLive(base(shortLimit, 101, { formingHigh: 102.1 })).state, "INVALID");
});

test("price ran to TP1 without touching the entry -> MISSED (do not chase)", () => {
  const c = evaluateLive(base(longLimit, 102.5, { formingHigh: 103.2, formingLow: 101.5 }));
  assert.equal(c.state, "MISSED");
  assert.equal(c.tradable, false);
  assert.match(c.headline, /without filling the entry/);
  assert.equal(evaluateLive(base(shortLimit, 97.5, { formingLow: 96.8, formingHigh: 98.5 })).state, "MISSED");
});

test("entry filled and a target reached -> TARGET n", () => {
  const c = evaluateLive(base(longLimit, 105.2, { formingLow: 99.8, formingHigh: 105.4 }));
  assert.equal(c.state, "TARGET");
  assert.equal(c.targetsReached, 2);
  assert.match(c.headline, /TARGET 2/);
});

test("a limit order that waited too long -> EXPIRED", () => {
  assert.equal(evaluateLive(base(longLimit, 102, {}, LIVE_DEFAULTS.maxWaitBars)).state, "WAIT");
  const c = evaluateLive(base(longLimit, 102, {}, LIVE_DEFAULTS.maxWaitBars + 1));
  assert.equal(c.state, "EXPIRED");
  assert.equal(c.tradable, false);
  assert.equal(c.barsOld, LIVE_DEFAULTS.maxWaitBars + 1);
});

test("market plan: price still at the entry -> READY at the ask (long) / bid (short) with the recomputed reward-to-risk", () => {
  const l = evaluateLive(base(longMarket, 100.3, { bid: 100.2, ask: 100.4 }));
  assert.equal(l.state, "NEAR");
  assert.deepEqual(l.order, { type: "MARKET", price: 100.4 });
  assert.equal(l.rrNow, 1.5); // (104 - 100.4) / (100.4 - 98)
  assert.match(l.headline, /enter at the market/);
  const s = evaluateLive(base(shortMarket, 99.7, { bid: 99.6, ask: 99.8 }));
  assert.equal(s.state, "NEAR");
  assert.deepEqual(s.order, { type: "MARKET", price: 99.6 });
  assert.equal(s.rrNow, 1.5); // (99.6 - 96) / (102 - 99.6)
});

test("market plan: price has run away -> MISSED instead of a chase, and a reached target means no room", () => {
  const chase = evaluateLive(base(longMarket, 102.5, { bid: 102.4, ask: 102.6 }));
  assert.equal(chase.state, "MISSED");
  assert.match(chase.headline, /moved 1\.25 ATR/);
  assert.ok(chase.rrNow !== null && chase.rrNow < LIVE_DEFAULTS.minLiveRR);
  const done = evaluateLive(base(longMarket, 104.5, { formingHigh: 104.6 }));
  assert.equal(done.state, "MISSED");
  assert.match(done.headline, /already reached TP1/);
});

test("a wide spread is flagged, a normal one is not", () => {
  const wide = evaluateLive(base(longMarket, 100.3, { bid: 100.0, ask: 100.7 })); // 0.7 spread on a 2.7 risk = 26%
  assert.equal(wide.state, "NEAR");
  assert.ok(wide.warnings.some((w) => /spread/i.test(w)));
  const tight = evaluateLive(base(longMarket, 100.3, { bid: 100.28, ask: 100.32 }));
  assert.equal(tight.warnings.length, 0);
  assert.ok(tight.spreadShare !== null && tight.spreadShare < 0.05);
});

test("short mirror: WAIT / NEAR / TRIGGERED / TARGET", () => {
  assert.equal(evaluateLive(base(shortLimit, 98)).state, "WAIT");
  assert.equal(evaluateLive(base(shortLimit, 98)).entryDistAtr, 1);
  assert.equal(evaluateLive(base(shortLimit, 99.5)).state, "NEAR");
  assert.equal(evaluateLive(base(shortLimit, 100.5, { formingHigh: 100.6 })).state, "TRIGGERED");
  assert.equal(evaluateLive(base(shortLimit, 96.9, { formingHigh: 100.2, formingLow: 96.8 })).state, "TARGET");
});

test("missing optional inputs never break it", () => {
  const c = evaluateLive({ plan: longLimit, atr: 0, asOfSec: T0, intervalSec: 0, nowSec: T0 + 5, price: 101 });
  assert.equal(c.state, "WAIT");
  assert.equal(c.entryDistAtr, 0);
  assert.equal(c.barsOld, 0);
  assert.equal(c.spreadShare, null);
});

test("tones: ready/running are good, waiting is info, a reached target is a warning, the rest are bad", () => {
  assert.deepEqual((["NEAR", "RUNNING", "WAIT", "TRIGGERED", "TARGET", "MISSED", "INVALID", "EXPIRED"] as const).map(liveTone),
    ["good", "good", "info", "info", "warn", "bad", "bad", "bad"]);
});
