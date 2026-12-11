import { test } from "node:test";
import assert from "node:assert/strict";
import { createLocalApp, POLL_MS } from "../../src/data/localApp.ts";
import type { HttpRequest, HttpResponse, Transport } from "../../src/server/net.ts";
import { patternSeries, yahooPayload } from "../server/helpers.ts";

const NOW = Date.UTC(2026, 9, 19, 12, 30, 0);
const json = (body: unknown, status = 200): HttpResponse => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body), json: async () => body });
const down = (): HttpResponse => json({}, 503);
const wait = (ms = 25) => new Promise<void>((r) => setTimeout(r, ms));

const TV_ROWS = { data: [{ s: "OANDA:XAUUSD", d: [2350.5, "streaming"] }, { s: "OANDA:EURUSD", d: [1.0865, "streaming"] }] };

test("the phone serves the config switches itself: no cloud AI, no server key, no push", async () => {
  const app = createLocalApp({ transport: async () => down(), now: () => NOW });
  const r = await app.handle("/api/config");
  assert.equal(r.handled, true);
  assert.deepEqual(r.body, { cloudAi: false, vision: false, push: false });
});

test("unknown paths are reported as not handled (so the caller can use the optional server)", async () => {
  const app = createLocalApp({ transport: async () => down(), now: () => NOW });
  const r = await app.handle("/api/auth/sync");
  assert.equal(r.handled, false);
  assert.equal(r.status, 404);
  assert.equal((await app.handle("http://[bad")).handled, false);
});

test("bad queries get the same 400 the server gives, without touching the network", async () => {
  let calls = 0;
  const app = createLocalApp({ transport: async () => { calls++; return down(); }, now: () => NOW });
  const r = await app.handle("/api/ohlc?asset=NOPE&tf=1h");
  assert.equal(r.status, 400);
  assert.equal(calls, 0);
});

test("/api/ohlc returns real candles from the transport", async () => {
  const lastOpen = Math.floor(NOW / 1000 / 3600) * 3600;
  const seenUrls: string[] = [];
  const transport: Transport = async (req: HttpRequest) => {
    seenUrls.push(req.url);
    return req.url.includes("query1.finance.yahoo.com") ? json(yahooPayload(patternSeries(80, lastOpen, 3600))) : down();
  };
  const app = createLocalApp({ transport, now: () => NOW });
  const r: any = await app.handle("/api/ohlc?asset=XAUUSD&tf=1h&limit=50");
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  assert.ok(Array.isArray(r.body.candles) && r.body.candles.length > 10);
  assert.ok(seenUrls.some((u) => u.includes("yahoo")));
});

test("when every source is down the answer is an honest 502 and no candles are invented", async () => {
  const app = createLocalApp({ transport: async () => down(), now: () => NOW });
  const r: any = await app.handle("/api/ohlc?asset=XAUUSD&tf=1h&limit=50");
  assert.equal(r.status, 502);
  assert.equal(r.body.candles, undefined);
  assert.match(String(r.body.error), /No candles were invented/);
});

test("a transport that throws becomes a 502, never an exception", async () => {
  const app = createLocalApp({ transport: async () => { throw new Error("UnknownHostException"); }, now: () => NOW });
  const r = await app.handle("/api/ohlc?asset=XAUUSD&tf=1h");
  assert.equal(r.status, 502);
});

test("/api/prices before any quote: every asset is listed as unavailable, none has a price", async () => {
  const app = createLocalApp({ transport: async () => down(), now: () => NOW });
  const r: any = await app.handle("/api/prices");
  assert.equal(r.status, 200);
  const rows = Object.values(r.body.prices ?? r.body) as any[];
  assert.ok(rows.length >= 5);
  assert.ok(rows.every((p) => p.price == null || p.price === undefined));
});

test("the live feed polls TradingView once, fills the price book, and stops when told", async () => {
  let scans = 0;
  const transport: Transport = async (req) => {
    if (req.method === "POST" && req.url.includes("scanner.tradingview.com")) { scans++; return json(TV_ROWS); }
    return down();
  };
  const app = createLocalApp({ transport, now: () => NOW });
  assert.equal(app.tick("XAUUSD"), null, "no price before the first quote");
  app.startFeed(POLL_MS);
  await wait();
  const t = app.tick("XAUUSD");
  assert.ok(t, "price arrives after the first cycle");
  assert.equal(t!.price, 2350.5);
  assert.equal(t!.source, "tradingview");
  assert.equal(t!.spreadAssumed, true, "no order book here, so the spread is flagged as assumed");
  assert.equal(app.tick("EURUSD")!.price, 1.0865);
  assert.equal(scans, 1, "one request answers every asset");
  app.startFeed(POLL_MS); // starting twice must not start a second loop
  await wait();
  assert.equal(scans, 1);
  app.stopFeed();
  const prices: any = await app.handle("/api/prices");
  assert.equal(prices.body.prices.find((x: any) => x.asset === "XAUUSD").price, 2350.5);
  assert.equal(prices.body.prices.find((x: any) => x.asset === "BTCUSD").price, null, "an asset with no source stays empty, never filled in");
});

test("crypto gets real bid/ask from the Binance stream, and the stream is closed on stopFeed", async () => {
  const handlers: Record<string, Array<(...a: any[]) => void>> = {};
  let closed = 0;
  let urlSeen = "";
  const app = createLocalApp({
    transport: async () => down(),
    now: () => NOW,
    connectSocket: (url) => {
      urlSeen = url;
      const s = { on(ev: string, fn: (...a: any[]) => void) { (handlers[ev] ??= []).push(fn); return s; }, close() { closed++; } };
      return s;
    },
  });
  app.startFeed(POLL_MS);
  assert.match(urlSeen, /btcusdt@bookTicker/);
  (handlers.open ?? []).forEach((f) => f());
  (handlers.message ?? []).forEach((f) => f(JSON.stringify({ stream: "btcusdt@bookTicker", data: { s: "BTCUSDT", b: "67000.10", a: "67000.30" } })));
  const t = app.tick("BTCUSD");
  assert.ok(t);
  assert.equal(t!.bid, 67000.1);
  assert.equal(t!.ask, 67000.3);
  assert.equal(t!.spreadAssumed, false, "a real bid/ask, not an assumed spread");
  assert.equal(t!.source, "binance");
  app.stopFeed();
  assert.equal(closed, 1);
});

// ── Kronos forecasts without a server: a published JSON file ─────────────────────────────────────────────────────────
const FC_URL = "https://raw.githubusercontent.com/acme/sri/kronos-data/forecasts.json";
const fcPath = (n: number, start = 2350) => Array.from({ length: n }, (_, i) => [start + i, start + i + 1, start + i - 1, start + i + 0.5]);
const fcFile = (generatedAtMs: number) => ({
  generatedAtMs,
  forecasts: [{ asset: "XAUUSD", tf: "1h", intervalSec: 3600, asOfSec: 1_780_000_000, predLen: 4, model: "Kronos-small", paths: [fcPath(4), fcPath(4, 2351)] }],
});

test("forecasts: without a published file the answer stays 'unavailable' and nothing is requested", async () => {
  let calls = 0;
  const app = createLocalApp({ transport: async () => { calls++; return down(); }, now: () => NOW });
  const r: any = await app.handle("/api/forecast?asset=XAUUSD&tf=1h");
  assert.equal(r.status, 200);
  assert.equal(r.body.status, "unavailable");
  assert.equal(calls, 0);
});

test("forecasts: the phone downloads the published file and serves it with the age written inside it", async () => {
  const urls: string[] = [];
  const transport: Transport = async (req) => { urls.push(req.url); return req.url === FC_URL ? json(fcFile(NOW - 90 * 60_000)) : down(); };
  const app = createLocalApp({ transport, now: () => NOW, forecastUrl: FC_URL });
  const r: any = await app.handle("/api/forecast?asset=XAUUSD&tf=1h");
  assert.equal(r.status, 200);
  assert.equal(r.body.status, "ready");
  assert.equal(r.body.paths.length, 2);
  assert.equal(r.body.ageSec, 5400, "90 minutes old, as the file says, not 'just downloaded'");
  assert.equal(r.body.model, "Kronos-small");
  const other: any = await app.handle("/api/forecast?asset=XAUUSD&tf=4h");
  assert.equal(other.body.status, "unavailable");
  assert.equal(urls.filter((u) => u === FC_URL).length, 1, "one download serves every asset and timeframe");
});

test("forecasts: the file is re-checked after a few minutes, and a missing or broken file just means 'unavailable'", async () => {
  let t = NOW;
  let hits = 0;
  let serve: () => HttpResponse = () => json({}, 404);
  const transport: Transport = async (req) => { if (req.url === FC_URL) { hits++; return serve(); } return down(); };
  const app = createLocalApp({ transport, now: () => t, forecastUrl: FC_URL });

  assert.equal(((await app.handle("/api/forecast?asset=XAUUSD&tf=1h")) as any).body.status, "unavailable"); // 404: not published yet
  assert.equal(hits, 1);
  await app.handle("/api/forecast?asset=XAUUSD&tf=1h");
  assert.equal(hits, 1, "not hammered: looked at again only after a minute");

  serve = () => json(fcFile(t));
  t += 61_000;
  assert.equal(((await app.handle("/api/forecast?asset=XAUUSD&tf=1h")) as any).body.status, "ready");
  const afterReady = hits;
  await app.handle("/api/forecast?asset=XAUUSD&tf=1h");
  assert.equal(hits, afterReady, "a good file is kept for five minutes");

  serve = () => json({ forecasts: "garbage" });
  t += 6 * 60_000;
  assert.equal(((await app.handle("/api/forecast?asset=XAUUSD&tf=1h")) as any).status, 200, "garbage never turns into an error screen");
});

// ── the News Center on the phone: every impact level, this week and next ────────────────────────────────────────────
test("the phone serves the full two-week calendar (Holiday rows, next week) and still defaults to High only", async () => {
  const row = (title: string, country: string, impact: string, date: string) => ({ title, country, impact, date, forecast: "0.3%", previous: "0.2%" });
  const thisWeek = [row("CPI m/m", "USD", "High", "2026-10-21T08:30:00-04:00"), row("Bank Holiday", "JPY", "Holiday", "2026-10-22T00:00:00+09:00"), row("Minor", "EUR", "Low", "2026-10-20T04:00:00-04:00")];
  const nextWeek = [row("ECB Rate", "EUR", "High", "2026-10-29T08:15:00-04:00")];
  const transport: Transport = async (req) => (req.url.includes("nextweek") ? json(nextWeek) : req.url.includes("thisweek") ? json(thisWeek) : down());
  const app = createLocalApp({ transport, now: () => NOW });

  const high: any = await app.handle("/api/calendar");
  assert.deepEqual(high.body.events.map((e: any) => e.title), ["CPI m/m"], "the default is still High only, this week only");

  const all: any = await app.handle("/api/calendar?impact=holiday&weeks=2");
  assert.deepEqual(all.body.events.map((e: any) => e.title), ["Minor", "CPI m/m", "Bank Holiday", "ECB Rate"], "every level, both weeks, in time order");
  assert.equal(all.body.events.find((e: any) => e.title === "Bank Holiday").impact, "Holiday");

  const eur: any = await app.handle("/api/calendar?impact=holiday&weeks=2&currency=EUR");
  assert.deepEqual(eur.body.events.map((e: any) => e.title), ["Minor", "ECB Rate"]);

  const gbpjpy: any = await app.handle("/api/calendar?asset=GBPJPY&impact=holiday");
  assert.equal(gbpjpy.status, 200, "GBPJPY used to answer 'Unknown asset'");
  assert.deepEqual(gbpjpy.body.events.map((e: any) => e.title), ["Bank Holiday"]);
});
