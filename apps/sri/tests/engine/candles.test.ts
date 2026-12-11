import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TF_SECONDS,
  closedOnly,
  inferIntervalSec,
  intervalSeconds,
  isClosed,
  normalizeCandles,
  resample,
} from "../../src/engine/index.ts";
import { ohlc } from "./helpers.ts";

test("normalizeCandles sorts, de-duplicates (last wins) and drops junk", () => {
  const raw = [
    { time: 300, open: 3, high: 4, low: 2, close: 3.5 },
    { time: 100, open: 1, high: 2, low: 0.5, close: 1.5 },
    { time: 200, open: 2, high: 3, low: 1, close: 2.5 },
    { time: 200, open: 2, high: 3.2, low: 1, close: 2.9 }, // refreshed copy of the same bar
    { time: Number.NaN, open: 1, high: 1, low: 1, close: 1 },
    { time: 400, open: 0, high: 1, low: 1, close: 1 }, // non-positive price
    { time: 500, open: 5, high: 6, low: 4 }, // missing close
    null,
    undefined,
  ];
  const out = normalizeCandles(raw as never);
  assert.deepEqual(
    out.map((c) => c.time),
    [100, 200, 300],
  );
  assert.equal(out[1].high, 3.2, "later duplicate replaces earlier one");
});

test("normalizeCandles repairs inconsistent high/low and never mutates its input", () => {
  const raw = [{ time: 1, open: 10, high: 9, low: 11, close: 12 }];
  const snapshot = JSON.parse(JSON.stringify(raw));
  const out = normalizeCandles(raw);
  assert.deepEqual(raw, snapshot);
  assert.equal(out[0].high, 12);
  assert.equal(out[0].low, 9);
});

test("normalizeCandles keeps volume only when it is a finite number", () => {
  const out = normalizeCandles([
    { time: 1, open: 1, high: 2, low: 1, close: 2, volume: 10 },
    { time: 2, open: 1, high: 2, low: 1, close: 2, volume: Number.NaN },
  ]);
  assert.equal(out[0].volume, 10);
  assert.ok(!("volume" in out[1]));
});

test("isClosed / closedOnly drop only candles that are still forming", () => {
  const c = ohlc([
    [1, 2, 1, 2],
    [2, 3, 2, 3],
    [3, 4, 3, 4],
  ]);
  const t0 = c[0].time;
  assert.equal(isClosed(c[2], 3600, t0 + 3 * 3600), true, "closes exactly at the next bar's open time");
  assert.equal(isClosed(c[2], 3600, t0 + 3 * 3600 - 1), false);
  assert.equal(closedOnly(c, 3600, t0 + 2.5 * 3600).length, 2);
  assert.equal(closedOnly(c, 3600, t0 + 10 * 3600).length, 3);
  assert.equal(closedOnly(c, 3600, t0).length, 0);
});

test("resample 1h -> 4h aggregates OHLC correctly and aligns to the bucket", () => {
  const t0 = 4 * 3600 * 1000; // aligned to a 4h boundary
  const rows = [
    [10, 12, 9, 11],
    [11, 14, 10, 13],
    [13, 13.5, 8, 9],
    [9, 10, 8.5, 9.5], // bucket 1 ends
    [9.5, 11, 9, 10.5], // bucket 2 starts
    [10.5, 12, 10, 11],
  ];
  const c = ohlc(rows, t0, 3600);
  const r = resample(c, 14400);
  assert.equal(r.length, 2);
  assert.deepEqual(r[0], { time: t0, open: 10, high: 14, low: 8, close: 9.5 });
  assert.deepEqual(r[1], { time: t0 + 14400, open: 9.5, high: 12, low: 9, close: 11 });
});

test("resample honours an origin offset and sums volume", () => {
  const base = 10 * 14400; // 4h aligned
  const c = [0, 1, 2, 3, 4, 5].map((i) => ({
    time: base + 3600 * (i + 1), // starts 1h after the aligned boundary
    open: 1,
    high: 2,
    low: 0.5,
    close: 1.5,
    volume: 10,
  }));
  const r = resample(c, 14400, 3600);
  assert.equal(r[0].time, base + 3600);
  assert.equal(r[0].volume, 40);
  assert.equal(r[1].volume, 20);
});

test("interval helpers", () => {
  assert.equal(intervalSeconds("1h"), 3600);
  assert.equal(intervalSeconds("Daily"), 86400);
  assert.equal(intervalSeconds("nope"), null);
  assert.equal(intervalSeconds("toString"), null, "must not read inherited Object properties");
  assert.equal(TF_SECONDS["4h"], 14400);
  // weekend gaps do not fool the median
  const t = [0, 3600, 7200, 10800, 10800 + 3600 * 50, 10800 + 3600 * 51, 10800 + 3600 * 52];
  assert.equal(inferIntervalSec(t.map((time) => ({ time, open: 1, high: 1, low: 1, close: 1 }))), 3600);
  assert.equal(inferIntervalSec([]), 0);
});
