import { test } from "node:test";
import assert from "node:assert/strict";
import { macroRisk, spikeStats } from "../../src/services/macroRisk.ts";

const mk = (n: number, big: number[] = []) => Array.from({ length: n }, (_, i) => {
  const r = big.includes(i) ? 10 : 1;
  return { time: i * 3600, open: 100, high: 100 + r, low: 100, close: 100 };
});
const ev = (min: number, now = 0) => ({ title: "CPI", currency: "USD", impact: "High" as const, timeMs: now + min * 60_000, time: "", forecast: "0.3%", previous: "0.2%" });

test("spikeStats counts real spikes and percentile", () => {
  assert.equal(spikeStats(mk(20)), null);
  const s = spikeStats(mk(100, [50, 70]))!;
  assert.equal(s.spikeFrequencyPct, 2); // 2 spikes of ~85 counted candles
  const flat = spikeStats(mk(100))!;
  assert.equal(flat.spikeFrequencyPct, 0);
  assert.equal(flat.atrPercentile, 100);
});

test("risk score follows event proximity and volatility", () => {
  const stats = { spikeFrequencyPct: 5, atrPercentile: 80, atr: 1, sample: 100 };
  assert.equal(macroRisk([ev(30)], stats, "BULLISH", 0).score, 50 + 40);
  assert.equal(macroRisk([ev(200)], stats, null, 0).eventPoints, 30);
  assert.equal(macroRisk([ev(2000)], stats, null, 0).eventPoints, 0);
  assert.equal(macroRisk([ev(-30)], null, null, 0).eventPoints, 25);
  const none = macroRisk([], null, null, 0);
  assert.equal(none.score, 0);
  assert.match(none.note, /No high-impact event/);
  assert.match(macroRisk([ev(30)], stats, "BEARISH", 0).note, /limit orders/);
});
