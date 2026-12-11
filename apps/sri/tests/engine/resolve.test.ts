import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveTrade } from "../../src/engine/index.ts";
import type { Candle, ResolvablePlan } from "../../src/engine/index.ts";
import { mulberry32, ohlc, randomWalk } from "./helpers.ts";

// long plan used throughout: entry 100, stop 98 (risk 2), TPs 102 / 104 / 106
const longLimit: ResolvablePlan = { direction: "BULL", orderType: "LIMIT", entry: 100, stopLoss: 98, takeProfits: [102, 104, 106] };
const longMarket: ResolvablePlan = { ...longLimit, orderType: "MARKET" };
const shortLimit: ResolvablePlan = { direction: "BEAR", orderType: "LIMIT", entry: 100, stopLoss: 102, takeProfits: [98, 96, 94] };

const c = (rows: number[][]) => ohlc(rows);

test("LIMIT long: waits, fills on touch, then hits TP1", () => {
  const candles = c([
    [105, 106, 103, 104], // far above entry: still pending
    [104, 105, 101, 102], // does not touch 100
    [102, 103, 99.5, 101], // touches 100 => fill (adverse side only on this candle)
    [101, 103, 100.5, 102.5], // reaches 102 => WIN
  ]);
  const r = resolveTrade(longLimit, candles);
  assert.equal(r.status, "WIN");
  assert.equal(r.filledIndex, 2);
  assert.equal(r.endIndex, 3);
  assert.equal(r.exitPrice, 102);
  assert.equal(r.r, 1);
  assert.equal(r.ambiguous, false);
  assert.ok(r.maeR <= -0.25 && r.maeR >= -0.26, `mae ${r.maeR}`); // low 99.5 => -0.25R
});

test("target touched on the FILL candle does not count (order inside the bar is unknown)", () => {
  const candles = c([
    [105, 107, 99.5, 101], // touches the entry AND reaches 102 inside one candle, closes at 101
    [101, 101.5, 100.5, 101], // trade is still running afterwards
  ]);
  const r = resolveTrade(longLimit, candles);
  assert.equal(r.status, "OPEN", "must not be a WIN on the fill candle");
  assert.equal(r.filledIndex, 0);
  assert.equal(r.mfeR, 0.75, "favourable excursion is measured from the candle AFTER the fill: (101.5-100)/2");
  assert.equal(r.maeR, -0.25, "adverse excursion of the fill candle does count: (99.5-100)/2");
});

test("stop touched on the fill candle is a LOSS", () => {
  const candles = c([[102, 103, 97.5, 99]]);
  const r = resolveTrade(longLimit, candles);
  assert.equal(r.status, "LOSS");
  assert.equal(r.r, -1);
  assert.equal(r.filledIndex, 0);
});

test("both stop and target inside one candle => LOSS and flagged ambiguous", () => {
  const candles = c([
    [101, 101.5, 100, 101], // fill
    [101, 103, 97, 100], // touches 102 and 98
  ]);
  const r = resolveTrade(longLimit, candles);
  assert.equal(r.status, "LOSS");
  assert.equal(r.ambiguous, true);
  assert.equal(r.endIndex, 1);
});

test("gap through the stop exits at the (worse) open, gap through the target exits at the target", () => {
  const down = resolveTrade(longMarket, c([[100, 101, 99.5, 100.5], [96, 97, 95, 96]]));
  assert.equal(down.status, "LOSS");
  assert.equal(down.exitPrice, 96);
  assert.equal(down.r, -2, "(96-100)/2");

  const up = resolveTrade(longMarket, c([[100, 101, 99.5, 100.5], [105, 106, 104, 105]]));
  assert.equal(up.status, "WIN");
  assert.equal(up.exitPrice, 102, "no free extra profit from the gap");
  assert.equal(up.r, 1);
});

test("MARKET entry is live from the first candle, which may already decide the trade", () => {
  assert.equal(resolveTrade(longMarket, c([[100, 103, 99.9, 102.5]])).status, "WIN");
  assert.equal(resolveTrade(longMarket, c([[100, 100.5, 97.9, 98.2]])).status, "LOSS");
  const open = resolveTrade(longMarket, c([[100, 101, 99.5, 100.5]]));
  assert.equal(open.status, "OPEN");
  assert.equal(open.filledIndex, 0);
});

test("pending limit: stays PENDING (even with targets behind price) and expires after maxWaitBars", () => {
  // price trades above TP1 (102) the whole time: a pullback limit at 100 simply keeps waiting
  const away = c([
    [105, 106, 104, 105],
    [105, 106, 104, 105],
  ]);
  const waiting = resolveTrade(longLimit, away);
  assert.equal(waiting.status, "PENDING");
  assert.equal(waiting.endIndex, null);
  const expired = resolveTrade(longLimit, away, { maxWaitBars: 1 });
  assert.equal(expired.status, "NOT_FILLED");
  assert.equal(expired.endIndex, 1);
  assert.match(expired.reason, /not filled within 1/);
  // the wait window is counted from `start`
  const late = resolveTrade(longLimit, [...away, ...away], { start: 2, maxWaitBars: 1 });
  assert.equal(late.status, "NOT_FILLED");
  assert.equal(late.endIndex, 3);
});

test("fill candle that CLOSES beyond the target proves the target was reached after the fill", () => {
  const closesAbove = resolveTrade(longLimit, c([[104, 105, 99.5, 103]]));
  assert.equal(closesAbove.status, "WIN");
  assert.equal(closesAbove.r, 1);
  // ...unless the same candle also touched the stop
  const both = resolveTrade(longLimit, c([[104, 105, 97.5, 103]]));
  assert.equal(both.status, "LOSS");
  assert.equal(both.ambiguous, true);
  // mirrored for shorts
  const short = resolveTrade(shortLimit, c([[96, 100.5, 95.5, 97]])); // rises to 100 (fill), closes at 97 <= TP1 98
  assert.equal(short.status, "WIN");
});

test("target selection: TP2 and TP3 decide the win; R equals the plan's multiple", () => {
  const candles = c([
    [100, 101, 99.5, 100.5],
    [100.5, 102.5, 100, 102], // TP1 only
    [102, 104.5, 101.5, 104], // TP2
    [104, 106.5, 103.5, 106], // TP3
  ]);
  assert.deepEqual(
    [1, 2, 3].map((t) => resolveTrade(longMarket, candles, { target: t as 1 | 2 | 3 }).r),
    [1, 2, 3],
  );
  assert.deepEqual(
    [1, 2, 3].map((t) => resolveTrade(longMarket, candles, { target: t as 1 | 2 | 3 }).endIndex),
    [1, 2, 3],
  );
});

test("maxHoldBars closes the trade at that candle's close (mark-to-market R)", () => {
  const candles = c([
    [100, 101, 99.5, 100.5],
    [100.5, 101, 100, 101], // 2nd candle: close 101 => +0.5R
    [101, 101.5, 100.5, 101],
  ]);
  const r = resolveTrade(longMarket, candles, { maxHoldBars: 2 });
  assert.equal(r.status, "TIMEOUT");
  assert.equal(r.endIndex, 1);
  assert.equal(r.r, 0.5);
});

test("short plans mirror long plans", () => {
  const candles = c([
    [98, 99, 97, 98], // far below the entry: pending
    [98, 100.2, 97.5, 99], // touches 100 => fill
    [99, 99.5, 97.5, 98], // reaches 98 => WIN
  ]);
  const r = resolveTrade(shortLimit, candles);
  assert.equal(r.status, "WIN");
  assert.equal(r.r, 1);
  assert.equal(r.filledIndex, 1);
  const stop = resolveTrade({ ...shortLimit, orderType: "MARKET" }, c([[100, 102.5, 99.5, 102]]));
  assert.equal(stop.status, "LOSS");
  assert.equal(stop.r, -1);
});

test("inconsistent plans are reported INVALID instead of producing nonsense", () => {
  assert.equal(resolveTrade({ ...longLimit, stopLoss: 101 }, c([[1, 2, 1, 2]])).status, "INVALID");
  assert.equal(resolveTrade({ ...longLimit, takeProfits: [99, 98, 97] }, c([[1, 2, 1, 2]])).status, "INVALID");
  assert.equal(resolveTrade({ ...longLimit, entry: Number.NaN }, c([[1, 2, 1, 2]])).status, "INVALID");
  assert.equal(resolveTrade(longLimit, []).status, "PENDING");
  assert.equal(resolveTrade(longMarket, []).status, "PENDING");
});

test("start offset resolves against the tail without copying; indexes stay absolute", () => {
  const candles = c([
    [90, 91, 89, 90], // history (ignored)
    [90, 91, 89, 90],
    [101, 101.5, 100, 101], // fill
    [101, 103, 100.5, 102.5], // win
  ]);
  const r = resolveTrade(longLimit, candles, { start: 2 });
  assert.equal(r.status, "WIN");
  assert.equal(r.filledIndex, 2);
  assert.equal(r.endIndex, 3);
});

// ── properties ────────────────────────────────────────────────────────────

function randomPlan(rng: () => number, px: number, atr: number): ResolvablePlan {
  const long = rng() < 0.5;
  const risk = atr * (0.5 + rng() * 2);
  const entry = px + (rng() - 0.5) * atr * 3;
  const rr = [1, 2, 3];
  return long
    ? { direction: "BULL", orderType: rng() < 0.5 ? "LIMIT" : "MARKET", entry, stopLoss: entry - risk, takeProfits: rr.map((m) => entry + m * risk) }
    : { direction: "BEAR", orderType: rng() < 0.5 ? "LIMIT" : "MARKET", entry, stopLoss: entry + risk, takeProfits: rr.map((m) => entry - m * risk) };
}

const mirror = (candle: Candle, C: number): Candle => ({ time: candle.time, open: C - candle.open, high: C - candle.low, low: C - candle.high, close: C - candle.close });

test("property: outcomes are internally consistent on random data", () => {
  const rng = mulberry32(77);
  let wins = 0;
  let losses = 0;
  for (let i = 0; i < 400; i++) {
    const candles = randomWalk(2000 + i, 80, { vol: 5 });
    const plan = randomPlan(rng, candles[0].close, 8);
    const target = (1 + Math.floor(rng() * 3)) as 1 | 2 | 3;
    const r = resolveTrade(plan, candles, { target, maxWaitBars: 30 });
    const risk = Math.abs(plan.entry - plan.stopLoss);
    if (r.filledIndex !== null) {
      assert.ok(r.endIndex === null || r.endIndex >= r.filledIndex);
      if (plan.orderType === "MARKET") assert.equal(r.filledIndex, 0);
    }
    switch (r.status) {
      case "WIN":
        wins++;
        assert.ok(Math.abs(r.r! - target) < 1e-9, `win R ${r.r} != target ${target}`);
        break;
      case "LOSS":
        losses++;
        assert.ok(r.r! <= -1 + 1e-9, `loss R ${r.r}`);
        break;
      case "NOT_FILLED":
        assert.equal(r.filledIndex, null);
        assert.equal(r.r, null);
        break;
      case "PENDING":
        assert.equal(r.filledIndex, null);
        break;
      case "OPEN":
        assert.notEqual(r.filledIndex, null);
        assert.equal(r.r, null);
        break;
      default:
        assert.fail(`unexpected status ${r.status} (risk ${risk})`);
    }
    assert.ok(r.maeR <= 1e-12 && r.mfeR >= -1e-12);
  }
  assert.ok(wins > 20 && losses > 20, `vacuous: wins ${wins} losses ${losses}`);
});

test("property: mirroring plan and candles gives the same status, indexes and R", () => {
  const rng = mulberry32(5);
  const C = 9000;
  for (let i = 0; i < 300; i++) {
    const candles = randomWalk(3000 + i, 70, { vol: 5 });
    const plan = randomPlan(rng, candles[0].close, 8);
    const target = (1 + Math.floor(rng() * 3)) as 1 | 2 | 3;
    const mPlan: ResolvablePlan = {
      direction: plan.direction === "BULL" ? "BEAR" : "BULL",
      orderType: plan.orderType,
      entry: C - plan.entry,
      stopLoss: C - plan.stopLoss,
      takeProfits: plan.takeProfits.map((x) => C - x),
    };
    const a = resolveTrade(plan, candles, { target, maxWaitBars: 25 });
    const b = resolveTrade(mPlan, candles.map((x) => mirror(x, C)), { target, maxWaitBars: 25 });
    assert.equal(b.status, a.status, `case ${i}`);
    assert.equal(b.filledIndex, a.filledIndex, `case ${i}: fill`);
    assert.equal(b.endIndex, a.endIndex, `case ${i}: end`);
    assert.equal(b.ambiguous, a.ambiguous, `case ${i}: ambiguity`);
    if (a.r !== null) assert.ok(Math.abs(b.r! - a.r) < 1e-9, `case ${i}: R ${b.r} vs ${a.r}`);
  }
});

test("property: no look-ahead - a prefix that already contains the exit gives the identical result", () => {
  const rng = mulberry32(123);
  let checked = 0;
  for (let i = 0; i < 300; i++) {
    const candles = randomWalk(4000 + i, 90, { vol: 5 });
    const plan = randomPlan(rng, candles[0].close, 8);
    const full = resolveTrade(plan, candles, { maxWaitBars: 30 });
    if (full.endIndex === null) continue;
    for (const cut of [full.endIndex + 1, Math.min(candles.length, full.endIndex + 7)]) {
      const part = resolveTrade(plan, candles.slice(0, cut), { maxWaitBars: 30 });
      assert.deepEqual(part, full, `case ${i} cut ${cut}`);
    }
    // strictly before the exit the trade has not ended yet
    if (full.endIndex > 0) {
      const early = resolveTrade(plan, candles.slice(0, full.endIndex), { maxWaitBars: 30 });
      assert.ok(early.endIndex === null || early.endIndex < full.endIndex, `case ${i}: ended early`);
      assert.ok(["PENDING", "OPEN"].includes(early.status) || early.endIndex !== null);
    }
    checked++;
  }
  assert.ok(checked > 150, `only ${checked} resolved trades`);
});
