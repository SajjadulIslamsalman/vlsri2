import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError, fetchNews, fetchOhlc, fetchPrices, type FetchLike } from "../../src/services/api.ts";
import { buildReportView, formatAge, gradeLabel } from "../../src/services/technicalReport.ts";
import type { OhlcResponse } from "../../src/server/marketData.ts";

const reply = (status: number, body: unknown): FetchLike => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test("fetchOhlc builds the query and returns the body", async () => {
  let url = "";
  const f: FetchLike = async (u) => { url = u; return { ok: true, status: 200, json: async () => ({ candles: [] }) }; };
  await fetchOhlc("XAUUSD", "1h", { limit: 120, fetchFn: f });
  assert.equal(url, "/api/ohlc?asset=XAUUSD&tf=1h&limit=120");
});

test("server error text is surfaced, non-JSON errors get a generic message", async () => {
  await assert.rejects(fetchOhlc("XAUUSD", "1h", { fetchFn: reply(502, { error: "Market data is unavailable right now." }) }),
    (e: ApiError) => e instanceof ApiError && e.status === 502 && /unavailable/.test(e.message));
  const bad: FetchLike = async () => ({ ok: false, status: 500, json: async () => { throw new Error("html"); } });
  await assert.rejects(fetchNews("BTCUSD", { fetchFn: bad }), (e: ApiError) => e.status === 500 && /HTTP 500/.test(e.message));
});

test("network failure becomes a friendly ApiError; aborts pass through", async () => {
  const down: FetchLike = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(fetchPrices({ fetchFn: down }), (e: ApiError) => e.status === 0 && /Cannot reach/.test(e.message));
  const abort: FetchLike = async () => { const e = new Error("x"); e.name = "AbortError"; throw e; };
  await assert.rejects(fetchPrices({ fetchFn: abort }), (e: Error) => e.name === "AbortError");
});

test("a 200 with a non-object body is rejected", async () => {
  await assert.rejects(fetchPrices({ fetchFn: reply(200, "ok") }), /Unexpected response/);
});

test("news query carries maxAgeHours only when given", async () => {
  const urls: string[] = [];
  const f: FetchLike = async (u) => { urls.push(u); return { ok: true, status: 200, json: async () => ({}) }; };
  await fetchNews("ETHUSD", { fetchFn: f });
  await fetchNews("ETHUSD", { limit: 5, maxAgeHours: 24, fetchFn: f });
  assert.equal(urls[0], "/api/news?asset=ETHUSD&limit=20");
  assert.equal(urls[1], "/api/news?asset=ETHUSD&limit=5&maxAgeHours=24");
});

function series(n: number, step = 3600): OhlcResponse {
  const t0 = 1_760_000_000 - (1_760_000_000 % step) - n * step;
  const candles = Array.from({ length: n }, (_, i) => {
    const base = 2000 + Math.sin(i / 5) * 20 + i * 0.2;
    return { time: t0 + i * step, open: base, high: base + 3, low: base - 3, close: base + 1 };
  });
  return {
    asset: "XAUUSD", tf: "1h", intervalSec: step, candles, forming: null,
    meta: { source: "yahoo", symbol: "GC=F", proxy: true, alignment: "UTC", fetchedAt: "", serverTime: "", ageSec: 0, stale: false,
      count: n, lastClosedTime: candles[n - 1].time, attempts: [] },
  };
}

test("buildReportView is deterministic and carries the provenance flags", () => {
  const d = series(300);
  const now = d.candles[299].time + 3600 + 30;
  const a = buildReportView(d, now);
  const b = buildReportView(structuredClone(d), now);
  assert.deepEqual(a, b);
  assert.equal(a.proxy, true);
  assert.equal(a.symbol, "GC=F");
  assert.equal(a.lastClosedAgeSec, now - d.candles[299].time);
  assert.equal(a.report.status, "OK");
});

test("too few candles gives an honest INSUFFICIENT_DATA report, not a guess", () => {
  const v = buildReportView(series(8), 1_760_000_000);
  assert.equal(v.report.status, "INSUFFICIENT_DATA");
  assert.equal(v.report.plan, null);
});

test("gradeLabel and formatAge boundaries", () => {
  assert.equal(gradeLabel(2), "No setup");
  assert.match(gradeLabel(-3), /^C/);
  assert.match(gradeLabel(4), /^B/);
  assert.match(gradeLabel(-6), /^A/);
  assert.equal(formatAge(null), "unknown");
  assert.equal(formatAge(89), "89s ago");
  assert.equal(formatAge(90), "2m ago");
  assert.equal(formatAge(5400), "2h ago");
  assert.equal(formatAge(172800), "2d ago");
});
