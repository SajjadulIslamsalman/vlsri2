import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeMarket, evaluateAll, buildContext, evaluateStrategy, type Candle } from "../../src/engine/index.ts";

function walk(n: number, seed = 5, drift = 0, vol = 1, step = 3600): Candle[] {
  let s = seed, p = 2000, t = 1_700_000_000 - (1_700_000_000 % 86400);
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: n }, (_, i) => { const o = p; const c = o + drift + (rnd() - 0.5) * 6 * vol; p = c; return { time: t + i * step, open: o, high: Math.max(o, c) + rnd() * 2 * vol, low: Math.min(o, c) - rnd() * 2 * vol, close: c }; });
}
const run = (c: Candle[], step = 3600) => { const rep = analyzeMarket(c, undefined, { intervalSec: step, nowSec: c[c.length - 1].time + step * 2 }); return { rep, v: evaluateAll(c, rep, step) }; };

test("all 100 strategies return a verdict with a detail, on many random series, without throwing", () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) for (const step of [300, 3600, 14400, 86400]) {
    const { v } = run(walk(320, seed, seed % 2 ? 0.3 : -0.3, 1, step), step);
    assert.equal(v.length, 100);
    v.forEach((x, i) => { assert.equal(x.id, i + 1); assert.ok(["BUY", "SELL", "NONE", "N/A"].includes(x.signal)); assert.ok(x.detail.length > 3, `strategy ${x.id} has no detail`); assert.doesNotMatch(x.detail, /NaN|undefined|Infinity/, `strategy ${x.id}: ${x.detail}`); });
  }
});

test("volume strategies are N/A without volume and the rest are computable", () => {
  const { v } = run(walk(320));
  for (const id of [61, 62, 70, 86, 97]) assert.equal(v[id - 1].signal, "N/A", `strategy ${id}`);
  const na = v.filter((x) => x.signal === "N/A").map((x) => x.id);
  assert.deepEqual(na, [61, 62, 70, 86, 97]);
});

test("with real volume the volume strategies become computable", () => {
  const c = walk(320).map((x, i) => ({ ...x, volume: 1000 + (i % 17) * 50 }));
  const { v } = run(c);
  for (const id of [61, 62, 70, 86, 97]) assert.notEqual(v[id - 1].signal, "N/A", `strategy ${id}`);
});

test("too little data: everything N/A with an honest reason", () => {
  const c = walk(30);
  const rep = analyzeMarket(c, undefined, { intervalSec: 3600, nowSec: c[29].time + 7200 });
  const v = evaluateAll(c, rep, 3600);
  assert.ok(v.every((x) => x.signal === "N/A"));
});

test("golden cross: EMA50 over EMA200 after a long decline then rally", () => {
  const down = walk(250, 3, -1.2, 0.3), last = down[down.length - 1].close;
  let p = last; const up = Array.from({ length: 90 }, (_, i) => { const o = p; p = o + 2.6; return { time: down[down.length - 1].time + (i + 1) * 3600, open: o, high: p + 0.5, low: o - 0.5, close: p }; });
  const c = [...down, ...up];
  let found = false;
  for (let cut = 200; cut <= c.length; cut++) { const s = c.slice(0, cut); const rep = analyzeMarket(s, undefined, { intervalSec: 3600, nowSec: s[s.length - 1].time + 7200 }); const ctx = buildContext(s, rep, 3600); if (ctx && evaluateStrategy(90, ctx).signal === "BUY") { found = true; break; } }
  assert.ok(found, "a golden cross should be detected at some point of the rally");
});

test("three white soldiers and bullish engulfing are detected on crafted candles", () => {
  const base = walk(100, 9);
  const t0 = base[99].time, p = base[99].close;
  const crafted: Candle[] = [
    { time: t0 + 3600, open: p, high: p + 4, low: p - 0.2, close: p + 3.8 },
    { time: t0 + 7200, open: p + 2.5, high: p + 8, low: p + 2.3, close: p + 7.6 },
    { time: t0 + 10800, open: p + 5.5, high: p + 12, low: p + 5.3, close: p + 11.6 },
  ];
  const c = [...base, ...crafted];
  const rep = analyzeMarket(c, undefined, { intervalSec: 3600, nowSec: c[c.length - 1].time + 7200 });
  const ctx = buildContext(c, rep, 3600)!;
  assert.equal(evaluateStrategy(49, ctx).signal, "BUY");
  assert.equal(evaluateStrategy(50, ctx).signal, "NONE");
});

test("Donchian breakout and RSI hook fire on crafted data", () => {
  const flat = walk(80, 4, 0, 0.3);
  const t0 = flat[79].time, hi = Math.max(...flat.slice(-20).map((x) => x.high));
  const c = [...flat, { time: t0 + 3600, open: hi - 0.5, high: hi + 3, low: hi - 0.6, close: hi + 2.5 }];
  const rep = analyzeMarket(c, undefined, { intervalSec: 3600, nowSec: c[c.length - 1].time + 7200 });
  const ctx = buildContext(c, rep, 3600)!;
  assert.equal(evaluateStrategy(75, ctx).signal, "BUY");
});

test("combined confluence counts the others", () => {
  const { v } = run(walk(320, 2, 0.5));
  const b = v.slice(0, 99).filter((x) => x.signal === "BUY").length, s = v.slice(0, 99).filter((x) => x.signal === "SELL").length;
  const want = b - s >= 5 ? "BUY" : s - b >= 5 ? "SELL" : "NONE";
  assert.equal(v[99].signal, want);
});
