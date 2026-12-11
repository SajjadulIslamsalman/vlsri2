import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRealSentiment } from "../../src/services/sentimentReal.ts";

const mk = (n: number, drift: number) => Array.from({ length: n }, (_, i) => { const c = 2000 + i * drift + Math.sin(i / 5) * 3; return { time: 1_700_000_000 + i * 3600, open: c - 0.3, high: c + 2, low: c - 2, close: c }; });
const ohlc = (candles: any[]) => ({ candles, intervalSec: 3600, tf: "1h", meta: { source: "yahoo", symbol: "x", proxy: false, stale: false, lastClosedTime: candles[candles.length - 1].time } } as any);
const now = (1_700_000_000 + 400 * 3600) * 1000;

test("real sentiment from candles: bullish trend gives positive angle, no retail figure", () => {
  const r = buildRealSentiment(ohlc(mk(300, 1.5)), [], now)!;
  assert.ok(r);
  assert.equal(r.gauges.retailPct, null);
  assert.ok(r.gauges.pathAngle > 0);
  assert.ok(r.gauges.volPct >= 0 && r.gauges.volPct <= 100);
  assert.match(r.data.institutionalAction, /STRUCTURE/);
  assert.ok(r.data.fearAndGreedIndex > 50);
  assert.match(r.data.institutionsOutlook, /No high-impact event/);
});

test("downtrend gives a negative angle; events are mapped from the real calendar", () => {
  const ev = { title: "CPI", currency: "USD", impact: "High" as const, timeMs: now + 45 * 60_000, time: "2026-10-22T12:30:00.000Z", forecast: "0.3%", previous: "0.2%" };
  const r = buildRealSentiment(ohlc(mk(300, -1.5)), [ev], now)!;
  assert.ok(r.gauges.pathAngle < 0);
  assert.equal(r.data.redFolderEvents.length, 1);
  assert.equal(r.data.redFolderEvents[0].countdownSeconds, 2700);
  assert.match(r.data.institutionsOutlook, /CPI/);
});

test("too little data returns null instead of a made-up sentiment", () => {
  assert.equal(buildRealSentiment(ohlc(mk(10, 1)), [], now), null);
});
