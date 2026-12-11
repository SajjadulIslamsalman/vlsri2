import test from "node:test";
import assert from "node:assert/strict";
import { eventWarning } from "../../src/services/eventRisk.ts";
const now = Date.parse("2026-10-22T12:00:00Z");
const ev = (min: number, impact = "High") => ({ title: "CPI", currency: "USD", impact, time: "", timeMs: now + min * 60000, forecast: "", previous: "" }) as any;
test("event warnings", () => {
  assert.equal(eventWarning([ev(30)], now).level, "soon");
  assert.equal(eventWarning([ev(-10)], now).level, "just_released");
  assert.equal(eventWarning([ev(90)], now).level, "none");
  assert.equal(eventWarning([ev(-45)], now).level, "none");
  assert.equal(eventWarning([ev(10, "Medium")], now).level, "none");
  assert.equal(eventWarning([ev(50), ev(5)], now).minutes, 5);
});

import { dueEvents } from "../../src/services/eventRisk.ts";
test("dueEvents announces once, only inside the lead window", () => {
  const a = ev(10), b = ev(40), c = ev(-5);
  const first = dueEvents([a, b, c], now, new Set());
  assert.equal(first.length, 1);
  assert.equal(first[0].minutes, 10);
  assert.equal(dueEvents([a], now, new Set([first[0].id])).length, 0);
});

test("news guard: signals pause around a high-impact release, unless the trader overrides", async () => {
  const { newsBlockReason } = await import("../../src/services/eventRisk.ts");
  assert.equal(newsBlockReason({ level: "none", title: "", currency: "", minutes: 0 }, false), null);
  const soon = newsBlockReason({ level: "soon", title: "Non-Farm Payrolls", currency: "USD", minutes: 25 }, false);
  assert.match(soon!, /USD Non-Farm Payrolls\) in 25 min: signals are paused/);
  const after = newsBlockReason({ level: "just_released", title: "CPI m/m", currency: "USD", minutes: -12 }, false);
  assert.match(after!, /12 min ago/);
  assert.equal(newsBlockReason({ level: "soon", title: "x", currency: "USD", minutes: 5 }, true), null, "an explicit override always wins");
});
