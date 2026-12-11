import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_OPTIONS,
  atr,
  buildSrZones,
  detectFvgs,
  detectOrderBlocks,
  detectStructure,
  findSwings,
} from "../../src/engine/index.ts";
import type { Swing } from "../../src/engine/index.ts";
import { flat, ohlc, randomWalk } from "./helpers.ts";

const constant = (n: number, v: number) => Array.from({ length: n }, () => v);

// ── fair value gaps ───────────────────────────────────────────────────────

const bullGapRows = [
  [9.5, 10, 9, 10], // a  : high 10
  [10, 14, 9.8, 13.8], // m  : impulse candle
  [13.8, 15, 12, 14.5], // c  : low 12 > 10  => gap [10, 12]
  [14.5, 14.8, 11, 11.5], // dips into the gap (touch) but closes above its bottom
  [11.5, 11.6, 9, 9.5], // closes below the gap bottom => invalidated
];

test("bullish FVG: bounds, anchor, known-from index and mitigation tracking", () => {
  const c = ohlc(bullGapRows);
  const only3 = detectFvgs(c.slice(0, 3), constant(3, 1), 0.1);
  assert.equal(only3.length, 1);
  const z = only3[0];
  assert.deepEqual(
    { kind: z.kind, dir: z.direction, top: z.top, bottom: z.bottom, anchor: z.anchor, index: z.index, origin: z.originIndex },
    { kind: "FVG", dir: "BULL", top: 12, bottom: 10, anchor: 9.8, index: 2, origin: 1 },
  );
  assert.equal(z.touchedIndex, undefined);
  assert.equal(z.broken, false);

  const touched = detectFvgs(c.slice(0, 4), constant(4, 1), 0.1)[0];
  assert.equal(touched.touchedIndex, 3);
  assert.equal(touched.broken, false);

  const broken = detectFvgs(c, constant(5, 1), 0.1)[0];
  assert.equal(broken.touchedIndex, 3);
  assert.equal(broken.broken, true);
});

test("bearish FVG mirrors the bullish one", () => {
  const rows = [
    [19.5, 20, 18, 18.5], // a : low 18
    [18.2, 18.2, 14, 14.2], // m : impulse candle down
    [14.2, 16, 13, 13.5], // c : high 16 < 18 => gap [16, 18]
  ];
  const z = detectFvgs(ohlc(rows), constant(3, 1), 0.1)[0];
  assert.deepEqual(
    { dir: z.direction, top: z.top, bottom: z.bottom, anchor: z.anchor },
    { dir: "BEAR", top: 18, bottom: 16, anchor: 18.2 },
  );
});

test("FVG: tiny gaps (below fvgMinAtr x ATR) and unavailable ATR are ignored", () => {
  const rows = [
    [9.5, 10, 9, 10],
    [10, 14, 9.8, 13.8],
    [13.8, 15, 10.05, 14.5], // gap of 0.05
  ];
  assert.equal(detectFvgs(ohlc(rows), constant(3, 1), 0.1).length, 0);
  assert.equal(detectFvgs(ohlc(rows), constant(3, 0.1), 0.1).length, 1, "0.05 >= 0.1 x 0.1");
  assert.equal(detectFvgs(ohlc(bullGapRows), constant(5, Number.NaN), 0.1).length, 0);
});

// ── order blocks ──────────────────────────────────────────────────────────

const obRows = [
  [100, 101, 99, 100],
  [100, 110, 100, 108], // swing high 110 @1
  [108, 109, 100, 101],
  [101, 102, 95, 96], // bearish
  [96, 97, 94, 95], // bearish, lowest low (launch extreme) @4
  [95, 100, 95, 99],
  [99, 106, 98, 105],
  [105, 115, 104, 114], // close 114 > 110  => BOS up @7
  [114, 115, 96, 100], // dips into the order block (touch), closes above it
  [100, 101, 92, 93], // closes below the order block's low
];

function bullObs(nCandles: number, atrValue: number, minImpulse = 1) {
  const c = ohlc(obRows).slice(0, nCandles);
  const { events } = detectStructure(c, findSwings(c, 1, 1));
  return detectOrderBlocks(c, events, constant(nCandles, atrValue), minImpulse).filter((z) => z.direction === "BULL");
}

test("bullish order block: last bearish candle before the impulse that broke structure", () => {
  const [z] = bullObs(8, 5);
  assert.ok(z);
  assert.deepEqual(
    { kind: z.kind, top: z.top, bottom: z.bottom, anchor: z.anchor, known: z.index, origin: z.originIndex },
    { kind: "OB", top: 97, bottom: 94, anchor: 94, known: 7, origin: 4 },
  );
  assert.equal(z.touchedIndex, undefined);
  assert.equal(z.broken, false);
});

test("order block candle may precede the launch low; the stop anchor is still the launch low", () => {
  const rows = [
    [100, 101, 99, 100],
    [100, 110, 100, 108], // swing high 110 @1
    [108, 109, 100, 101],
    [101, 102, 96, 97], // last BEARISH candle before the launch => the order block (@3)
    [95, 98, 94, 97], // launch extreme (lowest low 94) but a bullish candle (@4)
    [97, 100, 96, 99],
    [99, 106, 98, 105],
    [105, 115, 104, 114], // BOS up @7
  ];
  const c = ohlc(rows);
  const { events } = detectStructure(c, findSwings(c, 1, 1));
  const [z] = detectOrderBlocks(c, events, constant(8, 5), 1).filter((x) => x.direction === "BULL");
  assert.deepEqual(
    { top: z.top, bottom: z.bottom, anchor: z.anchor, origin: z.originIndex },
    { top: 102, bottom: 96, anchor: 94, origin: 3 },
  );
});

test("order block mitigation is tracked only AFTER the break candle", () => {
  assert.equal(bullObs(9, 5)[0].touchedIndex, 8);
  assert.equal(bullObs(9, 5)[0].broken, false);
  assert.equal(bullObs(10, 5)[0].broken, true);
});

test("order block needs a real impulse (>= obMinImpulseAtr x ATR)", () => {
  // impulse from the order-block candle's low (94) to the highest high before the break (115) is 21
  assert.equal(bullObs(8, 30).length, 0, "21 < 1 x ATR(30)");
  assert.equal(bullObs(8, 20).length, 1, "21 >= 1 x ATR(20)");
  assert.equal(bullObs(8, 5, 5).length, 0, "21 < 5 x ATR(5) = 25");
  assert.equal(bullObs(8, 5, 4).length, 1, "21 >= 4 x ATR(5) = 20");
});

// ── support / resistance clusters ─────────────────────────────────────────

test("SR clusters: width-bounded 1-D clustering of swing prices", () => {
  const candles = flat(constant(100, 100));
  const mk = (type: "high" | "low", price: number, index: number): Swing => ({
    index,
    time: candles[index].time,
    price,
    type,
    confirmedIndex: index + 3,
  });
  const swings = [
    mk("high", 100, 10),
    mk("low", 100.1, 20),
    mk("high", 105, 30),
    mk("low", 110, 40),
    mk("high", 110.2, 50),
    mk("high", 110.1, 60),
  ];
  const zones = buildSrZones(candles, swings, 1, 107, { ...DEFAULT_OPTIONS, zoneLookback: 100 });
  assert.equal(zones.length, 2, "a lone swing (105) is not a zone");
  const [support, resistance] = zones;
  assert.deepEqual(
    {
      d: support.direction,
      b: Number(support.bottom.toFixed(2)),
      t: Number(support.top.toFixed(2)),
      touches: support.touches,
      known: support.index,
      origin: support.originIndex,
    },
    { d: "BULL", b: 99.95, t: 100.15, touches: 2, known: 23, origin: 20 },
  );
  assert.deepEqual(
    { d: resistance.direction, b: Number(resistance.bottom.toFixed(2)), t: Number(resistance.top.toFixed(2)), touches: resistance.touches },
    { d: "BEAR", b: 109.95, t: 110.25, touches: 3 },
  );
  assert.equal(support.anchor, support.bottom);
  assert.equal(resistance.anchor, resistance.top);
});

test("SR clusters: a wide chain is cut at its largest gap, identically for a market and its mirror image", () => {
  const candles = flat(constant(100, 100));
  const mk = (price: number, index: number): Swing => ({
    index,
    time: candles[index].time,
    price,
    type: "high",
    confirmedIndex: index + 3,
  });
  const o = { ...DEFAULT_OPTIONS, zoneLookback: 100 };
  // gaps of 0.3 chain together (<= 0.35) but the 0.9-wide chain must be split in the middle
  const chain = [100, 100.3, 100.6, 100.9].map((p, i) => mk(p, 10 + i * 10));
  const zones = buildSrZones(candles, chain, 1, 200, o);
  assert.deepEqual(
    zones.map((z) => z.touches),
    [2, 2],
  );
  // an uneven chain is cut at the biggest gap, not in the middle
  const uneven = [100, 100.1, 100.2, 100.5, 100.6].map((p, i) => mk(p, 10 + i * 10));
  const parts = buildSrZones(candles, uneven, 1, 200, o);
  assert.deepEqual(
    parts.map((z) => z.touches),
    [3, 2],
  );
  // mirror image: same partition (sizes reversed)
  const mirrored = uneven.map((s, i) => mk(300 - s.price, 10 + i * 10));
  assert.deepEqual(
    buildSrZones(candles, mirrored, 1, 100, o)
      .map((z) => z.touches)
      .sort(),
    [2, 3],
  );
});

test("SR clusters ignore swings older than the lookback and need ATR", () => {
  const candles = flat(constant(100, 100));
  const mk = (price: number, index: number): Swing => ({ index, time: candles[index].time, price, type: "high", confirmedIndex: index + 3 });
  const swings = [mk(100, 5), mk(100.1, 8)];
  assert.equal(buildSrZones(candles, swings, 1, 99, { ...DEFAULT_OPTIONS, zoneLookback: 50 }).length, 0);
  assert.equal(buildSrZones(candles, swings, 1, 99, { ...DEFAULT_OPTIONS, zoneLookback: 100 }).length, 1);
  assert.equal(buildSrZones(candles, swings, 0, 99, { ...DEFAULT_OPTIONS, zoneLookback: 100 }).length, 0);
});

// ── causality of zone creation ────────────────────────────────────────────

test("FVGs and order blocks created by a prefix are identical in the full series (only flags advance)", () => {
  const strip = (z: { kind: string; direction: string; top: number; bottom: number; anchor: number; index: number; originIndex: number }) =>
    [z.kind, z.direction, z.top, z.bottom, z.anchor, z.index, z.originIndex].join("|");
  for (const seed of [31, 32, 33, 34, 35]) {
    const c = randomWalk(seed, 320, { vol: 7, drift: seed % 2 ? 0.25 : -0.25 });
    const atrFull = atr(c, 14);
    const fvgFull = detectFvgs(c, atrFull, 0.1);
    const evFull = detectStructure(c, findSwings(c, 3, 3)).events;
    const obFull = detectOrderBlocks(c, evFull, atrFull, 1);
    assert.ok(fvgFull.length > 5, "fixture should contain gaps");
    for (const k of [120, 200, 270]) {
      const p = c.slice(0, k);
      const atrP = atr(p, 14);
      const fvgP = detectFvgs(p, atrP, 0.1);
      const evP = detectStructure(p, findSwings(p, 3, 3)).events;
      const obP = detectOrderBlocks(p, evP, atrP, 1);
      assert.deepEqual(fvgP.map(strip), fvgFull.filter((z) => z.index <= k - 1).map(strip), `FVG seed ${seed} k ${k}`);
      assert.deepEqual(obP.map(strip), obFull.filter((z) => z.index <= k - 1).map(strip), `OB seed ${seed} k ${k}`);
    }
  }
});
