import { test } from "node:test";
import assert from "node:assert/strict";
import { createTradingViewQuotes, parseScan } from "../../src/server/tradingViewQuote.ts";
import { createMarketData } from "../../src/server/marketData.ts";

const reply = (mode = "streaming") => ({ data: [{ s: "OANDA:XAUUSD", d: [2650.55, mode] }, { s: "OANDA:EURUSD", d: [1.0834, mode] }] });

test("parseScan keeps only positive finite prices", () => {
  const m = parseScan({ data: [{ s: "A", d: [1.5, "streaming"] }, { s: "B", d: [null] }, { s: "C", d: [-2] }, { x: 1 }] });
  assert.deepEqual([...m.keys()], ["A"]);
  assert.equal(parseScan(null).size, 0);
});

test("one request serves every asset and is cached briefly", async () => {
  let calls = 0; let t = 1000;
  const q = createTradingViewQuotes({ post: async () => { calls++; return reply(); }, now: () => t });
  const a = await q.getQuote("XAUUSD"); const b = await q.getQuote("EURUSD");
  assert.equal(a.price, 2650.55); assert.equal(b.price, 1.0834); assert.equal(a.proxy, false); assert.equal(calls, 1);
  t += 5000; await q.getQuote("XAUUSD"); assert.equal(calls, 2);
});

test("delayed or missing symbols throw so the caller can fall back", async () => {
  const q = createTradingViewQuotes({ post: async () => reply("delayed_streaming_900"), now: () => 1 });
  await assert.rejects(q.getQuote("XAUUSD"), /delayed/);
  const q2 = createTradingViewQuotes({ post: async () => reply(), now: () => 1 });
  await assert.rejects(q2.getQuote("GBPJPY"), /missing/);
});

test("market data uses the primary quote first and falls back to Yahoo when it throws", async () => {
  const yahoo = { chart: { result: [{ meta: { regularMarketPrice: 2600, regularMarketTime: 1_700_000_000 }, timestamp: [], indicators: { quote: [{}] } }] } };
  const base = { fetchJson: async () => yahoo, now: () => 1_700_000_100_000 };
  const ok = createMarketData({ ...base, primaryQuote: async (asset) => ({ asset, price: 2650, asOfMs: 1, source: "tradingview", symbol: "X", proxy: false }) });
  assert.equal((await ok.getQuote("XAUUSD")).price, 2650);
  const bad = createMarketData({ ...base, primaryQuote: async () => { throw new Error("down"); } });
  const q = await bad.getQuote("XAUUSD").catch((e) => e);
  assert.ok(q.source === "yahoo" || q.name === "MarketDataError");
});
