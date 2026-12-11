import { test } from "node:test";
import assert from "node:assert/strict";
import { createForecastStore, type FcCandle } from "../../src/server/forecastStore.ts";
import { createMarketApi } from "../../src/server/api.ts";

const NOW = Date.UTC(2026, 9, 19, 12, 30, 0);
const candle = (c: number): FcCandle => [c, c + 1, c - 1, c + 0.5];
const path = (n: number, start = 2350): FcCandle[] => Array.from({ length: n }, (_, i) => candle(start + i));
const entry = (over: Record<string, unknown> = {}) => ({ asset: "XAUUSD", tf: "1h", intervalSec: 3600, asOfSec: 1_780_000_000, predLen: 4, model: "Kronos-small", paths: [path(4), path(4, 2351)], ...over });

test("a valid forecast is accepted and served with its age", () => {
  let t = NOW;
  const s = createForecastStore({ now: () => t });
  const r = s.ingest({ forecasts: [entry()] });
  assert.equal(r.accepted, 1);
  assert.deepEqual(r.rejected, []);
  t += 90_000;
  const g = s.get("XAUUSD", "1h")!;
  assert.equal(g.ageSec, 90);
  assert.equal(g.stale, false);
  assert.equal(g.paths.length, 2);
  assert.equal(g.model, "Kronos-small");
  assert.equal(s.get("XAUUSD", "15m"), null, "other timeframes have nothing");
});

test("a forecast turns stale after three candles of its own timeframe (at least three hours)", () => {
  let t = NOW;
  const s = createForecastStore({ now: () => t });
  s.ingest({ forecasts: [entry()] });
  t += 3 * 3600_000 - 1000;
  assert.equal(s.get("XAUUSD", "1h")!.stale, false);
  t += 2000;
  assert.equal(s.get("XAUUSD", "1h")!.stale, true);
});

test("bad input is rejected with a reason and stores nothing", () => {
  const s = createForecastStore({ now: () => NOW });
  const bad = [
    entry({ asset: "DOGE" }), entry({ tf: "7m" }), entry({ intervalSec: 5 }), entry({ asOfSec: -1 }), entry({ predLen: 0 }), entry({ predLen: 500 }),
    entry({ paths: [] }), entry({ paths: [path(3)] }), entry({ paths: [path(4).map(([o, h, l, c]) => [o, h, l, NaN] as FcCandle)] }),
    entry({ paths: [path(4).map(([o, h, l, c]) => [o, l - 5, l, c] as FcCandle)] }),
    entry({ paths: Array.from({ length: 33 }, () => path(4)) }),
  ];
  const r = s.ingest({ forecasts: bad });
  assert.equal(r.accepted, 0);
  assert.equal(r.rejected.length, bad.length);
  assert.ok(r.rejected.every((x) => x.reason.length > 3));
  assert.equal(s.size(), 0);
  assert.equal(s.ingest(null).accepted, 0);
  assert.equal(s.ingest({ forecasts: "x" }).rejected[0].reason.includes("forecasts"), true);
});

test("one bad entry does not block the good ones in the same post", () => {
  const s = createForecastStore({ now: () => NOW });
  const r = s.ingest({ forecasts: [entry({ asset: "NOPE" }), entry({ asset: "BTCUSD" })] });
  assert.equal(r.accepted, 1);
  assert.equal(r.rejected.length, 1);
  assert.ok(s.get("BTCUSD", "1h"));
});

test("an older forecast never replaces a newer one; a newer one does", () => {
  const s = createForecastStore({ now: () => NOW });
  s.ingest({ forecasts: [entry({ asOfSec: 2000, paths: [path(4, 2400)] })] });
  const older = s.ingest({ forecasts: [entry({ asOfSec: 1000 })] });
  assert.equal(older.accepted, 0);
  assert.equal(s.get("XAUUSD", "1h")!.paths[0][0][0], 2400);
  assert.equal(s.ingest({ forecasts: [entry({ asOfSec: 3000 })] }).accepted, 1);
  assert.equal(s.get("XAUUSD", "1h")!.asOfSec, 3000);
});

test("/api/forecast: ready, unavailable (not an error), and bad queries", () => {
  const s = createForecastStore({ now: () => NOW });
  const api = createMarketApi({ market: {} as any, news: {} as any, book: {} as any, forecasts: s, now: () => NOW });
  assert.deepEqual(api.forecast({ asset: "XAUUSD", tf: "1h" }).body, { status: "unavailable", asset: "XAUUSD", tf: "1h" });
  s.ingest({ forecasts: [entry()] });
  const r = api.forecast({ asset: "xauusd", tf: "1h" });
  assert.equal(r.status, 200);
  assert.equal((r.body as any).status, "ready");
  assert.equal((r.body as any).paths.length, 2);
  assert.equal(api.forecast({ asset: "NOPE", tf: "1h" }).status, 400);
  assert.equal(api.forecast({ asset: "XAUUSD", tf: "9z" }).status, 400);
  const noStore = createMarketApi({ market: {} as any, news: {} as any, book: {} as any, now: () => NOW });
  assert.equal((noStore.forecast({ asset: "XAUUSD", tf: "1h" }).body as any).status, "unavailable");
});

test("a published forecasts file keeps its own computed-at time (an old file is not shown as fresh)", () => {
  let t = NOW;
  const s = createForecastStore({ now: () => t });
  const computedAtMs = NOW - 2 * 3600_000; // the hourly job ran two hours ago
  s.ingest({ forecasts: [entry()] }, { computedAtMs });
  const g = s.get("XAUUSD", "1h")!;
  assert.equal(g.ageSec, 7200);
  assert.equal(g.stale, false);
  t += 2 * 3600_000; // four hours old now: stale
  assert.equal(s.get("XAUUSD", "1h")!.stale, true);
});

test("a computed-at time that is missing, nonsense or in the future is ignored (now is used)", () => {
  for (const bad of [undefined, NaN, -5, 0, NOW + 3600_000, "x" as unknown as number]) {
    const s = createForecastStore({ now: () => NOW });
    s.ingest({ forecasts: [entry()] }, { computedAtMs: bad });
    assert.equal(s.get("XAUUSD", "1h")!.ageSec, 0, String(bad));
  }
});
