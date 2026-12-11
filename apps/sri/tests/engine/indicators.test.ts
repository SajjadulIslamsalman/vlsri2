import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { atr, ema, rsi, sma, trueRange } from "../../src/engine/index.ts";
import type { Candle } from "../../src/engine/index.ts";
import { flat } from "./helpers.ts";

const here = dirname(fileURLToPath(import.meta.url));
const fx = JSON.parse(readFileSync(join(here, "fixtures", "indicators.json"), "utf8")) as {
  candles: Candle[];
  sma10: (number | null)[];
  ema10: (number | null)[];
  ema21: (number | null)[];
  rsi14: (number | null)[];
  rsi5: (number | null)[];
  atr14: (number | null)[];
  atr7: (number | null)[];
};
const closes = fx.candles.map((c) => c.close);

/** Compare an engine series against a pandas reference (null = warm-up = NaN). */
function assertSeries(actual: number[], expected: (number | null)[], name: string) {
  assert.equal(actual.length, expected.length, `${name}: length`);
  for (let i = 0; i < expected.length; i++) {
    const e = expected[i];
    if (e === null) {
      assert.ok(Number.isNaN(actual[i]), `${name}[${i}] should be NaN during warm-up, got ${actual[i]}`);
    } else {
      const tol = 1e-9 * Math.max(1, Math.abs(e));
      assert.ok(Math.abs(actual[i] - e) <= tol, `${name}[${i}]: engine ${actual[i]} vs pandas ${e}`);
    }
  }
}

test("SMA matches pandas rolling mean", () => {
  assertSeries(sma(closes, 10), fx.sma10, "sma10");
});

test("EMA (SMA-seeded) matches the pandas reference", () => {
  assertSeries(ema(closes, 10), fx.ema10, "ema10");
  assertSeries(ema(closes, 21), fx.ema21, "ema21");
});

test("Wilder RSI matches the pandas reference", () => {
  assertSeries(rsi(closes, 14), fx.rsi14, "rsi14");
  assertSeries(rsi(closes, 5), fx.rsi5, "rsi5");
});

test("Wilder ATR matches the pandas reference", () => {
  assertSeries(atr(fx.candles, 14), fx.atr14, "atr14");
  assertSeries(atr(fx.candles, 7), fx.atr7, "atr7");
});

test("RSI edge cases: monotonic up = 100, monotonic down = 0, flat = 50", () => {
  const up = Array.from({ length: 30 }, (_, i) => 100 + i);
  const down = Array.from({ length: 30 }, (_, i) => 200 - i);
  const same = Array.from({ length: 30 }, () => 150);
  assert.equal(rsi(up, 14)[29], 100);
  assert.equal(rsi(down, 14)[29], 0);
  assert.equal(rsi(same, 14)[29], 50);
});

test("RSI stays within 0..100 on arbitrary data", () => {
  for (const v of rsi(closes, 14)) {
    if (!Number.isNaN(v)) assert.ok(v >= 0 && v <= 100);
  }
});

test("true range handles the first bar and gaps", () => {
  const c = [
    { time: 1, open: 10, high: 12, low: 9, close: 11 },
    { time: 2, open: 15, high: 16, low: 14, close: 15 }, // gap up: |high - prevClose| = 5 dominates
    { time: 3, open: 15, high: 15.5, low: 14.5, close: 15 },
  ];
  assert.deepEqual(trueRange(c), [3, 5, 1]);
});

test("short inputs return all-NaN arrays instead of throwing", () => {
  assert.ok(sma([1, 2], 5).every(Number.isNaN));
  assert.ok(ema([1, 2], 5).every(Number.isNaN));
  assert.ok(rsi([1, 2, 3], 14).every(Number.isNaN));
  assert.ok(atr(flat([1, 2, 3]), 14).every(Number.isNaN));
  assert.deepEqual(sma([], 3), []);
});

test("indicators are causal: appending data never changes earlier values", () => {
  const full = {
    ema: ema(closes, 21),
    rsi: rsi(closes, 14),
    atr: atr(fx.candles, 14),
  };
  for (const k of [40, 77, 120]) {
    const e = ema(closes.slice(0, k), 21);
    const r = rsi(closes.slice(0, k), 14);
    const a = atr(fx.candles.slice(0, k), 14);
    for (let i = 0; i < k; i++) {
      for (const [x, y] of [
        [e[i], full.ema[i]],
        [r[i], full.rsi[i]],
        [a[i], full.atr[i]],
      ]) {
        if (Number.isNaN(x)) assert.ok(Number.isNaN(y));
        else assert.equal(x, y);
      }
    }
  }
});
