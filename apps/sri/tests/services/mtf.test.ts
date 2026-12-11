import { test } from "node:test";
import assert from "node:assert/strict";
import { framesToConfirm, mtfRow, mtfTone, summarizeMtf, type MtfRow } from "../../src/services/mtf.ts";
import type { Bias, TechnicalReport } from "../../src/engine/index.ts";
import type { TimeframeLabel } from "../../src/timeframes.ts";

const row = (tf: TimeframeLabel, bias: Bias | null, net = bias === "BULLISH" ? 4 : bias === "BEARISH" ? -4 : 0): MtfRow =>
  bias ? { tf, state: "OK", bias, net, trend: bias === "BULLISH" ? "UPTREND" : bias === "BEARISH" ? "DOWNTREND" : "RANGE", plan: null } : { tf, state: "LOADING", bias: null, net: null, trend: null, plan: null };

test("a BUY with the nearest longer frame bullish is ALIGNED and not blocked", () => {
  const s = summarizeMtf("15m", "BULL", [row("1h", "BULLISH"), row("4h", "BULLISH")]);
  assert.equal(s.verdict, "ALIGNED");
  assert.equal(s.blocks, false);
  assert.equal(s.htf?.tf, "1h");
  assert.deepEqual([s.agree, s.oppose, s.neutral], [2, 0, 0]);
  assert.match(s.message, /1h is BULLISH .* with the higher-timeframe trend/);
});

test("a BUY against the nearest longer frame is a CONFLICT and is blocked; the SELL mirror too", () => {
  const b = summarizeMtf("15m", "BULL", [row("1h", "BEARISH"), row("4h", "BULLISH")]);
  assert.equal(b.verdict, "CONFLICT");
  assert.equal(b.blocks, true);
  assert.match(b.message, /1h is BEARISH \(net -4\): a BUY on 15m is against/);
  const s = summarizeMtf("15m", "BEAR", [row("1h", "BULLISH")]);
  assert.equal(s.verdict, "CONFLICT");
  assert.match(s.message, /a SELL on 15m/);
});

test("a sideways nearest frame: the longer ones decide (support -> ALIGNED, against -> MIXED, nothing -> NEUTRAL)", () => {
  assert.equal(summarizeMtf("15m", "BULL", [row("1h", "NEUTRAL"), row("4h", "BULLISH")]).verdict, "ALIGNED");
  assert.equal(summarizeMtf("15m", "BULL", [row("1h", "NEUTRAL"), row("4h", "BEARISH")]).verdict, "MIXED");
  const n = summarizeMtf("15m", "BULL", [row("1h", "NEUTRAL")]);
  assert.equal(n.verdict, "NEUTRAL");
  assert.equal(n.blocks, false);
});

test("the nearest frame agrees but more longer frames are against -> MIXED (a warning, not a block)", () => {
  const s = summarizeMtf("15m", "BULL", [row("1h", "BULLISH"), row("4h", "BEARISH"), row("Daily", "BEARISH")]);
  assert.equal(s.verdict, "MIXED");
  assert.equal(s.blocks, false);
});

test("only frames LONGER than the entry frame count", () => {
  const s = summarizeMtf("15m", "BULL", [row("5m", "BEARISH"), row("15m", "BEARISH"), row("1h", "BULLISH")]);
  assert.equal(s.verdict, "ALIGNED");
  assert.equal(s.agree + s.oppose + s.neutral, 1);
});

test("missing data never blocks: loading frames, no rows, no direction, nothing above Weekly", () => {
  assert.equal(summarizeMtf("15m", "BULL", [row("1h", null)]).verdict, "NO_DATA");
  assert.equal(summarizeMtf("15m", "BULL", []).verdict, "NO_DATA");
  assert.equal(summarizeMtf("15m", null, [row("1h", "BEARISH")]).verdict, "NO_DATA");
  const w = summarizeMtf("Weekly", "BULL", [row("Weekly", "BEARISH")]);
  assert.equal(w.verdict, "NO_HTF");
  for (const v of [w, summarizeMtf("15m", "BULL", [])]) assert.equal(v.blocks, false);
});

test("mtfRow: from a report, from nothing (loading), after a failed request, and from too little data", () => {
  const rep = { status: "OK", bias: "BEARISH", confluence: { net: -5, score: 5, items: [] }, structure: { trend: "DOWNTREND" }, plan: { direction: "BEAR" } } as unknown as TechnicalReport;
  assert.deepEqual(mtfRow("1h", rep), { tf: "1h", state: "OK", bias: "BEARISH", net: -5, trend: "DOWNTREND", plan: "BEAR" });
  assert.equal(mtfRow("1h", null).state, "LOADING");
  assert.equal(mtfRow("1h", null, "ERROR").state, "ERROR");
  assert.equal(mtfRow("1h", { status: "INSUFFICIENT_DATA" } as unknown as TechnicalReport).state, "ERROR");
});

test("framesToConfirm: what was picked above the entry frame plus the frame a trader checks next", () => {
  assert.deepEqual(framesToConfirm("15m", ["1m", "15m", "30m", "4h"]), ["30m", "1h", "4h"]);
  assert.deepEqual(framesToConfirm("15m", ["15m"]), ["1h"]);
  assert.deepEqual(framesToConfirm("Daily", ["Daily", "4h"]), ["Weekly"]);
  assert.deepEqual(framesToConfirm("Weekly", ["Weekly"]), []);
});

test("tones", () => {
  assert.deepEqual((["ALIGNED", "CONFLICT", "MIXED", "NEUTRAL", "NO_DATA", "NO_HTF"] as const).map(mtfTone), ["good", "bad", "warn", "warn", "info", "info"]);
});
