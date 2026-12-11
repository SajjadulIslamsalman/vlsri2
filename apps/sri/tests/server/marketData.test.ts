import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FETCH_BARS,
  MarketDataError,
  SETTLE_SEC,
  createMarketData,
  normalizeTf,
  parseOhlcQuery,
  parseTwelveData,
  parseUtcDatetime,
  parseYahooChart,
  yahooPeriod,
} from "../../src/server/marketData.ts";
import { fakeClock, patternSeries, scriptedFetch, twelvePayload, yahooError, yahooPayload } from "./helpers.ts";

const NOW_MS = Date.UTC(2026, 9, 19, 12, 30, 0); // Monday 12:30 UTC
const T1200 = Date.UTC(2026, 9, 19, 12, 0, 0) / 1000; // open of the 1h candle that is forming at NOW_MS
const HOUR = 3600;

// ── parseYahooChart ──────────────────────────────────────────────────────────

test("parseYahooChart: candles, last price and market time", () => {
  const c = patternSeries(3, T1200, HOUR);
  c[1].volume = 120;
  const p = parseYahooChart(yahooPayload(c, { regularMarketPrice: 4012.5, regularMarketTime: 1_760_875_800 }));
  assert.equal(p.candles.length, 3);
  assert.deepEqual(p.candles[0], c[0]); // FX volume 0 is left out, so equal to the volume-less input
  assert.equal(p.candles[1].volume, 120);
  assert.equal(p.price, 4012.5);
  assert.equal(p.priceTime, 1_760_875_800_000);
  assert.equal(p.symbol, "XAUUSD=X");
});

test("parseYahooChart: rows with a null OHLC value are dropped (no trading), order is repaired, duplicates collapse", () => {
  const c = patternSeries(5, T1200, HOUR);
  const rows = [c[3], null, c[0], c[1], c[1]]; // out of order + duplicate + hole
  const p = parseYahooChart(yahooPayload(rows, {}, [c[3].time, c[2].time, c[0].time, c[1].time, c[1].time]));
  assert.deepEqual(p.candles.map((x) => x.time), [c[0].time, c[1].time, c[3].time]);
});

test("parseYahooChart: arrays shorter than the timestamp list only lose the missing rows", () => {
  const c = patternSeries(4, T1200, HOUR);
  const payload = yahooPayload(c) as any;
  payload.chart.result[0].indicators.quote[0].close.length = 2;
  payload.chart.result[0].indicators.quote[0].low.length = 3;
  const p = parseYahooChart(payload);
  assert.equal(p.candles.length, 2);
});

test("parseYahooChart: repairs a high/low that does not contain open and close", () => {
  const p = parseYahooChart(yahooPayload([{ time: T1200, open: 10, high: 9, low: 11, close: 12 }]));
  assert.deepEqual(p.candles[0], { time: T1200, open: 10, high: 12, low: 9, close: 12 });
});

test("parseYahooChart: a bad last price becomes null instead of leaking through", () => {
  for (const bad of [0, -5, "abc", null, NaN]) {
    const p = parseYahooChart(yahooPayload(patternSeries(2, T1200, HOUR), { regularMarketPrice: bad }));
    assert.equal(p.price, null, String(bad));
  }
  assert.equal(parseYahooChart(yahooPayload(patternSeries(2, T1200, HOUR), { regularMarketPrice: "4010.25" })).price, 4010.25);
});

test("parseYahooChart: provider errors and unknown shapes throw clear messages", () => {
  assert.throws(() => parseYahooChart(yahooError("Not Found", "No data found")), /Yahoo error: Not Found No data found/);
  assert.throws(() => parseYahooChart({ chart: { result: [], error: null } }), /no result/);
  assert.throws(() => parseYahooChart({ chart: { result: null, error: null } }), /no result/);
  assert.throws(() => parseYahooChart(null), /unexpected/);
  assert.throws(() => parseYahooChart("<html>429</html>"), /unexpected/);
  assert.throws(() => parseYahooChart({}), /unexpected/);
});

test("parseYahooChart: a result without timestamps parses to an empty series (e.g. a quote-only answer)", () => {
  const p = parseYahooChart({ chart: { result: [{ meta: { regularMarketPrice: 5, regularMarketTime: 1_760_000_000 } }], error: null } });
  assert.deepEqual(p.candles, []);
  assert.equal(p.price, 5);
});

// ── parseUtcDatetime / parseTwelveData ───────────────────────────────────────

test("parseUtcDatetime reads UTC datetimes and rejects impossible ones", () => {
  assert.equal(parseUtcDatetime("2026-10-19 12:00:00"), Date.UTC(2026, 9, 19, 12) / 1000);
  assert.equal(parseUtcDatetime("2026-10-19T12:30:15Z"), Date.UTC(2026, 9, 19, 12, 30, 15) / 1000);
  assert.equal(parseUtcDatetime("2026-10-19 12:30"), Date.UTC(2026, 9, 19, 12, 30) / 1000);
  assert.equal(parseUtcDatetime("2026-10-19"), Date.UTC(2026, 9, 19) / 1000);
  assert.equal(parseUtcDatetime("2026-10-19 12:00:00.250"), Date.UTC(2026, 9, 19, 12) / 1000);
  for (const bad of ["2026-02-31", "2026-13-01", "2026-10-19 25:00:00", "2026-10-19 12:61:00", "yesterday", "", 5, null, undefined]) {
    assert.equal(parseUtcDatetime(bad), null, String(bad));
  }
});

test("parseTwelveData: newest-first string rows become ascending numeric candles", () => {
  const c = patternSeries(4, T1200, HOUR);
  const p = parseTwelveData(twelvePayload(c));
  assert.deepEqual(p.candles.map((x) => x.time), c.map((x) => x.time));
  assert.equal(p.candles[0].open, c[0].open);
  assert.equal(p.symbol, "XAU/USD");
});

test("parseTwelveData: daily rows carry a date only", () => {
  const d0 = Date.UTC(2026, 9, 15) / 1000;
  const c = [0, 1, 2].map((i) => ({ time: d0 + i * 86400, open: 100 + i, high: 105 + i, low: 95 + i, close: 101 + i }));
  const p = parseTwelveData(twelvePayload(c, { daily: true }));
  assert.deepEqual(p.candles.map((x) => x.time), c.map((x) => x.time));
});

test("parseTwelveData: error payloads (HTTP 200 + status:error) and bad rows", () => {
  assert.throws(
    () => parseTwelveData({ code: 429, message: "You have run out of API credits for the current minute.", status: "error" }),
    /Twelve Data error 429: You have run out/,
  );
  assert.throws(() => parseTwelveData({ status: "ok", meta: {} }), /no values/);
  assert.throws(() => parseTwelveData([]), /unexpected/);
  const p = parseTwelveData({
    status: "ok",
    values: [
      { datetime: "2026-10-19 12:00:00", open: "10", high: "12", low: "9", close: "11", volume: "0" },
      { datetime: "2026-10-19 11:00:00", open: "", high: "12", low: "9", close: "11" }, // empty string is not a number
      { datetime: "not a date", open: "1", high: "2", low: "1", close: "2" },
      { datetime: "2026-10-19 10:00:00", open: "x", high: "2", low: "1", close: "2" },
      "garbage",
    ],
  });
  assert.equal(p.candles.length, 1);
  assert.equal(p.candles[0].volume, undefined);
});

// ── query validation ─────────────────────────────────────────────────────────

test("normalizeTf", () => {
  assert.equal(normalizeTf("1H"), "1h");
  assert.equal(normalizeTf("Daily"), "Daily");
  assert.equal(normalizeTf("daily"), "Daily");
  assert.equal(normalizeTf("1d"), "Daily");
  assert.equal(normalizeTf("D"), "Daily");
  assert.equal(normalizeTf("4h"), "4h");
  // "2h" and "weekly" are supported frames now (see the "+ TIME" tests at the bottom); these are not
  for (const bad of ["7m", "monthly", "", "__proto__", "constructor", 5, null, undefined, ["1h"]]) assert.equal(normalizeTf(bad), null, String(bad));
});

test("parseOhlcQuery: defaults, normalisation, clamping and rejections", () => {
  assert.deepEqual(parseOhlcQuery({ asset: "xauusd" }), { ok: true, asset: "XAUUSD", tf: "1h", limit: 300 });
  assert.deepEqual(parseOhlcQuery({ asset: " BTCUSD ", tf: "15m", limit: "120" }), { ok: true, asset: "BTCUSD", tf: "15m", limit: 120 });
  assert.deepEqual(parseOhlcQuery({ asset: "EURUSD", tf: "1D", limit: "" }), { ok: true, asset: "EURUSD", tf: "Daily", limit: 300 });
  assert.equal((parseOhlcQuery({ asset: "XAUUSD", limit: "5" }) as any).limit, 10);
  assert.equal((parseOhlcQuery({ asset: "XAUUSD", limit: "99999" }) as any).limit, FETCH_BARS);
  assert.equal((parseOhlcQuery({ asset: "XAUUSD", limit: "-40" }) as any).limit, 10);
  for (const q of [
    {},
    { asset: "DOGEUSD" },
    { asset: "__proto__" },
    { asset: ["XAUUSD", "BTCUSD"] },
    { asset: "XAUUSD", tf: "7m" },
    { asset: "XAUUSD", tf: ["1h"] },
    { asset: "XAUUSD", limit: "abc" },
  ]) {
    assert.equal(parseOhlcQuery(q).ok, false, JSON.stringify(q));
  }
});

test("yahooPeriod: wide enough for the bars, never beyond what Yahoo serves", () => {
  const now = 1_760_000_000;
  const m1 = yahooPeriod("1m", 600, now);
  assert.ok(m1.period2 > now && m1.period2 <= now + 61);
  assert.ok((now - m1.period1) / 86400 <= 7);
  assert.ok((now - m1.period1) / 86400 >= 600 / 1440); // at least the bars themselves
  const h1 = yahooPeriod("1h", 2400, now);
  assert.equal(Math.round((now - h1.period1) / 86400), 152); // 100 days x 1.5 + 2
  assert.ok((now - yahooPeriod("1h", 200_000, now).period1) / 86400 <= 729);
  assert.ok((now - yahooPeriod("5m", 600, now).period1) / 86400 <= 59);
  assert.ok((now - yahooPeriod("Daily", 600, now).period1) / 86400 >= 600);
});

// ── getOhlc ──────────────────────────────────────────────────────────────────

const yahooRoute = (symbolEnc: string, candles = patternSeries(700, T1200, HOUR)) => ({ match: symbolEnc, reply: yahooPayload(candles) });

test("getOhlc (Yahoo): closed candles only, the forming candle is reported separately", async () => {
  const f = scriptedFetch([yahooRoute("XAUUSD%3DX")]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
  const r = await md.getOhlc("XAUUSD", "1h", 50);
  assert.equal(r.candles.length, 50);
  assert.equal(r.candles[49].time, T1200 - HOUR, "newest closed candle is 11:00");
  assert.equal(r.candles[0].time, T1200 - 50 * HOUR);
  assert.equal(r.forming?.time, T1200, "12:00 is still forming at 12:30");
  assert.ok(r.candles.every((c, i) => i === 0 || c.time - r.candles[i - 1].time === HOUR));
  assert.deepEqual(r.meta.attempts, [{ source: "yahoo", symbol: "XAUUSD=X", ok: true }]);
  assert.equal(r.meta.source, "yahoo");
  assert.equal(r.meta.proxy, false);
  assert.equal(r.meta.stale, false);
  assert.equal(r.meta.alignment, "UTC");
  assert.equal(r.meta.count, 50);
  assert.equal(r.meta.lastClosedTime, T1200 - HOUR);
  assert.equal(r.meta.fetchedAt, new Date(NOW_MS).toISOString());
  assert.equal(r.intervalSec, HOUR);
  assert.equal(r.meta.note, undefined);
  // 1h is requested as Yahoo's 60m
  assert.match(f.calls[0].url, /interval=60m/);
  assert.match(f.calls[0].url, /^https:\/\/query1\.finance\.yahoo\.com\/v8\/finance\/chart\/XAUUSD%3DX\?/);
});

test("getOhlc: a request never returns more than the limit, and never more than the cache holds", async () => {
  const f = scriptedFetch([yahooRoute("XAUUSD%3DX", patternSeries(900, T1200, HOUR))]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
  assert.equal((await md.getOhlc("XAUUSD", "1h", 10)).candles.length, 10);
  assert.equal((await md.getOhlc("XAUUSD", "1h", 600)).candles.length, FETCH_BARS);
  assert.equal((await md.getOhlc("XAUUSD", "1h", 5000)).candles.length, FETCH_BARS);
  assert.equal(f.calls.length, 1, "different limits share one cached series");
});

test("getOhlc: falls back from spot gold to the futures proxy and says so", async () => {
  const f = scriptedFetch([
    { match: "XAUUSD%3DX", reply: yahooError("Not Found", "No data found, symbol may be delisted") },
    yahooRoute("GC%3DF"),
  ]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
  const r = await md.getOhlc("XAUUSD", "1h", 20);
  assert.equal(r.meta.symbol, "GC=F");
  assert.equal(r.meta.proxy, true);
  assert.match(r.meta.note ?? "", /proxy for spot/);
  assert.deepEqual(r.meta.attempts.map((a) => [a.symbol, a.ok]), [["XAUUSD=X", false], ["GC=F", true]]);
  assert.match(r.meta.attempts[0].error ?? "", /Not Found/);
});

test("getOhlc: an empty answer counts as a failure and the next symbol is tried", async () => {
  const f = scriptedFetch([
    { match: "XAUUSD%3DX", reply: yahooPayload([null, null]) },
    yahooRoute("GC%3DF"),
  ]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
  const r = await md.getOhlc("XAUUSD", "1h", 20);
  assert.equal(r.meta.symbol, "GC=F");
  assert.match(r.meta.attempts[0].error ?? "", /no candles/);
});

test("getOhlc: when every provider fails it throws MarketDataError with the attempts and no secrets", async () => {
  const f = scriptedFetch([
    { match: "XAUUSD%3DX", reply: new Error("fetch failed https://query1.finance.yahoo.com/x?apikey=LEAK&y=1") },
    { match: "GC%3DF", reply: new Error("HTTP 429") },
  ]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
  await assert.rejects(md.getOhlc("XAUUSD", "1h", 20), (e: unknown) => {
    assert.ok(e instanceof MarketDataError);
    assert.equal(e.attempts.length, 2);
    assert.ok(e.attempts.every((a) => !a.ok));
    assert.ok(!JSON.stringify(e.attempts).includes("LEAK"));
    assert.match(e.attempts[0].error ?? "", /apikey=\*\*\*/);
    return true;
  });
});

test("getOhlc: Twelve Data is tried first when a key is configured; the key travels in a header, never in the URL", async () => {
  const f = scriptedFetch([{ match: "api.twelvedata.com", reply: twelvePayload(patternSeries(300, T1200, HOUR)) }]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now, twelveDataKey: "TD_SECRET" });
  const r = await md.getOhlc("XAUUSD", "1h", 30);
  assert.equal(r.meta.source, "twelvedata");
  assert.equal(r.meta.symbol, "XAU/USD");
  assert.equal(r.meta.proxy, false);
  assert.equal(r.candles.at(-1)?.time, T1200 - HOUR);
  assert.equal(r.forming?.time, T1200);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].opts?.headers?.Authorization, "apikey TD_SECRET");
  assert.ok(!f.calls[0].url.includes("TD_SECRET"));
  assert.match(f.calls[0].url, /symbol=XAU%2FUSD/);
  assert.match(f.calls[0].url, /interval=1h/);
  assert.match(f.calls[0].url, /timezone=UTC/);
  assert.match(f.calls[0].url, /outputsize=601/);
});

test("getOhlc: a Twelve Data quota error falls through to Yahoo", async () => {
  const f = scriptedFetch([
    { match: "api.twelvedata.com", reply: { code: 429, message: "You have run out of API credits for the current minute.", status: "error" } },
    yahooRoute("XAUUSD%3DX"),
  ]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now, twelveDataKey: "K" });
  const r = await md.getOhlc("XAUUSD", "1h", 20);
  assert.equal(r.meta.source, "yahoo");
  assert.deepEqual(r.meta.attempts.map((a) => [a.source, a.ok]), [["twelvedata", false], ["yahoo", true]]);
  assert.match(r.meta.attempts[0].error ?? "", /429/);
});

test("getOhlc: no Twelve Data key means Twelve Data is never called", async () => {
  const f = scriptedFetch([yahooRoute("BTC-USD")]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
  await md.getOhlc("BTCUSD", "1h", 20);
  assert.ok(f.calls.every((c) => !c.url.includes("twelvedata")));
});

test("getOhlc 4h: built from 1h candles on UTC boundaries; partial first and forming buckets are excluded", async () => {
  const bucketStart = Math.floor(T1200 / 14400) * 14400; // 12:00 is a multiple of 4h
  assert.equal(bucketStart, T1200);
  const startSec = T1200 - 2400 * HOUR + HOUR; // starts one hour INTO a 4h bucket
  const n = (T1200 - startSec) / HOUR + 1;
  const hourly = patternSeries(n, T1200, HOUR);
  assert.equal(hourly[0].time, startSec);
  const f = scriptedFetch([yahooRoute("XAUUSD%3DX", hourly)]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
  const r = await md.getOhlc("XAUUSD", "4h", 600);

  assert.match(f.calls[0].url, /interval=60m/, "4h is requested as 1h");
  assert.equal(r.intervalSec, 14400);
  // the partial first bucket is gone: first candle opens on the NEXT 4h boundary
  assert.equal(r.candles[0].time, startSec + 3 * HOUR);
  assert.equal(r.candles[0].time % 14400, 0);
  // newest closed bucket is 08:00 (12:00-16:00 is still forming at 12:30)
  const last = r.candles.at(-1)!;
  assert.equal(last.time, T1200 - 4 * HOUR);
  assert.equal(r.forming?.time, T1200);
  // values of the 08:00 bucket, from the pattern: open of its first hour, highest high, lowest low, close of its last hour
  const h0 = last.time / HOUR;
  assert.deepEqual(last, { time: last.time, open: 1000 + h0, high: 1000 + (h0 + 3) + 5, low: 1000 + h0 - 3, close: 1000 + (h0 + 3) + 1 });
  assert.ok(r.candles.every((c, i) => i === 0 || c.time - r.candles[i - 1].time === 14400));
  assert.match(r.meta.note ?? "", /UTC-aligned/);
});

test("getOhlc 4h from Twelve Data is requested natively (no resampling note)", async () => {
  const c = patternSeries(400, T1200 - 4 * HOUR, 14400); // already 4h candles, last one closed
  const f = scriptedFetch([{ match: "api.twelvedata.com", reply: twelvePayload(c) }]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now, twelveDataKey: "K" });
  const r = await md.getOhlc("XAUUSD", "4h", 40);
  assert.match(f.calls[0].url, /interval=4h/);
  assert.equal(r.candles.at(-1)?.time, T1200 - 4 * HOUR);
  assert.equal(r.meta.note, undefined);
});

test("closed-candle rule: a candle becomes final only SETTLE_SEC after its interval ends", async () => {
  const clock = fakeClock(T1200 * 1000 + 3_000); // 12:00:03 - the 11:00 candle ended 3 s ago
  const f = scriptedFetch([yahooRoute("XAUUSD%3DX")]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: clock.now });

  const early = await md.getOhlc("XAUUSD", "1h", 20);
  assert.equal(early.candles.at(-1)?.time, T1200 - 2 * HOUR, "11:00 is not trusted yet");
  assert.equal(early.forming?.time, T1200);

  // the snapshot is retired the moment the 11:00 candle settles, long before the 60 s TTL
  clock.advance((SETTLE_SEC - 3) * 1000 + 1_000); // 12:00:06
  const later = await md.getOhlc("XAUUSD", "1h", 20);
  assert.equal(f.calls.length, 2, "refetched although the TTL had not passed");
  assert.equal(later.candles.at(-1)?.time, T1200 - HOUR, "11:00 is final now");
});

test("cache: served inside the TTL, refreshed after it, concurrent requests share one fetch", async () => {
  const clock = fakeClock(NOW_MS);
  const f = scriptedFetch([yahooRoute("XAUUSD%3DX")]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: clock.now });

  await Promise.all([md.getOhlc("XAUUSD", "1h", 20), md.getOhlc("XAUUSD", "1h", 40), md.getOhlc("XAUUSD", "1h", 60)]);
  assert.equal(f.calls.length, 1, "in-flight de-duplication");

  clock.advance(30_000);
  const hit = await md.getOhlc("XAUUSD", "1h", 20);
  assert.equal(f.calls.length, 1);
  assert.equal(hit.meta.ageSec, 30);

  clock.advance(31_000); // 61 s: past the 1h TTL
  await md.getOhlc("XAUUSD", "1h", 20);
  assert.equal(f.calls.length, 2);

  // another timeframe is another cache entry
  await md.getOhlc("XAUUSD", "1h", 20);
  assert.equal(f.calls.length, 2);
});

test("cache: when the forming candle finishes the snapshot is retired even inside the TTL", async () => {
  const clock = fakeClock(T1200 * 1000 + 59 * 60_000 + 30_000); // 12:59:30
  const f = scriptedFetch([yahooRoute("XAUUSD%3DX", patternSeries(700, T1200 + HOUR, HOUR))]);
  // the feed shows a 13:00 candle once it exists; before that its newest candle is 12:00
  const before = patternSeries(700, T1200, HOUR);
  const after = patternSeries(700, T1200 + HOUR, HOUR);
  let served = before;
  const fetchJson = async (url: string, opts?: any) => {
    f.calls.push({ url, opts });
    return yahooPayload(served);
  };
  const md = createMarketData({ fetchJson, now: clock.now });
  const a = await md.getOhlc("XAUUSD", "1h", 5);
  assert.equal(a.candles.at(-1)?.time, T1200 - HOUR);
  assert.equal(a.forming?.time, T1200);

  served = after;
  clock.advance(36_000); // 13:00:06, only 36 s after the fetch (< 60 s TTL)
  const b = await md.getOhlc("XAUUSD", "1h", 5);
  assert.equal(f.calls.length, 2);
  assert.equal(b.candles.at(-1)?.time, T1200, "the 12:00 candle is final now");
  assert.equal(b.forming?.time, T1200 + HOUR);
});

test("stale-if-error: the last good copy is served, flagged stale, without a forming candle; it expires after 30 minutes", async () => {
  const clock = fakeClock(NOW_MS);
  let fail = false;
  const f = scriptedFetch([]);
  const fetchJson = async (url: string, opts?: any) => {
    f.calls.push({ url, opts });
    if (fail) throw new Error("HTTP 503");
    return yahooPayload(patternSeries(700, T1200, HOUR));
  };
  const md = createMarketData({ fetchJson, now: clock.now });
  const fresh = await md.getOhlc("XAUUSD", "1h", 20);
  assert.equal(fresh.meta.stale, false);
  assert.ok(fresh.forming);

  fail = true;
  clock.advance(120_000);
  const stale = await md.getOhlc("XAUUSD", "1h", 20);
  assert.equal(stale.meta.stale, true);
  assert.equal(stale.meta.ageSec, 120);
  assert.equal(stale.forming, null);
  assert.match(stale.meta.note ?? "", /last good copy/);
  assert.deepEqual(stale.candles, fresh.candles);

  clock.advance(31 * 60_000);
  await assert.rejects(md.getOhlc("XAUUSD", "1h", 20), MarketDataError);
});

test("weekend: when the newest candle ended long ago there is simply nothing forming", async () => {
  const sat = Date.UTC(2026, 9, 17, 12, 0, 0); // Saturday
  const fri = Date.UTC(2026, 9, 16, 20, 0, 0) / 1000; // last Friday candle
  const f = scriptedFetch([yahooRoute("XAUUSD%3DX", patternSeries(700, fri, HOUR))]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(sat).now });
  const r = await md.getOhlc("XAUUSD", "1h", 20);
  assert.equal(r.forming, null);
  assert.equal(r.candles.at(-1)?.time, fri);
});

test("data stamped in the future is ignored, never treated as closed or forming", async () => {
  const good = patternSeries(700, T1200, HOUR);
  const bogus = patternSeries(3, T1200 + 5 * HOUR, HOUR); // 15:00-17:00 while it is 12:30
  const f = scriptedFetch([yahooRoute("XAUUSD%3DX", [...good, ...bogus])]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
  const r = await md.getOhlc("XAUUSD", "1h", 20);
  assert.equal(r.candles.at(-1)?.time, T1200 - HOUR);
  assert.equal(r.forming?.time, T1200);
  assert.ok(r.candles.every((c) => c.time < T1200));
});

test("getOhlc rejects unsupported input instead of calling a provider", async () => {
  const f = scriptedFetch([]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
  await assert.rejects(md.getOhlc("XAUUSD", "7m"), MarketDataError);
  await assert.rejects(md.getOhlc("NOPE" as any, "1h"), MarketDataError);
  assert.equal(f.calls.length, 0);
});

// ── getQuote ─────────────────────────────────────────────────────────────────

test("getQuote returns the last price with its market time", async () => {
  const f = scriptedFetch([
    { match: "BTC-USD", reply: yahooPayload([], { symbol: "BTC-USD", regularMarketPrice: 91234.5, regularMarketTime: 1_760_875_790 }) },
  ]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
  const q = await md.getQuote("BTCUSD");
  assert.deepEqual(q, { asset: "BTCUSD", price: 91234.5, asOfMs: 1_760_875_790_000, source: "yahoo", symbol: "BTC-USD", proxy: false });
});

test("getQuote: tries the next symbol, flags a futures proxy, refuses answers without price or time", async () => {
  const f = scriptedFetch([
    { match: "XAUUSD%3DX", reply: yahooPayload([], { regularMarketPrice: null }) },
    { match: "GC%3DF", reply: yahooPayload([], { symbol: "GC=F", regularMarketPrice: 4033.1, regularMarketTime: 1_760_875_700 }) },
  ]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
  const q = await md.getQuote("XAUUSD");
  assert.equal(q.symbol, "GC=F");
  assert.equal(q.proxy, true);

  const noTime = scriptedFetch([{ match: "EURUSD", reply: yahooPayload([], { regularMarketPrice: 1.08, regularMarketTime: null }) }]);
  const md2 = createMarketData({ fetchJson: noTime.fetchJson, now: fakeClock(NOW_MS).now });
  await assert.rejects(md2.getQuote("EURUSD"), (e: unknown) => e instanceof MarketDataError && /no market time/.test(e.attempts[0].error ?? ""));
});

test("getQuote: nothing answers -> MarketDataError (no invented price)", async () => {
  const f = scriptedFetch([{ match: "ETH-USD", reply: new Error("HTTP 429") }]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
  await assert.rejects(md.getQuote("ETHUSD"), MarketDataError);
});

// ── boundaries the first version of these tests did not pin down ─────────────────────────────────────────────────

test("getOhlc 4h (Yahoo): asks for enough hourly history to build a full cache of four-hour candles", async () => {
  const f = scriptedFetch([yahooRoute("XAUUSD%3DX", patternSeries(2500, T1200, HOUR))]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
  await md.getOhlc("XAUUSD", "4h", 100);
  const u = new URL(f.calls[0].url);
  const p1 = Number(u.searchParams.get("period1"));
  const p2 = Number(u.searchParams.get("period2"));
  const nowSec = NOW_MS / 1000;
  assert.ok(p2 > nowSec && p2 <= nowSec + 61);
  // 600 four-hour candles are 2400 hours = 100 days; with weekend headroom the request spans 152 days
  assert.equal(Math.round((nowSec - p1) / 86400), 152);
  // a plain 1h request needs far less
  const g = scriptedFetch([yahooRoute("XAUUSD%3DX", patternSeries(700, T1200, HOUR))]);
  await createMarketData({ fetchJson: g.fetchJson, now: fakeClock(NOW_MS).now }).getOhlc("XAUUSD", "1h", 100);
  const days1h = (nowSec - Number(new URL(g.calls[0].url).searchParams.get("period1"))) / 86400;
  assert.ok(days1h < 60, `1h request spans ${days1h} days`);
});

test("cache lifetime per timeframe: fresh at exactly the TTL, refetched 1 ms later", async () => {
  const ttl: Record<string, number> = { "1m": 15_000, "5m": 30_000, "15m": 45_000, "30m": 60_000, "1h": 60_000, "4h": 120_000, Daily: 300_000 };
  const step: Record<string, number> = { "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400, Daily: 86400 };
  // 12:00:10 Monday: a candle boundary for every timeframe up to 4h, and the candle before it has settled, so only the
  // TTL (not the "a candle just finished" rule) decides when the snapshot is replaced
  const start = T1200 * 1000 + 10_000;
  for (const tf of Object.keys(ttl)) {
    const clock = fakeClock(start);
    const fine = tf === "4h" ? HOUR : step[tf]; // 4h is built from 1h candles
    const open = Math.floor(start / 1000 / fine) * fine; // the candle that is forming right now
    const f = scriptedFetch([yahooRoute("XAUUSD%3DX", patternSeries(700, open, fine))]);
    const md = createMarketData({ fetchJson: f.fetchJson, now: clock.now });
    await md.getOhlc("XAUUSD", tf, 20);
    clock.advance(ttl[tf]);
    await md.getOhlc("XAUUSD", tf, 20);
    assert.equal(f.calls.length, 1, `${tf}: still cached at ${ttl[tf]} ms`);
    clock.advance(1);
    await md.getOhlc("XAUUSD", tf, 20);
    assert.equal(f.calls.length, 2, `${tf}: refetched after ${ttl[tf]} ms`);
  }
});

test("closed-candle rule: the snapshot is retired exactly when the candle settles - not before, not after", async () => {
  const clock = fakeClock(T1200 * 1000 + 3_000); // 12:00:03
  const f = scriptedFetch([yahooRoute("XAUUSD%3DX")]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: clock.now });
  await md.getOhlc("XAUUSD", "1h", 20);

  clock.advance(SETTLE_SEC * 1000 - 3_000 - 1); // 12:00:04.999
  const still = await md.getOhlc("XAUUSD", "1h", 20);
  assert.equal(f.calls.length, 1, "1 ms before the candle settles the cached snapshot is still the right answer");
  assert.equal(still.candles.at(-1)?.time, T1200 - 2 * HOUR);

  clock.advance(1); // 12:00:05.000
  const settled = await md.getOhlc("XAUUSD", "1h", 20);
  assert.equal(f.calls.length, 2, "refetched at the exact moment the 11:00 candle becomes final");
  assert.equal(settled.candles.at(-1)?.time, T1200 - HOUR);
});

test("parseTwelveData: an error status without a numeric code still reports the provider's message", () => {
  assert.throws(() => parseTwelveData({ status: "error", message: "symbol missing" }), /Twelve Data error.*symbol missing/);
});

test("getOhlc: an answer without a single closed candle is a failure, and the next symbol is tried", async () => {
  const onlyForming = patternSeries(1, T1200, HOUR); // just the 12:00 candle, still open at 12:30
  const f = scriptedFetch([{ match: "XAUUSD%3DX", reply: yahooPayload(onlyForming) }, yahooRoute("GC%3DF")]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
  const r = await md.getOhlc("XAUUSD", "1h", 20);
  assert.equal(r.meta.symbol, "GC=F");
  assert.match(r.meta.attempts[0].error ?? "", /no closed candles/);
});

test("stale-if-error window is 30 minutes: a copy is served at 29 minutes and refused at 31", async () => {
  const clock = fakeClock(NOW_MS);
  let fail = false;
  const fetchJson = async () => {
    if (fail) throw new Error("HTTP 503");
    return yahooPayload(patternSeries(700, T1200, HOUR));
  };
  const md = createMarketData({ fetchJson, now: clock.now });
  await md.getOhlc("XAUUSD", "1h", 20);
  fail = true;
  clock.advance(29 * 60_000);
  const s = await md.getOhlc("XAUUSD", "1h", 20);
  assert.equal(s.meta.stale, true);
  assert.equal(s.meta.ageSec, 29 * 60);
  clock.advance(2 * 60_000);
  await assert.rejects(md.getOhlc("XAUUSD", "1h", 20), MarketDataError);
});

// ── the extra timeframes behind "+ TIME": merged from finer candles, or native (Weekly) ─────────────────────────────

test("getOhlc 2h: built from 1h candles on UTC boundaries (requested as 1h), forming bucket kept apart, merged values exact", async () => {
  const hourly = patternSeries(1500, T1200, HOUR);
  const f = scriptedFetch([yahooRoute("XAUUSD%3DX", hourly)]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
  const r = await md.getOhlc("XAUUSD", "2h", 400);
  assert.match(f.calls[0].url, /interval=60m/);
  assert.equal(r.intervalSec, 7200);
  assert.ok(r.candles.every((c) => c.time % 7200 === 0), "every bucket opens on a 2h UTC boundary");
  assert.ok(r.candles.every((c, i) => i === 0 || c.time - r.candles[i - 1].time === 7200));
  const nowSec = NOW_MS / 1000;
  const last = r.candles.at(-1)!;
  assert.ok(last.time + 7200 <= nowSec, "the newest candle is closed");
  assert.ok(r.forming && r.forming.time % 7200 === 0 && r.forming.time + 7200 > nowSec, "the bucket in progress is returned separately");
  const h0 = last.time / HOUR;
  assert.deepEqual(last, { time: last.time, open: 1000 + h0, high: 1000 + h0 + 6, low: 1000 + h0 - 3, close: 1000 + h0 + 2 });
  assert.match(r.meta.note ?? "", /2h candles are built from 1h candles/);
});

test("getOhlc 3h / 6h / 12h: every frame is a whole number of hours on its own UTC grid", async () => {
  for (const [tf, sec] of [["3h", 10800], ["6h", 21600], ["12h", 43200]] as const) {
    const f = scriptedFetch([yahooRoute("XAUUSD%3DX", patternSeries(4800, T1200, HOUR))]);
    const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
    const r = await md.getOhlc("XAUUSD", tf, 300);
    assert.equal(r.intervalSec, sec, tf);
    assert.ok(r.candles.length >= 100, `${tf}: ${r.candles.length} candles`);
    assert.ok(r.candles.every((c) => c.time % sec === 0), `${tf} grid`);
    assert.match(f.calls[0].url, /interval=60m/, tf);
  }
});

test("getOhlc 12h: the request for fine candles is capped, so a merged frame never downloads a huge series", async () => {
  const f = scriptedFetch([yahooRoute("XAUUSD%3DX", patternSeries(700, T1200, HOUR))]);
  await createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now }).getOhlc("XAUUSD", "12h", 100);
  const u = new URL(f.calls[0].url);
  const days = (Number(u.searchParams.get("period2")) - Number(u.searchParams.get("period1"))) / 86400;
  assert.ok(days <= 305, `12h asked for ${days} days of hourly candles`);
});

test("getOhlc 10m: built from 5m candles", async () => {
  const f = scriptedFetch([yahooRoute("XAUUSD%3DX", patternSeries(1300, T1200, 300))]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
  const r = await md.getOhlc("XAUUSD", "10m", 200);
  assert.match(f.calls[0].url, /interval=5m/);
  assert.equal(r.intervalSec, 600);
  assert.ok(r.candles.length > 100 && r.candles.every((c) => c.time % 600 === 0));
  assert.match(r.meta.note ?? "", /10m candles are built from 5m candles/);
});

test("getOhlc Weekly: asked from Yahoo as 1wk (no merging, no note); aliases w / 1w / weekly all mean Weekly", async () => {
  const weekStart = Math.floor((NOW_MS / 1000 - 4 * 86400) / 604800) * 604800 + 4 * 86400; // a Monday 00:00 UTC
  const f = scriptedFetch([yahooRoute("XAUUSD%3DX", patternSeries(300, weekStart, 604800))]);
  const md = createMarketData({ fetchJson: f.fetchJson, now: fakeClock(NOW_MS).now });
  const r = await md.getOhlc("XAUUSD", "Weekly", 100);
  assert.match(f.calls[0].url, /interval=1wk/);
  assert.equal(r.intervalSec, 604800);
  assert.equal(r.meta.note, undefined);
  assert.ok(r.candles.length >= 50);
  for (const alias of ["w", "1w", "weekly", "Weekly", "W"]) assert.equal(normalizeTf(alias), "Weekly", alias);
  assert.equal(normalizeTf("60m"), "1h");
});

test("Twelve Data is used only for frames it serves itself: Weekly yes, 2h no (Yahoo builds it)", async () => {
  const weekly = scriptedFetch([{ match: "api.twelvedata.com", reply: twelvePayload(patternSeries(300, T1200 - 7 * 86400, 604800)) }]);
  await createMarketData({ fetchJson: weekly.fetchJson, now: fakeClock(NOW_MS).now, twelveDataKey: "K" }).getOhlc("XAUUSD", "Weekly", 50);
  assert.match(weekly.calls[0].url, /api\.twelvedata\.com.*interval=1week/);

  const two = scriptedFetch([yahooRoute("XAUUSD%3DX", patternSeries(1500, T1200, HOUR))]);
  await createMarketData({ fetchJson: two.fetchJson, now: fakeClock(NOW_MS).now, twelveDataKey: "K" }).getOhlc("XAUUSD", "2h", 50);
  assert.ok(two.calls.every((c) => !c.url.includes("twelvedata")), "no pointless Twelve Data call for a frame it does not serve");
});

test("parseOhlcQuery lists every supported frame in its error", () => {
  const bad = parseOhlcQuery({ asset: "XAUUSD", tf: "7m" });
  assert.equal(bad.ok, false);
  if (!bad.ok) for (const tf of ["1m", "30m", "2h", "12h", "Daily", "Weekly"]) assert.ok(bad.error.includes(tf), tf);
  for (const tf of ["30m", "2h", "10m", "Weekly"]) assert.equal(parseOhlcQuery({ asset: "XAUUSD", tf }).ok, true, tf);
});
