import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL_TIMEFRAMES, EXTRA_TIMEFRAMES, MAIN_TIMEFRAMES, TF_SEC, TV_INTERVAL, htfOf, isTimeframe, sortTimeframes } from "../../src/timeframes.ts";
import { TF_SECONDS } from "../../src/engine/candles.ts";
import { normalizeTf } from "../../src/server/marketData.ts";

test("the shared list agrees with the engine's seconds and the data layer accepts every frame", () => {
  for (const tf of ALL_TIMEFRAMES) {
    assert.equal(TF_SECONDS[tf], TF_SEC[tf], `${tf} seconds`);
    assert.equal(normalizeTf(tf), tf, `${tf} is accepted by the market-data service`);
    assert.ok(TV_INTERVAL[tf], `${tf} has a TradingView interval`);
  }
  assert.deepEqual(Object.keys(TF_SECONDS).sort(), [...ALL_TIMEFRAMES].sort(), "no frame exists on one side only");
});

test("30m is a main frame; the extras are the less common ones; nothing is in both lists", () => {
  assert.ok((MAIN_TIMEFRAMES as readonly string[]).includes("30m"));
  assert.deepEqual([...EXTRA_TIMEFRAMES], ["10m", "2h", "3h", "6h", "12h", "Weekly"]);
  for (const tf of EXTRA_TIMEFRAMES) assert.ok(!(MAIN_TIMEFRAMES as readonly string[]).includes(tf));
});

test("ALL_TIMEFRAMES is shortest first and sortTimeframes cleans any list", () => {
  assert.deepEqual(ALL_TIMEFRAMES, ["1m", "5m", "10m", "15m", "30m", "1h", "2h", "3h", "4h", "6h", "12h", "Daily", "Weekly"]);
  assert.deepEqual(sortTimeframes(["4h", "1m", "nope", "4h", "30m", "OVERALL"]), ["1m", "30m", "4h"]);
  assert.equal(isTimeframe("30m"), true);
  assert.equal(isTimeframe("OVERALL"), false);
  assert.equal(isTimeframe("toString"), false, "prototype keys are not timeframes");
  assert.equal(isTimeframe(5), false);
});

test("htfOf: always a clearly longer frame; Weekly has none; a 15m entry is checked against 1h", () => {
  for (const tf of ALL_TIMEFRAMES) {
    const h = htfOf(tf);
    if (tf === "Weekly") { assert.equal(h, null); continue; }
    assert.ok(h !== null && TF_SEC[h] >= TF_SEC[tf] * 3, `${tf} -> ${h}`);
  }
  assert.equal(htfOf("15m"), "1h");
  assert.equal(htfOf("1h"), "4h");
  assert.equal(htfOf("4h"), "Daily");
});
