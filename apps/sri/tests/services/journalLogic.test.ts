import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveJournalRecord, rMultiple, totalR } from "../../src/services/journalLogic.ts";
import type { JournalRecord } from "../../src/types.ts";

const IV = 900;
const T0 = 1_760_000_100;                       // signal written 100 s into candle T0-100
const rec = (over: Partial<JournalRecord> = {}): JournalRecord => ({ id: "A", asset: "XAUUSD", timestamp: new Date(T0 * 1000), timeframe: "15m", strategyConfluences: "x", entryPrice: 100, stopLoss: 98, takeProfit: 104, probabilityLabel: "LOW", outcome: "PENDING", ...over });
const c = (i: number, o: number, h: number, l: number, cl: number) => ({ time: T0 - 100 + i * IV, open: o, high: h, low: l, close: cl });
const NOW = T0 + 100 * IV;

test("rMultiple: win = reward/risk, loss = -1, pending = 0, bear works, zero risk is 0", () => {
  assert.equal(rMultiple(rec({ outcome: "WIN" })), 2);
  assert.equal(rMultiple(rec({ outcome: "LOSS" })), -1);
  assert.equal(rMultiple(rec()), 0);
  assert.equal(rMultiple(rec({ entryPrice: 100, stopLoss: 102, takeProfit: 97, outcome: "WIN" })), 1.5);
  assert.equal(rMultiple(rec({ stopLoss: 100, outcome: "WIN" })), 0);
  assert.equal(totalR([rec({ outcome: "WIN" }), rec({ outcome: "LOSS" }), rec({ outcome: "LOSS" }), rec()]), 0);
});

test("the candle that was forming when the signal was written is ignored", () => {
  // candle 0 opened BEFORE the signal and would hit the TP: it must not count
  const cs = [c(0, 100, 105, 99, 104), c(1, 100, 101, 99.5, 100.5)];
  // the entry is touched by the next candle and neither level is reached yet: the trade is open
  assert.deepEqual(resolveJournalRecord(rec(), cs, IV, NOW), { kind: "OPEN" });
});

test("a later candle reaching TP after the entry is touched is a WIN", () => {
  const cs = [c(0, 100, 101, 99, 100), c(1, 100, 101, 99.5, 100.8), c(2, 100.8, 104.5, 100.5, 104.2)];
  const v = resolveJournalRecord(rec(), cs, IV, NOW);
  assert.equal(v.kind, "WIN");
});

test("stop first when one candle touches both levels (pessimistic)", () => {
  const cs = [c(0, 100, 101, 99, 100), c(1, 100, 101, 99.5, 100.2), c(2, 100.2, 104.5, 97.5, 101)];
  const v = resolveJournalRecord(rec(), cs, IV, NOW);
  assert.equal(v.kind, "LOSS");
  assert.ok(v.kind === "LOSS" && v.ambiguous);
});

test("a limit that is never touched is NOT_FILLED after the wait window", () => {
  const cs = Array.from({ length: 60 }, (_, i) => c(i + 1, 110, 111, 109, 110));
  const v = resolveJournalRecord(rec(), cs, IV, T0 + 80 * IV);
  assert.equal(v.kind, "NOT_FILLED");
});

test("candles that have not closed yet are not used", () => {
  const cs = [c(1, 100, 101, 99, 100), c(2, 100, 105, 99.5, 104.5)];
  const nowBeforeClose = cs[1].time + IV - 1;
  assert.equal(resolveJournalRecord(rec(), cs, IV, nowBeforeClose).kind, "OPEN");
  assert.equal(resolveJournalRecord(rec(), cs, IV, nowBeforeClose + 1).kind, "WIN");
});

test("bear entries", () => {
  const r = rec({ entryPrice: 100, stopLoss: 102, takeProfit: 96 });
  const cs = [c(1, 100, 100.5, 99, 99.5), c(2, 99.5, 99.8, 95.5, 96)];
  assert.equal(resolveJournalRecord(r, cs, IV, NOW).kind, "WIN");
});

test("no candles after the signal -> wait", () => {
  assert.deepEqual(resolveJournalRecord(rec(), [], IV, NOW), { kind: "WAIT" });
});
