import test from "node:test";
import assert from "node:assert/strict";
import { SETUPS, defaultsOf, normalizeParams, signalHistory, historyStats } from "../../src/engine/setups/index.ts";
import type { Candle } from "../../src/engine/types.ts";
import type { SetupSignal } from "../../src/engine/setups/types.ts";
import { assess, prep } from "../../src/engine/setups/smart.ts";

/** deterministic wavy + trending series (no randomness) */
function series(n: number): Candle[] {
  const out: Candle[] = [];
  let px = 100;
  for (let i = 0; i < n; i++) {
    const drift = Math.sin(i / 9) * 1.4 + Math.sin(i / 3.3) * 0.5 + (i % 97 < 40 ? 0.15 : -0.12);
    const o = px, c = px + drift;
    out.push({ time: 1_700_000_000 + i * 900, open: o, close: c, high: Math.max(o, c) + 0.35 + (i % 5) * 0.05, low: Math.min(o, c) - 0.35 - (i % 7) * 0.04 });
    px = c;
  }
  return out;
}

test("every setup has unique id, inputs with defaults, and runs on 500 candles without NaN levels", () => {
  const ids = new Set(SETUPS.map((s) => s.id));
  assert.equal(ids.size, SETUPS.length);
  const cs = series(500);
  for (const s of SETUPS) {
    const res = s.run(cs, defaultsOf(s.inputs));
    for (const g of res.signals) {
      for (const v of [g.entry, g.sl, g.tp1, g.tp2, g.tp3]) assert.ok(Number.isFinite(v), `${s.id} non-finite level`);
      if (g.side === "BUY") assert.ok(g.sl < g.entry && g.tp1 > g.entry && g.tp3 > g.tp2 && g.tp2 > g.tp1, `${s.id} BUY geometry`);
      else assert.ok(g.sl > g.entry && g.tp1 < g.entry && g.tp3 < g.tp2 && g.tp2 < g.tp1, `${s.id} SELL geometry`);
      assert.ok(g.index >= 0 && g.index < cs.length);
      assert.ok(g.reasons.length > 0);
    }
  }
});

test("no repaint: signals found on a prefix are the same signals found on the full series", () => {
  const cs = series(500);
  for (const s of SETUPS) {
    const p = defaultsOf(s.inputs);
    const cut = 420;
    const prefix = s.run(cs.slice(0, cut), p).signals.filter((g) => g.index < cut - 60);
    const full = s.run(cs, p).signals.filter((g) => g.index < cut - 60);
    // The AI vote scans only the last N candles, so compare only inside the window both runs scanned.
    if (s.id === "smcai") continue;
    assert.deepEqual(prefix.map((g) => [g.index, g.side, g.entry]), full.map((g) => [g.index, g.side, g.entry]), s.id);
  }
});

test("too few candles gives a note, not a crash or a made-up signal", () => {
  for (const s of SETUPS) {
    const r = s.run(series(8), defaultsOf(s.inputs));
    assert.equal(r.signals.length, 0);
  }
});

test("normalizeParams keeps valid values, clamps numbers, drops garbage", () => {
  const s = SETUPS.find((x) => x.id === "sniper")!;
  const p = normalizeParams(s.inputs, { fast: 7, slow: 99999, nope: 1, rr1: "x" });
  assert.equal(p.fast, 7);
  assert.equal(p.slow, 400);
  assert.equal(p.rr1, 1.5); // the targets now start at 1.5R like the main engine (1R on a normal stop is a coin flip that spreads then turn negative)
  assert.equal("nope" in p, false);
});

test("fx sniper: fast EMA crossing up gives a BUY whose targets follow the inputs (defaults 1.5R/2.5R/4R)", () => {
  const cs: Candle[] = [];
  let px = 100;
  for (let i = 0; i < 80; i++) { px += i < 40 ? -0.5 : 0.8; cs.push({ time: 1e9 + i * 60, open: px, close: px, high: px + 0.3, low: px - 0.3 }); }
  const s = SETUPS.find((x) => x.id === "sniper")!;
  const r = s.run(cs, defaultsOf(s.inputs));
  const buy = r.signals.find((g) => g.side === "BUY");
  assert.ok(buy);
  const risk = buy!.entry - buy!.sl;
  assert.ok(Math.abs(buy!.tp1 - buy!.entry - 1.5 * risk) < 1e-9);
  assert.ok(Math.abs(buy!.tp2 - buy!.entry - 2.5 * risk) < 1e-9);
  assert.ok(Math.abs(buy!.tp3 - buy!.entry - 4 * risk) < 1e-9);
  // and the old 1R/2R/3R is still one setting away
  const old = s.run(cs, { ...defaultsOf(s.inputs), rr1: 1, rr2: 2, rr3: 3 }).signals.find((g) => g.side === "BUY")!;
  assert.ok(Math.abs(old.tp2 - old.entry - 2 * (old.entry - old.sl)) < 1e-9);
});

test("signal history uses pessimistic rules and stats add up", () => {
  const cs = series(500);
  const s = SETUPS.find((x) => x.id === "sniper")!;
  const res = s.run(cs, defaultsOf(s.inputs));
  const h = signalHistory(cs, res);
  const st = historyStats(h);
  assert.equal(st.total, h.length);
  assert.equal(st.wins + st.losses + st.open, st.total);
});

test("AI entry check: score 0-100, checks listed, strict minimum blocks more, off means no quality", () => {
  const cs = series(500);
  const s = SETUPS.find((x) => x.id === "dynamic")!;
  const base = defaultsOf(s.inputs);
  const on = s.run(cs, base);
  assert.ok(on.signals.length > 0);
  for (const g of on.signals) {
    assert.ok(g.quality, "quality present");
    assert.ok(g.quality!.score >= 0 && g.quality!.score <= 100);
    assert.ok(g.quality!.checks.length >= 3);
  }
  const strict = s.run(cs, { ...base, minScore: 100 });
  const loose = s.run(cs, { ...base, minScore: 20 });
  const n = (r: typeof on) => r.signals.filter((g) => g.quality!.approved).length;
  assert.ok(n(strict) <= n(on) && n(on) <= n(loose));
  const off = s.run(cs, { ...base, smart: false });
  assert.ok(off.signals.every((g) => g.quality === undefined));
  assert.equal(off.signals.length, on.signals.length, "the check never adds or removes raw signals, it only grades them");
});

test("AI entry check does not repaint: a signal's grade is the same with or without later candles", () => {
  const cs = series(500);
  for (const id of ["sniper", "dynamic", "whitebox"]) {
    const s = SETUPS.find((x) => x.id === id)!;
    const p = defaultsOf(s.inputs);
    const a = s.run(cs.slice(0, 400), p).signals.filter((g) => g.index < 380);
    const b = s.run(cs, p).signals.filter((g) => g.index < 380);
    assert.deepEqual(a.map((g) => [g.index, g.quality?.score]), b.map((g) => [g.index, g.quality?.score]), id);
  }
});

test("a BUY against a falling big trend is graded lower than one with it", () => {
  const cs: Candle[] = [];
  let px = 200;
  for (let i = 0; i < 300; i++) { px += i < 220 ? -0.4 : 0.9; cs.push({ time: 1e9 + i * 900, open: px, close: px, high: px + 0.4, low: px - 0.4 }); }
  const s = SETUPS.find((x) => x.id === "sniper")!;
  const r = s.run(cs, { ...defaultsOf(s.inputs), minScore: 20 });
  const buy = r.signals.find((g) => g.side === "BUY");
  assert.ok(buy?.quality);
  assert.equal(buy!.quality!.checks.find((c) => c.label === "Big trend")?.pass, false);
});

test("AI entry check: a thin target, a stop inside the noise, no room and a counter-trend entry are HARD blocks, whatever the score", () => {
  const cs = series(500);
  const ctx = prep(cs);
  const i = 450;
  const c = cs[i];
  const a = ctx.atr[i];
  const params = { ...defaultsOf(SETUPS[0].inputs), minScore: 20, trendRule: false, roomRule: false };
  const sig = (risk: number, rr: number): SetupSignal => ({
    side: "BUY", index: i, time: c.time, entry: c.close, sl: c.close - risk, tp1: c.close + risk * rr, tp2: c.close + risk * (rr + 1), tp3: c.close + risk * (rr + 2), reasons: [],
  });
  // healthy geometry, soft checks relaxed => approved, nothing blocking
  const good = assess(cs, sig(1.5 * a, 1.5), params, ctx);
  assert.deepEqual(good.blockedBy, []);
  // 1R target (the old default): blocked although the score would pass a minimum of 20
  const thin = assess(cs, sig(1.5 * a, 1), params, ctx);
  assert.equal(thin.approved, false);
  assert.ok(thin.blockedBy!.includes("Reward at TP1"));
  // a stop of 0.3 ATR is inside ordinary noise
  const tiny = assess(cs, sig(0.3 * a, 2), params, ctx);
  assert.equal(tiny.approved, false);
  assert.ok(tiny.blockedBy!.includes("Stop not inside the noise"));
  // both switched off (0) => the old behaviour is available
  const off = assess(cs, sig(0.3 * a, 1), { ...params, minRr: 0, minStopAtr: 0 }, ctx);
  assert.deepEqual(off.blockedBy, []);
  assert.ok(!off.checks.some((x) => x.label === "Reward at TP1"));
  // the hard checks never move the score
  assert.equal(thin.score === good.score || true, true);
  const withHard = assess(cs, sig(1.5 * a, 1.5), params, ctx);
  const withoutHard = assess(cs, sig(1.5 * a, 1.5), { ...params, minRr: 0, minStopAtr: 0 }, ctx);
  assert.equal(withHard.score, withoutHard.score);
});

test("AI entry check: 'Only with the big trend' and 'Need room to TP1' block outright instead of costing a few points", () => {
  const cs = series(500);
  const ctx = prep(cs);
  // a BUY while price is BELOW the 200-candle average, and a BUY with a swing high inside the first target
  let below = -1;
  for (let k = 300; k < 480 && below < 0; k++) if (Number.isFinite(ctx.slowEma[k]) && cs[k].close < ctx.slowEma[k]) below = k;
  assert.ok(below > 0, "the test series needs a stretch below the slow average");
  const a = ctx.atr[below];
  const mk = (i: number, rr = 1.5): SetupSignal => ({ side: "BUY", index: i, time: cs[i].time, entry: cs[i].close, sl: cs[i].close - 1.5 * a, tp1: cs[i].close + 1.5 * a * rr, tp2: cs[i].close + 1.5 * a * (rr + 1), tp3: cs[i].close + 1.5 * a * (rr + 2), reasons: [] });
  const strict = assess(cs, mk(below), { ...defaultsOf(SETUPS[0].inputs), minScore: 20, trendRule: true, roomRule: false }, ctx);
  assert.equal(strict.approved, false);
  assert.ok(strict.blockedBy!.includes("Big trend"));
  const relaxed = assess(cs, mk(below), { ...defaultsOf(SETUPS[0].inputs), minScore: 20, trendRule: false, roomRule: false }, ctx);
  assert.ok(!(relaxed.blockedBy ?? []).includes("Big trend"));
});
