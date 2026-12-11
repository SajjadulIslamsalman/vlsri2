import { test } from "node:test";
import assert from "node:assert/strict";
import { createSentimentFeeds, parseBinanceRatio, parseCot, parseCryptoFearGreed, parseVix, parseYahooVolume, vixToFearPct, volumeStats } from "../../src/server/sentimentFeeds.ts";

const T0 = 1_700_000_000;
const yahoo = (n: number, vol = (i: number) => 100 + (i % 10)) => ({ chart: { result: [{ timestamp: Array.from({ length: n }, (_, i) => T0 + i * 3600), indicators: { quote: [{ open: Array.from({ length: n }, (_, i) => 100 + i % 3), close: Array.from({ length: n }, (_, i) => 100 + (i % 2)), volume: Array.from({ length: n }, (_, i) => vol(i)) }] } }] } });

test("volume stats: percentile, relative volume and buy share from real bars", () => {
  const bars = parseYahooVolume(yahoo(60, (i) => (i === 59 ? 500 : 100)));
  const s = volumeStats(bars, 3600, T0 + 60 * 3600 + 10, { symbol: "X", note: "n" });
  assert.equal(s.percentile, 100);
  assert.equal(s.relative, 5);
  assert.ok(s.buyShare >= 0 && s.buyShare <= 100);
});

test("volume: the forming bar is dropped and empty volume is rejected", () => {
  const bars = parseYahooVolume(yahoo(60, (i) => (i === 59 ? 9999 : 100)));
  const s = volumeStats(bars, 3600, T0 + 59 * 3600 + 100, { symbol: "X", note: "n" }); // bar 59 still forming
  assert.equal(s.relative, 1);
  assert.throws(() => volumeStats(parseYahooVolume(yahoo(60, () => 0)), 3600, T0 + 99999, { symbol: "X", note: "n" }));
  assert.throws(() => parseYahooVolume({}));
});

test("fear: crypto F&G is inverted, VIX is mapped linearly, bad data rejected", () => {
  const f = parseCryptoFearGreed({ data: [{ value: "25", value_classification: "Extreme Fear", timestamp: "1700000000" }] });
  assert.equal(f.fearPct, 75);
  assert.equal(vixToFearPct(12), 0); assert.equal(vixToFearPct(35), 100); assert.equal(vixToFearPct(80), 100);
  assert.equal(parseVix({ chart: { result: [{ meta: { regularMarketPrice: 23.5, regularMarketTime: 1700000000 } }] } }, 0).fearPct, 50);
  assert.throws(() => parseCryptoFearGreed({ data: [{ value: "abc" }] }));
  assert.throws(() => parseVix({}, 0));
});

test("binance ratio and CFTC rows (with invert for USDJPY)", () => {
  assert.equal(parseBinanceRatio([{ longAccount: "0.6622", shortAccount: "0.3378", timestamp: 1591261042378 }]).longPct, 66);
  assert.throws(() => parseBinanceRatio([]));
  const rows = [{ report_date_as_yyyy_mm_dd: "2026-10-13T00:00:00.000", nonrept_positions_long_all: "30", nonrept_positions_short_all: "10", noncomm_positions_long_all: "60", noncomm_positions_short_all: "20" }, { noncomm_positions_long_all: "50", noncomm_positions_short_all: "30", nonrept_positions_long_all: "1", nonrept_positions_short_all: "1" }];
  const a = parseCot(rows, false, "Euro");
  assert.equal(a.retail.longPct, 75); assert.equal(a.smart.netPct, 50); assert.equal(a.smart.weekChangePct, 50 - 25); assert.equal(a.retail.asOf, "2026-10-13");
  const b = parseCot(rows, true, "Yen");
  assert.equal(b.retail.longPct, 25); assert.equal(b.smart.netPct, -50);
  assert.throws(() => parseCot([], false, "x"));
});

test("service: each dial fails independently and honestly; crypto retail falls back to CFTC", async () => {
  const calls: string[] = [];
  const cotRows = [{ report_date_as_yyyy_mm_dd: "2026-10-13", nonrept_positions_long_all: "40", nonrept_positions_short_all: "60", noncomm_positions_long_all: "70", noncomm_positions_short_all: "30" }];
  const svc = createSentimentFeeds({ now: () => (T0 + 70 * 3600) * 1000, fetchJson: async (u) => {
    calls.push(u);
    if (u.includes("alternative.me")) throw new Error("down");
    if (u.includes("binance")) throw new Error("blocked");
    if (u.includes("cftc")) return cotRows;
    return yahoo(70);
  } });
  const r = await svc.get("BTCUSD", "1h");
  assert.ok(r.volume.data); assert.equal(r.fear.data, null); assert.match(r.fear.error ?? "", /down/);
  assert.equal(r.retail.data?.longPct, 40); assert.equal(r.retail.data?.live, false);
  assert.equal(r.smart.data?.netPct, 40);
  const g = await svc.get("GBPJPY", "1h");
  assert.equal(g.volume.data, null); assert.match(g.volume.error ?? "", /No real volume/);
  assert.equal(g.smart.data, null); assert.match(g.retail.error ?? "", /No CFTC/);
  const n = calls.length; await svc.get("BTCUSD", "1h"); assert.ok(calls.length - n < 3, "results are cached");
});
