import test from "node:test";
import assert from "node:assert/strict";
import { buildWatchPayload, maxWatchAgeMs, parseWatchList, watchFingerprint, MAX_WATCH, type WatchSignal } from "../../src/services/pushWatch.ts";

const NOW = Date.parse("2026-11-14T10:00:00Z");
const MIN = 60_000;
const isAsset = (x: unknown) => x === "XAUUSD" || x === "BTCUSD";

const long = (over: Record<string, unknown> = {}) => ({
  id: "sig-1", asset: "XAUUSD", timeframe: "15m", entryPrice: 100, stopLoss: 98, takeProfit: 104, signalAtMs: NOW - 30 * MIN, ...over,
});

test("valid long and short signals are kept", () => {
  const r = parseWatchList({ signals: [long(), long({ id: "sig-2", asset: "BTCUSD", entryPrice: 100, stopLoss: 102, takeProfit: 96 })] }, NOW, isAsset);
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.items.length, 2);
    assert.equal(r.dropped, 0);
    assert.deepEqual(r.items[0], { id: "sig-1", asset: "XAUUSD", timeframe: "15m", entryPrice: 100, stopLoss: 98, takeProfit: 104, signalAtMs: NOW - 30 * MIN });
  }
});

test("every field is checked; bad entries are dropped and counted, good ones survive", () => {
  const bad = [
    long({ id: "has space" }),                       // id with illegal characters
    long({ id: "x".repeat(129) }),                   // id too long
    long({ id: 5 }),                                 // id not a string
    long({ asset: "NOPE" }),                         // unknown asset
    long({ timeframe: "7m" }),                       // timeframe the app does not use
    long({ entryPrice: 0 }),                         // not positive
    long({ stopLoss: -1 }),
    long({ takeProfit: "104" }),                     // not a number
    long({ entryPrice: Infinity }),
    long({ stopLoss: 101, takeProfit: 104 }),        // long with the stop above the entry
    long({ takeProfit: 100 }),                       // target equals entry
    long({ signalAtMs: NOW + 10 * MIN }),            // from the future
    null, "text", 7,
  ];
  const r = parseWatchList({ signals: [...bad, long({ id: "good" })] }, NOW, isAsset);
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.deepEqual(r.items.map((x) => x.id), ["good"]);
    assert.equal(r.dropped, bad.length);
  }
});

test("a signal older than the candles the server fetches is dropped", () => {
  // 1m: 450 candles = 7.5 hours
  const tooOld = long({ id: "old", timeframe: "1m", signalAtMs: NOW - 8 * 3_600_000 });
  const fresh = long({ id: "fresh", timeframe: "1m", signalAtMs: NOW - 7 * 3_600_000 });
  const r = parseWatchList({ signals: [tooOld, fresh] }, NOW, isAsset);
  assert.equal(r.ok && r.items.map((x) => x.id).join(), "fresh");
  // never older than 30 days, whatever the timeframe
  assert.equal(maxWatchAgeMs("Daily"), 30 * 86_400_000);
  assert.equal(maxWatchAgeMs("1m"), 450 * 60_000);
  assert.equal(maxWatchAgeMs("30m"), 450 * 1800_000);
  assert.equal(maxWatchAgeMs("2h"), 30 * 86_400_000, "450 two-hour candles are 37 days: capped at the 30-day limit");
  assert.equal(maxWatchAgeMs("7m"), 0);
  assert.equal(maxWatchAgeMs("constructor"), 0);
});

test("duplicate ids keep the first one", () => {
  const r = parseWatchList({ signals: [long({ entryPrice: 100 }), long({ entryPrice: 101, stopLoss: 99, takeProfit: 105 })] }, NOW, isAsset);
  assert.equal(r.ok && r.items.length, 1);
  assert.equal(r.ok && r.items[0].entryPrice, 100);
  assert.equal(r.ok && r.dropped, 1);
});

test("a malformed body is refused; an empty list is fine (it clears the watch list)", () => {
  assert.deepEqual(parseWatchList(undefined, NOW, isAsset), { ok: false, error: "signals must be a list" });
  assert.deepEqual(parseWatchList({}, NOW, isAsset), { ok: false, error: "signals must be a list" });
  assert.deepEqual(parseWatchList({ signals: "x" }, NOW, isAsset), { ok: false, error: "signals must be a list" });
  assert.deepEqual(parseWatchList({ signals: [] }, NOW, isAsset), { ok: true, items: [], dropped: 0 });
  const many = Array.from({ length: MAX_WATCH + 1 }, (_, i) => long({ id: `s${i}` }));
  const r = parseWatchList({ signals: many }, NOW, isAsset);
  assert.equal(r.ok, false);
});

test("the phone sends only pending, not archived, still resolvable signals, newest first", () => {
  const rec = (over: Record<string, unknown> = {}) => ({
    id: "a", asset: "XAUUSD", timeframe: "15m", entryPrice: 100, stopLoss: 98, takeProfit: 104, outcome: "PENDING",
    timestamp: new Date(NOW - 60 * MIN), ...over,
  });
  const list = [
    rec({ id: "old", timestamp: new Date(NOW - 120 * MIN) }),
    rec({ id: "new", timestamp: new Date(NOW - 10 * MIN) }),
    rec({ id: "won", outcome: "WIN" }),
    rec({ id: "lost", outcome: "LOSS" }),
    rec({ id: "archived", isArchived: true }),
    rec({ id: "text-date", timestamp: new Date(NOW - 30 * MIN).toISOString() }), // restored from storage as text
    rec({ id: "bad-date", timestamp: "not a date" }),
    rec({ id: "no-levels", takeProfit: NaN }),
    rec({ id: "ancient", timeframe: "1m", timestamp: new Date(NOW - 9 * 3_600_000) }),
  ];
  const p = buildWatchPayload(list, NOW);
  assert.deepEqual(p.map((s) => s.id), ["new", "text-date", "old"]);
  assert.equal(p[1].signalAtMs, NOW - 30 * MIN);
});

test("at most MAX_WATCH signals are sent", () => {
  const list = Array.from({ length: 80 }, (_, i) => ({
    id: `s${i}`, asset: "XAUUSD", timeframe: "1h", entryPrice: 100, stopLoss: 98, takeProfit: 104, outcome: "PENDING", timestamp: new Date(NOW - (i + 1) * MIN),
  }));
  const p = buildWatchPayload(list, NOW);
  assert.equal(p.length, MAX_WATCH);
  assert.equal(p[0].id, "s0"); // newest kept
});

test("what the phone builds is accepted by the server check", () => {
  const list = [{ id: "a1", asset: "XAUUSD", timeframe: "4h", entryPrice: 2300.5, stopLoss: 2290, takeProfit: 2330, outcome: "PENDING", timestamp: new Date(NOW - 3_600_000) }];
  const payload = buildWatchPayload(list, NOW);
  const r = parseWatchList({ signals: JSON.parse(JSON.stringify(payload)) }, NOW, isAsset);
  assert.equal(r.ok && r.items.length, 1);
  assert.equal(r.ok && r.dropped, 0);
});

test("the fingerprint changes only when the watched list changes", () => {
  const a: WatchSignal = { id: "a", asset: "XAUUSD", timeframe: "15m", entryPrice: 1, stopLoss: 0.5, takeProfit: 2, signalAtMs: 1000 };
  const b: WatchSignal = { ...a, id: "b" };
  assert.equal(watchFingerprint([a, b]), watchFingerprint([{ ...a }, { ...b }]));
  assert.notEqual(watchFingerprint([a]), watchFingerprint([a, b]));
  assert.notEqual(watchFingerprint([a]), watchFingerprint([{ ...a, takeProfit: 3 }]));
  assert.equal(watchFingerprint([]), "[]");
});
