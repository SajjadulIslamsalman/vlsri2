import { test } from "node:test";
import assert from "node:assert/strict";
import { createBinanceStream, nextBackoff, parseBookTicker, streamUrl } from "../../src/server/binanceStream.ts";
import { PriceBook } from "../../src/server/priceBook.ts";

const frame = (s: string, b: string, a: string) => JSON.stringify({ stream: `${s.toLowerCase()}@bookTicker`, data: { u: 1, s, b, B: "1", a, A: "1" } });

test("bookTicker frame becomes a quote with real bid/ask", () => {
  const q = parseBookTicker(frame("BTCUSDT", "100000.10", "100000.30"), 5000);
  assert.ok(q);
  assert.equal(q.asset, "BTCUSD");
  assert.equal(q.bid, 100000.1);
  assert.equal(q.ask, 100000.3);
  assert.equal(q.price, 100000.2);
  assert.equal(q.source, "binance");
});

test("bad frames are rejected", () => {
  assert.equal(parseBookTicker("nope", 1), null);
  assert.equal(parseBookTicker(frame("DOGEUSDT", "1", "2"), 1), null);
  assert.equal(parseBookTicker(frame("BTCUSDT", "0", "2"), 1), null);
  assert.equal(parseBookTicker(frame("BTCUSDT", "5", "4"), 1), null);
  assert.equal(parseBookTicker(frame("BTCUSDT", "x", "4"), 1), null);
});

test("stream url lists all three pairs", () => {
  const u = streamUrl("wss://x.test/");
  assert.match(u, /^wss:\/\/x\.test\/stream\?streams=btcusdt@bookTicker\/ethusdt@bookTicker\/solusdt@bookTicker$/);
});

class FakeSock {
  h: Record<string, Array<(...a: any[]) => void>> = {};
  on(ev: string, fn: (...a: any[]) => void) { (this.h[ev] ||= []).push(fn); return this; }
  emit(ev: string, ...a: any[]) { (this.h[ev] || []).forEach((f) => f(...a)); }
  close() { this.emit("close"); }
}

test("throttles, reconnects with backoff, and stops", () => {
  const socks: FakeSock[] = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  let t = 1000;
  const got: number[] = [];
  const s = createBinanceStream({
    connect: () => { const k = new FakeSock(); socks.push(k); return k; },
    onQuote: (q) => got.push(q.price),
    now: () => t,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return 0; },
  });
  s.start();
  socks[0].emit("open");
  socks[0].emit("message", frame("ETHUSDT", "10", "12"));
  t += 100;
  socks[0].emit("message", frame("ETHUSDT", "20", "22")); // inside 250 ms -> dropped
  t += 300;
  socks[0].emit("message", Buffer.from(frame("ETHUSDT", "30", "32")));
  assert.deepEqual(got, [11, 31]);
  socks[0].emit("close");
  socks[0].emit("close"); // double close must schedule only one retry
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 1000);
  timers[0].fn();
  assert.equal(socks.length, 2);
  s.stop();
  timers.length = 0;
  socks[1].emit("close");
  assert.equal(timers.length, 0);
  assert.equal(nextBackoff(10), 30000);
});

test("PriceBook uses real bid/ask and ignores a slower poll while the stream is fresh", () => {
  const b = new PriceBook();
  const q = parseBookTicker(frame("BTCUSDT", "100", "102"), 10_000)!;
  b.update(q, 10_000);
  b.update({ asset: "BTCUSD", price: 90, asOfMs: 5_000, source: "yahoo", symbol: "BTC-USD", proxy: false }, 15_000);
  const t = b.tick("BTCUSD", 15_000)!;
  assert.equal(t.price, 101);
  assert.equal(t.spreadAssumed, false);
  assert.equal(t.spread, 2);
  assert.equal(t.source, "binance");
  // stream silent for > 20 s: the poll takes over, with an assumed spread again
  b.update({ asset: "BTCUSD", price: 95, asOfMs: 40_000, source: "yahoo", symbol: "BTC-USD", proxy: false }, 40_000);
  const t2 = b.tick("BTCUSD", 40_000)!;
  assert.equal(t2.price, 95);
  assert.equal(t2.spreadAssumed, true);
});
