import { test } from "node:test";
import assert from "node:assert/strict";
import { exportCandles, type ExportDeps } from "../../tools/kronos/export-candles.ts";

function fake(answer: (url: string) => { status: number; body: unknown } | Error) {
  const files = new Map<string, string>();
  const urls: string[] = [];
  const logs: string[] = [];
  const deps: ExportDeps = {
    handle: async (u) => { urls.push(u); const a = answer(u); if (a instanceof Error) throw a; return a; },
    writeFile: (f, t) => { files.set(f, t); },
    mkdir: () => {},
    log: (m) => logs.push(m),
  };
  return { deps, files, urls, logs };
}
const candles = (n: number) => Array.from({ length: n }, (_, i) => ({ time: 1_780_000_000 + i * 3600, open: 1, high: 2, low: 0.5, close: 1.5 }));

test("one JSON file per asset and timeframe, holding exactly what /api/ohlc returned", async () => {
  const f = fake(() => ({ status: 200, body: { candles: candles(50), intervalSec: 3600, source: "yahoo" } }));
  const r = await exportCandles(f.deps, { assets: ["XAUUSD", "BTCUSD"], tfs: ["1h", "4h"], limit: 408, out: "candles" });
  assert.deepEqual(r, { written: 4, total: 4 });
  assert.deepEqual([...f.files.keys()].sort(), ["candles/BTCUSD_1h.json", "candles/BTCUSD_4h.json", "candles/XAUUSD_1h.json", "candles/XAUUSD_4h.json"]);
  const body = JSON.parse(f.files.get("candles/XAUUSD_1h.json")!);
  assert.equal(body.candles.length, 50);
  assert.equal(body.intervalSec, 3600);
  assert.ok(f.urls.every((u) => u.startsWith("/api/ohlc?asset=") && u.endsWith("&limit=408")));
});

test("a source that is down or answers nonsense is skipped, the others are still written", async () => {
  const f = fake((u) => {
    if (u.includes("asset=XAUUSD")) return { status: 502, body: { error: "All candle sources failed. No candles were invented." } };
    if (u.includes("asset=BTCUSD")) return new Error("socket hang up");
    if (u.includes("asset=GBPUSD")) return { status: 200, body: { candles: [] } };
    return { status: 200, body: { candles: candles(40), intervalSec: 3600 } };
  });
  const r = await exportCandles(f.deps, { assets: ["XAUUSD", "BTCUSD", "GBPUSD", "EURUSD"], tfs: ["1h"], limit: 100, out: "c" });
  assert.deepEqual(r, { written: 1, total: 4 });
  assert.deepEqual([...f.files.keys()], ["c/EURUSD_1h.json"]);
  assert.ok(f.logs.some((l) => /XAUUSD 1h: SKIPPED \(HTTP 502/.test(l)));
  assert.ok(f.logs.some((l) => /BTCUSD 1h: SKIPPED \(socket hang up/.test(l)));
});

test("names that could escape the output folder or inject into the URL are never used", async () => {
  const f = fake(() => ({ status: 200, body: { candles: candles(40) } }));
  const r = await exportCandles(f.deps, { assets: ["../etc", "XAU USD", "XAUUSD&x=1"], tfs: ["1h", "../4h"], limit: 100, out: "c" });
  assert.equal(r.written, 0);
  assert.equal(f.urls.length, 0);
  assert.equal(f.files.size, 0);
});
