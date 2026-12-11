import { test } from "node:test";
import assert from "node:assert/strict";
import { buildGrounding, checkReply, groundedSystemPrompt } from "../../src/server/chatGrounding.ts";
import { PriceBook } from "../../src/server/priceBook.ts";

const candles = Array.from({ length: 120 }, (_, i) => { const c = 2000 + Math.sin(i / 8) * 10 + i * 0.1; return { time: 1_700_000_000 + i * 3600, open: c, high: c + 2, low: c - 2, close: c + 0.5 }; });
const ohlc = async (_a: string, tf: string) => ({ candles, intervalSec: 3600, tf } as any);
const now = () => (1_700_000_000 + 130 * 3600) * 1000;

test("grounding gathers real data and survives a failing source", async () => {
  const book = new PriceBook();
  book.update({ asset: "XAUUSD", price: 2043.12, asOfMs: now(), source: "yahoo", symbol: "GC=F", proxy: true }, now());
  const g = await buildGrounding("XAUUSD", {
    getOhlc: ohlc, book, now,
    getCalendar: async () => ({ events: [{ title: "CPI", currency: "USD", impact: "High", time: "t", timeMs: now() + 30 * 60_000, forecast: "0.3%", previous: "0.2%" }, { title: "BOJ", currency: "JPY", impact: "High", time: "t", timeMs: now() + 60_000, forecast: "-", previous: "-" }] }),
    getNews: async () => { throw new Error("down"); },
  });
  assert.equal(g.price, 2043.12);
  assert.equal(g.priceIsFuturesProxy, true);
  assert.deepEqual(Object.keys(g.engineReports).sort(), ["15m", "1h", "4h"]);
  assert.equal(g.highImpactEvents.length, 1);
  assert.deepEqual(g.unavailable, ["news"]);
  assert.match(groundedSystemPrompt(g), /DATA:\n\{/);
});

test("reply check flags numbers that are not in the data", async () => {
  const book = new PriceBook();
  book.update({ asset: "XAUUSD", price: 2043.12, asOfMs: now(), source: "yahoo", symbol: "GC=F", proxy: false }, now());
  const g = await buildGrounding("XAUUSD", { getOhlc: ohlc, book, now, getCalendar: async () => ({ events: [] }), getNews: async () => ({ items: [] }) });
  assert.doesNotMatch(checkReply("Price is 2043.12.", g), /not in the app's real data/);
  assert.match(checkReply("Target 2199.55 soon.", g), /2199\.55/);
});

test("all sources down still builds a grounding with the gaps listed", async () => {
  const g = await buildGrounding("BTCUSD", { getOhlc: async () => { throw new Error("x"); }, getCalendar: async () => { throw new Error("x"); }, getNews: async () => { throw new Error("x"); }, book: new PriceBook(), now });
  assert.equal(g.price, null);
  assert.equal(g.unavailable.length, 5);
});
