import { test } from "node:test";
import assert from "node:assert/strict";
import { FEED_FRESH_MS, PriceBook, QUIET_AFTER_MS } from "../../src/server/priceBook.ts";
import { ASSET_LIST } from "../../src/server/assets.ts";
import type { Quote } from "../../src/server/marketData.ts";

const NOW = Date.UTC(2026, 9, 19, 12, 30, 0);
const quote = (over: Partial<Quote> = {}): Quote => ({
  asset: "EURUSD", price: 1.0825, asOfMs: NOW - 5_000, source: "yahoo", symbol: "EURUSD=X", proxy: false, ...over,
});

test("before any quote: unavailable, no price, no tick", () => {
  const b = new PriceBook();
  assert.equal(b.status("EURUSD", NOW), "unavailable");
  assert.equal(b.lastPrice("EURUSD"), null);
  assert.equal(b.tick("EURUSD", NOW), null);
  const s = b.snapshot("EURUSD", NOW);
  assert.deepEqual([s.price, s.asOf, s.fetchedAt, s.ageSec, s.status, s.source, s.symbol, s.proxy, s.consecutiveFailures],
    [null, null, null, null, "unavailable", null, null, false, 0]);
});

test("a fresh quote is live and reports the age of the market price", () => {
  const b = new PriceBook();
  b.update(quote(), NOW);
  const s = b.snapshot("EURUSD", NOW + 2_000);
  assert.equal(s.status, "live");
  assert.equal(s.price, 1.0825);
  assert.equal(s.ageSec, 7);
  assert.equal(s.asOf, new Date(NOW - 5_000).toISOString());
  assert.equal(s.fetchedAt, new Date(NOW).toISOString());
  assert.equal(b.lastPrice("EURUSD"), 1.0825);
});

test("quiet: the feed answers but the market has not traded for a while (weekend, holiday)", () => {
  const b = new PriceBook();
  b.update(quote({ asOfMs: NOW - QUIET_AFTER_MS - 1 }), NOW);
  assert.equal(b.status("EURUSD", NOW), "quiet");
  const edge = new PriceBook();
  edge.update(quote({ asOfMs: NOW - QUIET_AFTER_MS }), NOW);
  assert.equal(edge.status("EURUSD", NOW), "live", "exactly at the limit is still live");
});

test("stale: no successful refresh for more than FEED_FRESH_MS, even if the last price itself was recent", () => {
  const b = new PriceBook();
  b.update(quote({ asOfMs: NOW }), NOW);
  assert.equal(b.status("EURUSD", NOW + FEED_FRESH_MS), "live");
  assert.equal(b.status("EURUSD", NOW + FEED_FRESH_MS + 1), "stale");
  // stale wins over quiet
  assert.equal(b.status("EURUSD", NOW + FEED_FRESH_MS + QUIET_AFTER_MS + 10), "stale");
  // the last price is kept, never replaced by an invented one
  assert.equal(b.lastPrice("EURUSD"), 1.0825);
});

test("failures are counted per asset and reset by the next successful quote", () => {
  const b = new PriceBook();
  assert.equal(b.fail("EURUSD"), 1);
  assert.equal(b.fail("EURUSD"), 2);
  assert.equal(b.fail("BTCUSD"), 1);
  assert.equal(b.snapshot("EURUSD", NOW).consecutiveFailures, 2);
  b.update(quote(), NOW);
  assert.equal(b.snapshot("EURUSD", NOW).consecutiveFailures, 0);
  assert.equal(b.snapshot("BTCUSD", NOW).consecutiveFailures, 1);
});

test("tick: the legacy TICK shape plus honest metadata", () => {
  const b = new PriceBook();
  b.update(quote({ asset: "EURUSD", price: 1.0825 }), NOW);
  const t = b.tick("EURUSD", NOW)!;
  assert.deepEqual(t, {
    type: "TICK", asset: "EURUSD", price: 1.0825,
    bid: 1.08243, ask: 1.08257, spread: 0.00014, spreadAssumed: true,
    ts: NOW - 5_000, fetchedAt: NOW, status: "live", source: "yahoo", symbol: "EURUSD=X", proxy: false,
  });
  b.update({ asset: "XAUUSD", price: 4012.5, asOfMs: NOW - 1_000, source: "yahoo", symbol: "GC=F", proxy: true }, NOW);
  const g = b.tick("XAUUSD", NOW)!;
  assert.deepEqual([g.bid, g.ask, g.spread, g.proxy, g.symbol], [4012.325, 4012.675, 0.35, true, "GC=F"]);
  JSON.parse(JSON.stringify(g)); // serialisable
});

test("all() has one snapshot per known asset, in registry order", () => {
  const b = new PriceBook();
  b.update(quote(), NOW);
  const all = b.all(NOW);
  assert.deepEqual(all.map((s) => s.asset), ASSET_LIST);
  assert.equal(all.filter((s) => s.status === "live").length, 1);
  assert.equal(all.filter((s) => s.status === "unavailable").length, ASSET_LIST.length - 1);
});

// ── thresholds written out in plain seconds, so a changed constant cannot hide behind the imported name ───────────

test("stale after 90 s without a successful fetch; quiet after 5 minutes without a trade", () => {
  const live = new PriceBook();
  live.update(quote({ asOfMs: NOW }), NOW);
  assert.equal(live.status("EURUSD", NOW + 89_000), "live");
  assert.equal(live.status("EURUSD", NOW + 91_000), "stale");

  const recent = new PriceBook();
  recent.update(quote({ asOfMs: NOW - 299_000 }), NOW);
  assert.equal(recent.status("EURUSD", NOW), "live");
  const older = new PriceBook();
  older.update(quote({ asOfMs: NOW - 301_000 }), NOW);
  assert.equal(older.status("EURUSD", NOW), "quiet");
});

test("a market time slightly in the future (clock skew) never shows a negative age", () => {
  const b = new PriceBook();
  b.update(quote({ asOfMs: NOW + 3_000 }), NOW);
  assert.equal(b.snapshot("EURUSD", NOW).ageSec, 0);
});

test("tick: bid and ask are rounded clean of floating-point noise", () => {
  const b = new PriceBook();
  b.update({ asset: "XAUUSD", price: 4033.1, asOfMs: NOW - 1_000, source: "yahoo", symbol: "GC=F", proxy: true }, NOW);
  const t = b.tick("XAUUSD", NOW)!;
  // 4033.1 - 0.175 is 4032.9249999999997 in raw floating point
  assert.deepEqual([t.bid, t.ask], [4032.925, 4033.275]);
  assert.equal(t.spreadAssumed, true);
});
