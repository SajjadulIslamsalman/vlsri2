import { test } from "node:test";
import assert from "node:assert/strict";
import { createPriceFeed } from "../../src/server/priceFeed.ts";
import { PriceBook } from "../../src/server/priceBook.ts";
import { ASSET_LIST } from "../../src/server/assets.ts";
import type { Quote } from "../../src/server/marketData.ts";
import type { AssetSymbol } from "../../src/types.ts";
import { fakeClock, tick } from "./helpers.ts";

const NOW = Date.UTC(2026, 9, 19, 12, 30, 0);
const q = (asset: AssetSymbol, price: number): Quote => ({ asset, price, asOfMs: NOW - 1000, source: "yahoo", symbol: `${asset}=X`, proxy: false });

test("a cycle stores every quote, reports the result and notifies callbacks", async () => {
  const clock = fakeClock(NOW);
  const book = new PriceBook();
  const quotes: Quote[] = [];
  const cycles: unknown[] = [];
  const feed = createPriceFeed({
    getQuote: async (a) => q(a, ASSET_LIST.indexOf(a) + 1),
    book, now: clock.now,
    onQuote: (x) => quotes.push(x),
    onCycle: (r) => cycles.push(r),
  });
  const res = await feed.syncOnce();
  assert.deepEqual(res?.updated.slice().sort(), ASSET_LIST.slice().sort());
  assert.deepEqual(res?.failed, []);
  assert.equal(quotes.length, ASSET_LIST.length);
  assert.equal(cycles.length, 1);
  for (const a of ASSET_LIST) assert.equal(book.lastPrice(a), ASSET_LIST.indexOf(a) + 1);
  assert.equal(book.status("XAUUSD", NOW), "live");
  // the book records WHEN WE FETCHED (now), separately from the market time of the price
  const s = book.snapshot("XAUUSD", NOW);
  assert.equal(s.fetchedAt, new Date(NOW).toISOString());
  assert.equal(s.asOf, new Date(NOW - 1000).toISOString());
});

test("requests run at most `concurrency` at a time", async () => {
  let inFlight = 0;
  let peak = 0;
  const feed = createPriceFeed({
    getQuote: async (a) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await tick();
      await tick();
      inFlight--;
      return q(a, 1);
    },
    book: new PriceBook(), now: () => NOW, concurrency: 3,
  });
  await feed.syncOnce();
  assert.equal(peak, 3);
});

test("a failed refresh keeps the last real price, counts the failure and logs sparingly", async () => {
  const clock = fakeClock(NOW);
  const book = new PriceBook();
  const logs: string[] = [];
  let healthy = true;
  const feed = createPriceFeed({
    getQuote: async (a) => {
      if (a === "BTCUSD" && !healthy) throw new Error("HTTP 429 https://x?token=SEKRET");
      return q(a, 100);
    },
    book, now: clock.now, assets: ["BTCUSD", "EURUSD"], log: (m) => logs.push(m),
  });
  await feed.syncOnce();
  assert.equal(book.lastPrice("BTCUSD"), 100);

  healthy = false;
  const r = await feed.syncOnce();
  assert.deepEqual(r?.failed, ["BTCUSD"]);
  assert.deepEqual(r?.updated, ["EURUSD"]);
  assert.equal(book.lastPrice("BTCUSD"), 100, "no invented replacement");
  assert.equal(book.snapshot("BTCUSD", NOW).consecutiveFailures, 1);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /BTCUSD refresh failed \(1 in a row\)/);
  assert.ok(!logs[0].includes("SEKRET"));

  for (let i = 2; i <= 19; i++) await feed.syncOnce();
  assert.equal(logs.length, 1, "failures 2..19 are silent");
  await feed.syncOnce(); // the 20th
  assert.equal(logs.length, 2);
  assert.match(logs[1], /20 in a row/);

  healthy = true;
  await feed.syncOnce();
  assert.equal(book.snapshot("BTCUSD", NOW).consecutiveFailures, 0);
  assert.match(logs[2], /BTCUSD recovered after 20 failed/);
});

test("cycles never overlap: a second call while one is running does nothing", async () => {
  let calls = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const feed = createPriceFeed({
    getQuote: async (a) => { calls++; await gate; return q(a, 1); },
    book: new PriceBook(), now: () => NOW, assets: ["BTCUSD"],
  });
  const first = feed.syncOnce();
  await tick();
  // race against a tick so a missing guard fails cleanly instead of hanging on the gate
  const second = await Promise.race([feed.syncOnce(), tick().then(() => "second cycle started" as const)]);
  assert.equal(second, null);
  assert.equal(calls, 1);
  release();
  assert.ok(await first);
  // and it can run again afterwards
  assert.ok(await feed.syncOnce());
  assert.equal(calls, 2);
});

test("a throwing callback neither fails the refresh nor stops the cycle", async () => {
  const book = new PriceBook();
  const logs: string[] = [];
  const feed = createPriceFeed({
    getQuote: async (a) => q(a, 7),
    book, now: () => NOW, assets: ["BTCUSD", "EURUSD"], log: (m) => logs.push(m),
    onQuote: () => { throw new Error("handler bug"); },
    onCycle: () => { throw new Error("cycle handler bug"); },
  });
  const r = await feed.syncOnce();
  assert.deepEqual(r?.failed, []);
  assert.equal(r?.updated.length, 2);
  assert.equal(book.snapshot("BTCUSD", NOW).consecutiveFailures, 0);
  assert.equal(book.lastPrice("EURUSD"), 7);
  assert.equal(logs.filter((l) => /onQuote handler failed/.test(l)).length, 2);
  assert.equal(logs.filter((l) => /onCycle handler failed/.test(l)).length, 1);
  assert.ok(await feed.syncOnce(), "the guard was released");
});

test("start() runs the first cycle immediately, not after one interval", async () => {
  let calls = 0;
  const feed = createPriceFeed({
    getQuote: async (a) => { calls++; return q(a, 1); },
    book: new PriceBook(), now: () => NOW, assets: ["BTCUSD"],
  });
  const stop = feed.start(3_600_000);
  await tick();
  await tick();
  stop();
  assert.equal(calls, 1);
});

test("start() runs immediately and on the interval; the returned function stops it", async () => {
  let calls = 0;
  const feed = createPriceFeed({
    getQuote: async (a) => { calls++; return q(a, 1); },
    book: new PriceBook(), now: () => NOW, assets: ["BTCUSD"],
  });
  const stop = feed.start(20);
  await new Promise((r) => setTimeout(r, 90));
  stop();
  const seen = calls;
  assert.ok(seen >= 3, `expected several cycles, got ${seen}`);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(calls, seen, "stopped");
});
