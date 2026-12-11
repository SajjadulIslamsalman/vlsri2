import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_OPTIONS, analyzeMarket, efficiencyRatio, scoreBias } from "../../src/engine/index.ts";
import type { BiasInput, StructureEvent, SweepEvent } from "../../src/engine/index.ts";
import { PERMISSIVE, randomWalk } from "./helpers.ts";

/**
 * The anti-false-signal gates. Each test pins ONE rule that exists because the engine used to issue signals it should not have
 * (measured on a market with no edge at all, where every signal is by definition a false one).
 */

const opts = { ...DEFAULT_OPTIONS, decimals: 2 };
const base: BiasInput = { trend: 0, lastEvent: null, lastIndex: 100, price: 110, emaFast: null, emaSlow: null, rsi: null, sweeps: [], opts };
const sweep = (over: Partial<SweepEvent> = {}): SweepEvent => ({ direction: "BULL", index: 98, time: 0, level: 100, swingIndex: 90, ...over });
const event = (over: Partial<StructureEvent> = {}): StructureEvent => ({ type: "BOS", direction: "BULL", index: 99, time: 0, level: 100, swingIndex: 90, ...over });

test("efficiencyRatio: a straight line is 1, a zig-zag is near 0, too little data or a flat price is null", () => {
  assert.equal(efficiencyRatio(Array.from({ length: 30 }, (_, i) => 100 + i), 20), 1);
  const zig = Array.from({ length: 30 }, (_, i) => 100 + (i % 2));
  assert.ok((efficiencyRatio(zig, 20) as number) <= 0.06);
  assert.equal(efficiencyRatio([1, 2, 3], 20), null);
  assert.equal(efficiencyRatio(Array.from({ length: 30 }, () => 5), 20), null);
});

test("momentum: the EMA stack and the RSI half-line describe the same thing and earn ONE point together", () => {
  const both = scoreBias({ ...base, trend: 1, emaFast: 105, emaSlow: 100, rsi: 60 });
  // trend +2, EMA +1, RSI +1, correction -1
  assert.equal(both.net, 3);
  assert.ok(both.items.some((i) => /counted once/.test(i.label)));
  const emaOnly = scoreBias({ ...base, trend: 1, emaFast: 105, emaSlow: 100, rsi: 75 }); // RSI stretched: scores 0 and warns
  assert.equal(emaOnly.net, 3);
  assert.ok(!emaOnly.items.some((i) => /counted once/.test(i.label)));
  const bear = scoreBias({ ...base, trend: -1, price: 90, emaFast: 95, emaSlow: 100, rsi: 40 });
  assert.equal(bear.net, -3);
});

test("a sweep whose level was later closed through does not vote; a live one still does", () => {
  assert.equal(scoreBias({ ...base, sweeps: [sweep()] }).net, 1);
  assert.equal(scoreBias({ ...base, sweeps: [sweep({ failed: true })] }).net, 0);
  assert.equal(scoreBias({ ...base, sweeps: [sweep({ direction: "BEAR" })] }).net, -1);
});

test("a structure break made by a small candle (no displacement) earns no point and says so", () => {
  assert.equal(scoreBias({ ...base, lastEvent: event() }).net, 1);
  const small = scoreBias({ ...base, lastEvent: event(), lastEventDisplaced: false });
  assert.equal(small.net, 0);
  assert.ok(small.warnings.some((w) => /no displacement/.test(w)));
});

test("choppy market: a plan the permissive engine would issue is withheld, and the report says why", () => {
  let checked = 0;
  for (let seed = 1; seed <= 500 && checked < 4; seed++) {
    const c = randomWalk(seed, 300, { vol: 7 });
    const loose = analyzeMarket(c, { ...PERMISSIVE });
    if (!loose.plan || (loose.regime?.efficiency ?? 1) >= 0.25) continue;
    const strict = analyzeMarket(c, { ...PERMISSIVE, minEfficiencyRatio: 0.25 });
    assert.equal(strict.plan, null, `seed ${seed}`);
    assert.ok(strict.noTradeReasons.some((r) => /Choppy market/.test(r)), `seed ${seed}: ${strict.noTradeReasons.join(" | ")}`);
    assert.equal(strict.regime?.state, "CHOPPY");
    checked++;
  }
  assert.ok(checked >= 3, `only ${checked} choppy-with-plan markets found`);
});

test("the FINAL score is gated: no plan survives below minFinalScore, and a withdrawn plan says why", () => {
  let withdrawn = 0;
  let kept = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const c = randomWalk(seed, 300, { vol: 7 });
    const loose = analyzeMarket(c, { ...PERMISSIVE, minFinalScore: 0 });
    const strict = analyzeMarket(c, { ...PERMISSIVE, minFinalScore: 6 });
    if (strict.plan) {
      kept++;
      const sgn = strict.plan.direction === "BULL" ? 1 : -1;
      assert.ok(strict.confluence.net * sgn >= 6, `seed ${seed}: net ${strict.confluence.net}`);
    }
    if (loose.plan && !strict.plan) {
      withdrawn++;
      assert.ok(strict.noTradeReasons.some((r) => /plan is withdrawn/.test(r)), `seed ${seed}: ${strict.noTradeReasons.join(" | ")}`);
      assert.deepEqual(strict.warnings.filter((w) => /Nearest opposing level/.test(w)), [], "a withdrawn plan leaves none of its own warnings behind");
    }
  }
  assert.ok(withdrawn >= 5 && kept >= 3, `withdrawn ${withdrawn}, kept ${kept}`);
});

test("defaults: every plan on 250 random markets passes the final-score, regime and fresh-zone rules", () => {
  let plans = 0;
  for (let seed = 1; seed <= 250; seed++) {
    const rep = analyzeMarket(randomWalk(seed * 3, 400, { vol: 7 }));
    if (!rep.plan) continue;
    plans++;
    const sgn = rep.plan.direction === "BULL" ? 1 : -1;
    assert.ok(rep.confluence.net * sgn >= DEFAULT_OPTIONS.minFinalScore, `seed ${seed}: final net ${rep.confluence.net}`);
    assert.ok((rep.regime?.efficiency ?? 1) >= DEFAULT_OPTIONS.minEfficiencyRatio, `seed ${seed}: efficiency ${rep.regime?.efficiency}`);
    assert.ok(!/already retested/.test(rep.plan.basis), `seed ${seed}: entry zone was already retested`);
  }
  assert.ok(plans >= 3, `vacuous: only ${plans} plans`);
});

test("defaults are selective: on a market with no edge a plan exists on only a small share of bars", () => {
  let windows = 0;
  let withPlan = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const c = randomWalk(seed * 11, 700, { vol: 7 });
    for (let t = 150; t < 700; t += 5) {
      const rep = analyzeMarket(c.slice(0, t));
      if (rep.status !== "OK") continue;
      windows++;
      if (rep.plan) withPlan++;
    }
  }
  const share = withPlan / windows;
  assert.ok(share < 0.12, `${(share * 100).toFixed(1)}% of bars had a plan - the gates are too loose (it was ~39% before they existed)`);
});

test("displacement: with an impossible bar no structure break earns a point, with 0 (off) some do", () => {
  let off = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const c = randomWalk(seed, 300, { vol: 7 });
    const strict = analyzeMarket(c, { ...PERMISSIVE, displacementAtr: 100 });
    assert.ok(!strict.confluence.items.some((i) => /^Recent (BOS|CHOCH)/.test(i.label)), `seed ${seed}`);
    const loose = analyzeMarket(c, { ...PERMISSIVE, displacementAtr: 0 });
    if (loose.confluence.items.some((i) => /^Recent (BOS|CHOCH)/.test(i.label))) off++;
  }
  assert.ok(off >= 3, `vacuous: only ${off} markets had a recent break`);
});

test("new options are validated: junk falls back to the defaults, never throws", () => {
  const rep = analyzeMarket(randomWalk(5, 300), {
    minFinalScore: -3, minEfficiencyRatio: 7, regimeBars: 0, requireFreshZone: "yes" as never, minSrEntryTouches: NaN, displacementAtr: -1,
  });
  assert.equal(rep.params.minFinalScore, DEFAULT_OPTIONS.minFinalScore);
  assert.equal(rep.params.minEfficiencyRatio, DEFAULT_OPTIONS.minEfficiencyRatio);
  assert.equal(rep.params.regimeBars, DEFAULT_OPTIONS.regimeBars);
  assert.equal(rep.params.requireFreshZone, DEFAULT_OPTIONS.requireFreshZone);
  assert.equal(rep.params.minSrEntryTouches, DEFAULT_OPTIONS.minSrEntryTouches);
  assert.equal(rep.params.displacementAtr, DEFAULT_OPTIONS.displacementAtr);
});
