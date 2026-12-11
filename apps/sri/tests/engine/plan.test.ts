import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_OPTIONS, buildPlan, decimalsForPrice, pickTargets, roundTo } from "../../src/engine/index.ts";
import type { Direction, EngineOptions, Zone } from "../../src/engine/index.ts";

/**
 * The geometry the engine used before it was made realistic (half-ATR stop floor, fixed 1R/2R/3R targets, no structure
 * levels). The mechanics tests below pin exact numbers with it; the NEW defaults have their own tests at the bottom.
 */
const legacy: EngineOptions = { ...DEFAULT_OPTIONS, decimals: 2, rr: [1, 2, 3], slBufferAtr: 0.25, minRiskAtr: 0.5, minTp1R: 0, blockedRoomR: 0, maxEntryDistAtr: 2.5 };
const opts: EngineOptions = legacy;

function zone(p: Partial<Zone> & { top: number; bottom: number; direction: Direction }): Zone {
  return {
    kind: "OB",
    anchor: p.direction === "BULL" ? p.bottom : p.top,
    index: 90,
    time: 0,
    originIndex: 88,
    originTime: 0,
    broken: false,
    ...p,
  };
}

test("long: LIMIT at the zone midpoint, stop beyond the anchor, 1R/2R/3R targets", () => {
  const z = zone({ direction: "BULL", top: 98, bottom: 96, anchor: 95.5 });
  const r = buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [z], barCount: 100, opts });
  assert.ok(r.plan);
  const p = r.plan;
  assert.equal(p.orderType, "LIMIT");
  assert.equal(p.entry, 97);
  assert.equal(p.stopLoss, 95); // 95.5 - 0.25 x 2
  assert.equal(p.risk, 2);
  assert.equal(p.riskAtr, 1);
  assert.deepEqual(p.takeProfits, [99, 101, 103]);
  assert.deepEqual(p.rr, [1, 2, 3]);
  assert.match(p.invalidation, /below 95.5/);
});

test("long: price already inside the zone => MARKET entry at the last close", () => {
  const z = zone({ direction: "BULL", top: 98, bottom: 96, anchor: 95.5 });
  const r = buildPlan({ direction: "BULL", price: 97.4, atr: 2, zones: [z], barCount: 100, opts });
  assert.equal(r.plan?.orderType, "MARKET");
  assert.equal(r.plan?.entry, 97.4);
  assert.ok(r.plan!.stopLoss < 97.4);
});

test("short is the exact mirror of long", () => {
  const z = zone({ direction: "BEAR", top: 104, bottom: 102, anchor: 104.5 });
  const r = buildPlan({ direction: "BEAR", price: 100, atr: 2, zones: [z], barCount: 100, opts });
  const p = r.plan!;
  assert.equal(p.orderType, "LIMIT");
  assert.equal(p.entry, 103);
  assert.equal(p.stopLoss, 105); // 104.5 + 0.25 x 2
  assert.deepEqual(p.takeProfits, [101, 99, 97]);
  assert.match(p.invalidation, /above 104.5/);
});

test("a stop that is too tight is pushed out to minRiskAtr x ATR", () => {
  // zone is a thin sliver right under price: structural stop would be < 0.5 ATR away
  const z = zone({ direction: "BULL", top: 99.9, bottom: 99.6, anchor: 99.6 });
  const p = buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [z], barCount: 100, opts }).plan!;
  assert.equal(p.entry, 99.75);
  assert.equal(p.riskAtr, 0.5);
  assert.equal(p.stopLoss, 98.75);
});

test("rejects: too far away, stop too wide, broken zone, wrong side, no zone", () => {
  const far = zone({ direction: "BULL", top: 91, bottom: 89, anchor: 88.5 });
  const rFar = buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [far], barCount: 100, opts });
  assert.equal(rFar.plan, null);
  assert.match(rFar.reason!, /away/);

  // entry (midpoint 98.75) is only 0.6 ATR away, but the structural anchor is far below it
  const wide = zone({ direction: "BULL", top: 99.5, bottom: 98, anchor: 90 });
  const rWide = buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [wide], barCount: 100, opts });
  assert.equal(rWide.plan, null);
  assert.match(rWide.reason!, /risk too large/);

  const broken = zone({ direction: "BULL", top: 98, bottom: 96, anchor: 95.5, broken: true });
  assert.equal(buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [broken], barCount: 100, opts }).plan, null);

  const above = zone({ direction: "BULL", top: 112, bottom: 110, anchor: 109 }); // demand zone above price: unusable for a long
  assert.equal(buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [above], barCount: 100, opts }).plan, null);

  const none = buildPlan({ direction: "BEAR", price: 100, atr: 2, zones: [], barCount: 100, opts });
  assert.equal(none.plan, null);
  assert.match(none.reason!, /No unbroken supply zone/);

  assert.equal(buildPlan({ direction: "BULL", price: 100, atr: 0, zones: [], barCount: 100, opts }).plan, null);
});

test("best zone wins (order block > FVG, untested > retested); distance only breaks ties; a wide stop falls through to the next zone", () => {
  const ob = zone({ kind: "OB", direction: "BULL", top: 98, bottom: 96, anchor: 95.5 });
  const fvg = zone({ kind: "FVG", direction: "BULL", top: 98, bottom: 96, anchor: 95.5 });
  assert.equal(buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [fvg, ob], barCount: 100, opts }).zone?.kind, "OB");

  // quality beats proximity: a nearer gap no longer displaces the order block (it used to, which made "a zone exists" mean "enter near price")
  const nearer = zone({ kind: "FVG", direction: "BULL", top: 99, bottom: 98, anchor: 97.8 });
  assert.equal(buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [ob, nearer], barCount: 100, opts }).zone?.kind, "OB");

  // equal quality: the nearer one wins
  const nearerOb = zone({ kind: "OB", direction: "BULL", top: 99, bottom: 98, anchor: 97.8 });
  assert.equal(buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [ob, nearerOb], barCount: 100, opts }).zone?.top, 99);

  // a zone that was already retested ranks below an untested one, even a farther one
  const retested = zone({ kind: "OB", direction: "BULL", top: 99, bottom: 98, anchor: 97.8, touchedIndex: 95 });
  assert.equal(buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [retested, ob], barCount: 100, opts }).zone?.top, 98);

  // the best zone needs an enormous stop => the next candidate is used instead of giving up
  const hugeStop = zone({ kind: "OB", direction: "BULL", top: 99, bottom: 98, anchor: 80 });
  const r = buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [hugeStop, fvg], barCount: 100, opts });
  assert.equal(r.zone?.kind, "FVG");
});

test("precision: all prices are rounded to `decimals`, ordering stays strict", () => {
  const o5: EngineOptions = { ...opts, decimals: 5 };
  const z = zone({ direction: "BULL", top: 1.0815, bottom: 1.0805, anchor: 1.0801 });
  const p = buildPlan({ direction: "BULL", price: 1.0845, atr: 0.002, zones: [z], barCount: 100, opts: o5 }).plan!;
  for (const v of [p.entry, p.stopLoss, ...p.takeProfits]) assert.equal(Number(v.toFixed(5)), v);
  assert.ok(p.stopLoss < p.entry && p.entry < p.takeProfits[0] && p.takeProfits[0] < p.takeProfits[1] && p.takeProfits[1] < p.takeProfits[2]);
});

test("coarse precision that would collapse the ordering produces NO plan instead of a broken one", () => {
  const o0: EngineOptions = { ...opts, decimals: 0 };
  const z = zone({ direction: "BULL", top: 100.4, bottom: 100.2, anchor: 100.1 });
  const r = buildPlan({ direction: "BULL", price: 100.6, atr: 0.2, zones: [z], barCount: 100, opts: o0 });
  assert.equal(r.plan, null);
});

test("roundTo / decimalsForPrice", () => {
  assert.equal(roundTo(1.005, 2), 1);
  assert.equal(roundTo(4012.3456, 2), 4012.35);
  assert.equal(roundTo(-1.2346, 3), -1.235);
  assert.equal(roundTo(1.005, 2), 1, "binary 1.005 is slightly below 1.005, so it rounds down (documented behaviour of toFixed)");
  assert.equal(decimalsForPrice(4012), 2);
  assert.equal(decimalsForPrice(150.2), 3);
  assert.equal(decimalsForPrice(42.5), 4);
  assert.equal(decimalsForPrice(1.0845), 5);
  assert.equal(decimalsForPrice(0), 2);
});


// ── the realistic defaults ────────────────────────────────────────────────────────────────────────────────────────────
const real: EngineOptions = { ...DEFAULT_OPTIONS, decimals: 2 };

test("defaults: the stop is at least one ATR from the entry and the first target offers at least 1.5R", () => {
  assert.equal(DEFAULT_OPTIONS.minRiskAtr, 1);
  assert.deepEqual(DEFAULT_OPTIONS.rr, [1.5, 2.5, 4]);
  // a thin zone right under price: the old defaults gave a 0.5 ATR stop and a 0.5 ATR first target
  const z = zone({ direction: "BULL", top: 99.9, bottom: 99.6, anchor: 99.6 });
  const p = buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [z], barCount: 100, opts: real }).plan!;
  assert.equal(p.entry, 99.75);
  assert.equal(p.riskAtr, 1);
  assert.equal(p.stopLoss, 97.75);
  assert.deepEqual(p.rr, [1.5, 2.5, 4]);
  assert.deepEqual(p.takeProfits, [102.75, 104.75, 107.75]);
  assert.deepEqual(p.tpSources, ["R", "R", "R"]);
});

test("targets sit just in front of the next opposing levels (long)", () => {
  const z = zone({ direction: "BULL", top: 98, bottom: 96, anchor: 96 });
  // entry 97, stop 95 (risk 2). Levels at 101 (2R), 104.2 (3.6R), 109 (6R). Buffer = 0.1 ATR = 0.2.
  const r = buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [z], barCount: 100, opts: real, levels: [109, 101, 104.2] });
  const p = r.plan!;
  assert.deepEqual(p.takeProfits, [100.8, 104, 108.8]);
  assert.deepEqual(p.tpSources, ["LEVEL", "LEVEL", "LEVEL"]);
  assert.ok(p.rr[0] >= 1.5 && p.rr[1] >= p.rr[0] + 0.5 && p.rr[2] >= p.rr[1] + 0.5);
});

test("targets: a level that is too close is skipped for TP1 and mentioned; with no level in reach the minimum multiple is used", () => {
  const z = zone({ direction: "BULL", top: 98, bottom: 96, anchor: 96 });
  // entry 97, risk 2. A level at 99.4 is 1.2R away: allowed (not blocked) but TP1 must be >= 1.5R, so TP1 is a multiple
  const p = buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [z], barCount: 100, opts: real, levels: [99.4] }).plan!;
  assert.deepEqual(p.takeProfits, [100, 102, 105]);
  assert.deepEqual(p.tpSources, ["R", "R", "R"]);
  assert.match(p.notes![0], /sits 1\.20R from entry, before TP1/);
});

test("no room to run: an opposing level closer than blockedRoomR rejects the setup with the reason", () => {
  const z = zone({ direction: "BULL", top: 98, bottom: 96, anchor: 96 });
  const r = buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [z], barCount: 100, opts: real, levels: [98.5] }); // 0.75R from the 97 entry
  assert.equal(r.plan, null);
  assert.match(r.reason!, /only 0\.75R from the entry .*no room to run/);
});

test("short: targets mirror the long case", () => {
  const z = zone({ direction: "BEAR", top: 104, bottom: 102, anchor: 104 });
  // entry 103, stop 105 (risk 2); levels below: 99 (2R), 96.2 (3.4R)
  const p = buildPlan({ direction: "BEAR", price: 100, atr: 2, zones: [z], barCount: 100, opts: real, levels: [96.2, 99] }).plan!;
  assert.deepEqual(p.takeProfits, [99.2, 96.4, 95]);
  assert.deepEqual(p.tpSources, ["LEVEL", "LEVEL", "R"]);
  assert.ok(p.takeProfits[0] > p.takeProfits[1] && p.takeProfits[1] > p.takeProfits[2]);
});

test("levels further than maxTargetAtr are ignored; levels on the wrong side of the entry never count", () => {
  const z = zone({ direction: "BULL", top: 98, bottom: 96, anchor: 96 });
  const p = buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [z], barCount: 100, opts: real, levels: [97 + 2 * 9, 90, 20] }).plan!; // 9 ATR away, below, far below
  assert.deepEqual(p.tpSources, ["R", "R", "R"]);
});

test("pickTargets: every target is at least half an R beyond the previous one, whatever the levels are", () => {
  const entry = 100, risk = 2, atr = 2;
  for (const levels of [[], [103.2, 103.3, 103.4], [101, 105, 105.1, 120], [140]]) {
    const t = pickTargets({ entry, risk, atr, long: true, levels, opts: real });
    if (t.blocked) continue;
    assert.ok(t.targets[0].r >= 1.5 - 1e-9);
    assert.ok(t.targets[1].r >= Math.max(2.5, t.targets[0].r + 0.5) - 1e-9);
    assert.ok(t.targets[2].r >= Math.max(4, t.targets[1].r + 0.5) - 1e-9);
  }
});

test("defaults: a limit zone more than 1.5 ATR from price is not offered (a signal far from the live price is stale before it is useful)", () => {
  assert.equal(DEFAULT_OPTIONS.maxEntryDistAtr, 1.5);
  const far = zone({ direction: "BULL", top: 96, bottom: 95, anchor: 94.5 });
  const r = buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [far], barCount: 100, opts: real }); // mid 95.5 = 2.25 ATR below
  assert.equal(r.plan, null);
  assert.match(r.reason!, /2\.25 ATR away \(limit 1\.5\)/);
  const near = zone({ direction: "BULL", top: 98.5, bottom: 97.5, anchor: 97 });
  assert.ok(buildPlan({ direction: "BULL", price: 100, atr: 2, zones: [near], barCount: 100, opts: real }).plan);
});
