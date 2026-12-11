import { test } from "node:test";
import assert from "node:assert/strict";
import {
  detectStructure,
  detectSweeps,
  findSwings,
  labelSwings,
  lastSwing,
  swingBreakIndexes,
  swingPattern,
} from "../../src/engine/index.ts";
import { flat, ohlc, randomWalk } from "./helpers.ts";

// ── swings ────────────────────────────────────────────────────────────────

test("findSwings: textbook fractal pivots and their confirmation index", () => {
  const rows = [
    [10, 10, 9, 10],
    [10, 11, 10, 11],
    [11, 12, 11, 12], // swing high 12 @2
    [12, 11, 10, 11],
    [11, 10, 9, 9.5], // swing low 9 @4 (strictly below the two before it)
    [9.5, 11, 10, 11],
    [11, 13, 12, 13], // swing high 13 @6
    [13, 12, 11, 12],
    [12, 11, 10, 11],
    [11, 10, 9, 10],
  ];
  const s = findSwings(ohlc(rows), 2, 2);
  assert.deepEqual(
    s.map((x) => [x.type, x.index, x.price, x.confirmedIndex]),
    [
      ["high", 2, 12, 4],
      ["low", 4, 9, 6],
      ["high", 6, 13, 8],
    ],
  );
});

test("findSwings: a plateau of equal highs yields exactly one pivot (the first)", () => {
  const c = ohlc([
    [5, 5, 5, 5],
    [8, 8, 8, 8],
    [8, 8, 8, 8],
    [8, 8, 8, 8],
    [6, 6, 6, 6],
    [5, 5, 5, 5],
  ]);
  const highs = findSwings(c, 1, 1).filter((x) => x.type === "high");
  assert.deepEqual(
    highs.map((x) => x.index),
    [1],
  );
});

test("findSwings never reports a pivot without `right` candles after it", () => {
  const c = randomWalk(11, 200);
  for (const right of [1, 2, 3, 5]) {
    for (const s of findSwings(c, 3, right)) {
      assert.ok(s.index + right < c.length);
      assert.equal(s.confirmedIndex, s.index + right);
    }
  }
});

test("a pivot's existence does not depend on candles beyond its confirmation (no repaint)", () => {
  const c = randomWalk(3, 300, { vol: 8 });
  const full = findSwings(c, 3, 3);
  for (const k of [60, 100, 150, 199, 250]) {
    const prefix = findSwings(c.slice(0, k), 3, 3);
    const fromFull = full.filter((s) => s.confirmedIndex <= k - 1);
    assert.deepEqual(prefix, fromFull, `prefix ${k}`);
  }
});

test("labelSwings: HH/LH/EQH and HL/LL/EQL against the previous pivot of the same type", () => {
  const mk = (type: "high" | "low", price: number, index: number) => ({
    index,
    time: index,
    price,
    type,
    confirmedIndex: index + 1,
  });
  const labelled = labelSwings([
    mk("high", 10, 1),
    mk("low", 5, 2),
    mk("high", 12, 3), // HH
    mk("low", 6, 4), // HL
    mk("high", 11, 5), // LH
    mk("low", 6, 6), // EQL
    mk("high", 11, 7), // EQH
    mk("low", 4, 8), // LL
  ]);
  assert.deepEqual(
    labelled.map((s) => s.label),
    [undefined, undefined, "HH", "HL", "LH", "EQL", "EQH", "LL"],
  );
  assert.equal(swingPattern(labelled), "EQH+LL");
  assert.equal(swingPattern([]), "insufficient");
  assert.equal(lastSwing(labelled, "high")?.index, 7);
  assert.equal(lastSwing(labelled, "high", 5)?.index, 3, "respects the confirmation horizon");
});

// ── BOS / CHoCH ───────────────────────────────────────────────────────────

test("BOS / CHOCH on a hand-drawn path", () => {
  // idx:      0   1   2   3   4   5  6  7  8  9
  const path = [10, 12, 11, 13, 12, 14, 9, 8, 10, 7];
  const c = flat(path);
  const swings = findSwings(c, 1, 1);
  const { events, trend } = detectStructure(c, swings);
  assert.deepEqual(
    events.map((e) => [e.type, e.direction, e.index, e.level, e.swingIndex]),
    [
      ["BOS", "BULL", 3, 12, 1], // first break defines the trend => BOS
      ["BOS", "BULL", 5, 13, 3], // continuation
      ["CHOCH", "BEAR", 6, 12, 4], // closes under the most recent higher low => reversal
      ["BOS", "BEAR", 9, 8, 7], // continuation of the new down-trend
    ],
  );
  assert.equal(trend, -1);
});

test("a level can only be broken once and wicks alone never break structure", () => {
  // swing high 12 @1; later a wick to 13 closing at 11.5 must NOT count as a break
  const c = ohlc([
    [10, 10, 10, 10],
    [10, 12, 10, 12],
    [12, 12, 11, 11],
    [11, 13, 11, 11.5], // wick through 12, close back below
    [11.5, 11.5, 10.5, 11],
    [11, 11, 10, 10.5],
  ]);
  const { events } = detectStructure(c, findSwings(c, 1, 1));
  assert.equal(events.filter((e) => e.direction === "BULL").length, 0);
});

test("close exactly on the level is not a break (strictly beyond required)", () => {
  const c = flat([10, 12, 11, 12, 11]); // second 12 equals the swing high
  const { events } = detectStructure(c, findSwings(c, 1, 1));
  assert.equal(events.length, 0);
});

test("structure events of a prefix are a prefix of the full event list (causal, no look-ahead)", () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const c = randomWalk(seed, 320, { vol: 7, drift: seed % 2 ? 0.3 : -0.3 });
    const swingsFull = findSwings(c, 3, 3);
    const full = detectStructure(c, swingsFull).events;
    for (const k of [90, 140, 200, 260]) {
      const sw = findSwings(c.slice(0, k), 3, 3);
      const part = detectStructure(c.slice(0, k), sw).events;
      const expected = full.filter((e) => e.index <= k - 1);
      assert.deepEqual(part, expected, `seed ${seed} prefix ${k}`);
    }
  }
});

// ── liquidity sweeps ──────────────────────────────────────────────────────

test("sweep: wick beyond a swing high that closes back below is a BEAR sweep; a close beyond is a break", () => {
  const c = ohlc([
    [10, 10, 10, 10],
    [10, 20, 10, 12], // swing high 20 @1
    [12, 15, 11, 13],
    [13, 21, 12, 18], // wick to 21, close 18  => sweep of 20
    [18, 19, 16, 17],
    [17, 23, 17, 22], // close 22 > 20  => break (not a sweep)
    [22, 22, 21, 21.5],
  ]);
  const swings = findSwings(c, 1, 1);
  const breaks = swingBreakIndexes(c, swings);
  const sweeps = detectSweeps(c, swings, breaks);
  const bear = sweeps.filter((s) => s.direction === "BEAR");
  assert.equal(bear.length, 1);
  assert.deepEqual(
    { index: bear[0].index, level: bear[0].level, swingIndex: bear[0].swingIndex },
    { index: 3, level: 20, swingIndex: 1 },
  );
});

test("sweep: wick below a swing low that closes back above is a BULL sweep, reported once", () => {
  const c = ohlc([
    [20, 20, 20, 20],
    [20, 20, 10, 12], // swing low 10 @1
    [12, 14, 11, 13],
    [13, 14, 9, 12], // wick to 9, close 12 => sweep
    [12, 15, 8, 12], // wick to 8 again: the swing was already swept => no second event
    [12, 15, 11, 14],
    [14, 16, 12, 15],
  ]);
  const swings = findSwings(c, 1, 1);
  const sweeps = detectSweeps(c, swings, swingBreakIndexes(c, swings)).filter(
    (s) => s.direction === "BULL" && s.swingIndex === 1,
  );
  assert.equal(sweeps.length, 1);
  assert.equal(sweeps[0].index, 3);
  assert.equal(sweeps[0].level, 10);
});

test("one candle sweeping two swing highs yields one event at the deepest level", () => {
  const c = ohlc([
    [10, 10, 10, 10],
    [10, 20, 10, 12], // high 20 @1
    [12, 14, 11, 13],
    [13, 22, 12, 15], // (this wick is a pivot too: 22 @3, confirmed @4)
    [15, 16, 14, 15],
    [15, 17, 14, 16],
    [16, 25, 15, 17], // wick through 20 and 22, closes 17 => both swept
    [17, 18, 16, 17],
  ]);
  const swings = findSwings(c, 1, 1);
  const sweeps = detectSweeps(c, swings, swingBreakIndexes(c, swings)).filter((s) => s.index === 6);
  assert.equal(sweeps.length, 1);
  assert.equal(sweeps[0].level, 22);
  assert.equal(sweeps[0].direction, "BEAR");
});

test("sweeps of a prefix equal the sweeps of the full series up to that point", () => {
  for (const seed of [21, 22, 23, 24]) {
    const c = randomWalk(seed, 300, { vol: 7 });
    const sw = findSwings(c, 3, 3);
    const full = detectSweeps(c, sw, swingBreakIndexes(c, sw));
    for (const k of [100, 170, 240]) {
      const swp = findSwings(c.slice(0, k), 3, 3);
      const part = detectSweeps(c.slice(0, k), swp, swingBreakIndexes(c.slice(0, k), swp));
      // `failed` is a flag that may advance when later candles close through the swept level (like `broken` on zones)
      const bare = (xs: typeof part) => xs.map(({ failed: _f, ...rest }) => rest);
      assert.deepEqual(
        bare(part),
        bare(full.filter((e) => e.index <= k - 1)),
        `seed ${seed} prefix ${k}`,
      );
    }
  }
});

test("sweep: a sweep whose level is later CLOSED through is marked failed (a breakout, not a trap)", () => {
  const held = ohlc([
    [20, 20, 20, 20],
    [20, 20, 10, 12], // swing low 10 @1
    [12, 14, 11, 13],
    [13, 14, 9, 12], // wick to 9, close 12 => sweep
    [12, 15, 11, 14],
    [14, 16, 12, 15],
  ]);
  const failedRun = ohlc([
    [20, 20, 20, 20],
    [20, 20, 10, 12],
    [12, 14, 11, 13],
    [13, 14, 9, 12], // same sweep ...
    [12, 12, 7, 8], // ... but the next candle CLOSES at 8, below 10: the reclaim failed
    [8, 9, 6, 7],
  ]);
  const pick = (c: ReturnType<typeof ohlc>) => {
    const sw = findSwings(c, 1, 1);
    return detectSweeps(c, sw, swingBreakIndexes(c, sw)).filter((s) => s.direction === "BULL" && s.swingIndex === 1);
  };
  assert.equal(pick(held).length, 1);
  assert.equal(pick(held)[0].failed, false);
  assert.equal(pick(failedRun).length, 1);
  assert.equal(pick(failedRun)[0].failed, true);
});
