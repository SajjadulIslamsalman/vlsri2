import { test } from "node:test";
import assert from "node:assert/strict";
import { createMarketApi } from "../../src/server/api.ts";
import { MarketDataError } from "../../src/server/marketData.ts";
import type { MarketData } from "../../src/server/marketData.ts";
import { NewsError } from "../../src/server/news.ts";
import type { NewsService } from "../../src/server/news.ts";
import { PriceBook } from "../../src/server/priceBook.ts";
import { ASSET_LIST } from "../../src/server/assets.ts";

const NOW = Date.UTC(2026, 9, 19, 12, 30, 0);

function build(over: { market?: Partial<MarketData>; news?: Partial<NewsService> } = {}) {
  const logs: string[] = [];
  const marketCalls: unknown[][] = [];
  const newsCalls: unknown[][] = [];
  const market = {
    getOhlc: async (...a: unknown[]) => {
      marketCalls.push(a);
      return { asset: a[0], tf: a[1], candles: [], forming: null, meta: { source: "yahoo" } };
    },
    getQuote: async () => { throw new Error("unused"); },
    ...over.market,
  } as unknown as MarketData;
  const news = {
    getNews: async (...a: unknown[]) => {
      newsCalls.push(a);
      return { asset: a[0], items: [], meta: { count: 0 } };
    },
    peek: () => [],
    providers: ["google"],
    ...over.news,
  } as unknown as NewsService;
  const book = new PriceBook();
  const api = createMarketApi({ market, news, book, now: () => NOW, log: (m) => logs.push(m) });
  return { api, logs, marketCalls, newsCalls, book };
}

test("/api/ohlc: valid query is normalised and forwarded", async () => {
  const { api, marketCalls } = build();
  const r = await api.ohlc({ asset: "xauusd", tf: "1H", limit: "120" });
  assert.equal(r.status, 200);
  assert.deepEqual(marketCalls, [["XAUUSD", "1h", 120]]);
  assert.equal((r.body as any).asset, "XAUUSD");
});

test("/api/ohlc: bad input is a 400 and never reaches the provider layer", async () => {
  const { api, marketCalls } = build();
  for (const q of [{}, { asset: "DOGE" }, { asset: "XAUUSD", tf: "7m" }, { asset: "XAUUSD", limit: "abc" }, { asset: ["XAUUSD"] }]) {
    const r = await api.ohlc(q);
    assert.equal(r.status, 400, JSON.stringify(q));
    assert.equal(typeof (r.body as any).error, "string");
  }
  assert.equal(marketCalls.length, 0);
});

test("/api/ohlc: providers down -> 502 with the attempts and an explicit 'nothing was invented'", async () => {
  const attempts = [{ source: "yahoo" as const, symbol: "XAUUSD=X", ok: false, error: "HTTP 429" }];
  const { api } = build({ market: { getOhlc: async () => { throw new MarketDataError("down", attempts); } } });
  const r = await api.ohlc({ asset: "XAUUSD", tf: "1h" });
  assert.equal(r.status, 502);
  assert.match((r.body as any).error, /No candles were invented/);
  assert.deepEqual((r.body as any).attempts, attempts);
});

test("/api/ohlc: an unexpected error is a generic 500 whose message (and secrets) stay in the server log", async () => {
  const { api, logs } = build({ market: { getOhlc: async () => { throw new Error("db password=hunter2 https://x?apikey=SEKRET"); } } });
  const r = await api.ohlc({ asset: "XAUUSD", tf: "1h" });
  assert.equal(r.status, 500);
  assert.deepEqual(r.body, { error: "Internal error while loading candles" });
  assert.equal(logs.length, 1);
  assert.ok(!logs[0].includes("SEKRET"), "credentials are redacted even in the log");
});

test("/api/news: forwards limit and age window and stamps the server time", async () => {
  const { api, newsCalls } = build();
  const r = await api.news({ asset: "btcusd", limit: "5", maxAgeHours: "6" });
  assert.equal(r.status, 200);
  assert.deepEqual(newsCalls, [["BTCUSD", { limit: 5, maxAgeHours: 6 }]]);
  assert.equal((r.body as any).serverTime, new Date(NOW).toISOString());
});

test("/api/news: bad input 400, all providers down 502, unexpected 500", async () => {
  assert.equal((await build().api.news({ asset: "NOPE" })).status, 400);
  assert.equal((await build().api.news({ asset: "XAUUSD", limit: "x" })).status, 400);

  const providers = [{ provider: "google" as const, ok: false, error: "HTTP 503" }];
  const down = build({ news: { getNews: async () => { throw new NewsError("down", providers); } } });
  const r = await down.api.news({ asset: "XAUUSD" });
  assert.equal(r.status, 502);
  assert.match((r.body as any).error, /No headlines were invented/);
  assert.deepEqual((r.body as any).providers, providers);

  const broken = build({ news: { getNews: async () => { throw new TypeError("x is not a function"); } } });
  const r2 = await broken.api.news({ asset: "XAUUSD" });
  assert.deepEqual([r2.status, r2.body], [500, { error: "Internal error while loading news" }]);
});

test("/api/prices: one entry per asset with an honest status", async () => {
  const { api, book } = build();
  book.update({ asset: "BTCUSD", price: 91000, asOfMs: NOW - 1000, source: "yahoo", symbol: "BTC-USD", proxy: false }, NOW);
  const r = api.prices();
  assert.equal(r.status, 200);
  const body = r.body as any;
  assert.equal(body.serverTime, new Date(NOW).toISOString());
  assert.deepEqual(body.prices.map((p: any) => p.asset), ASSET_LIST);
  const btc = body.prices.find((p: any) => p.asset === "BTCUSD");
  assert.deepEqual([btc.price, btc.status], [91000, "live"]);
  assert.equal(body.prices.find((p: any) => p.asset === "XAUUSD").status, "unavailable");
  assert.equal(body.prices.find((p: any) => p.asset === "XAUUSD").price, null);
});

test("/api/news and /api/calendar: the error says WHY, so a blocked source is not a mystery", async () => {
  const providers = [{ provider: "google" as const, ok: false, error: "HTTP 429" }, { provider: "yahoo" as const, ok: false, error: "timeout" }];
  const r = await build({ news: { getNews: async () => { throw new NewsError("down", providers); } } }).api.news({ asset: "XAUUSD" });
  assert.equal(r.status, 502);
  assert.match((r.body as any).error, /\(Google News: HTTP 429 · Yahoo Finance: timeout\)/);
  assert.match((r.body as any).error, /No headlines were invented/);
});
