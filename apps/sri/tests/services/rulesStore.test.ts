import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeState, sanitizeFunded, DEFAULT_RULES, DEFAULT_INPUTS, n, lastDays } from "../../src/services/rulesStore.ts";

test("garbage in storage gives the defaults, never a crash", () => {
  for (const bad of [null, undefined, 5, "x", [], { inputs: 3, rules: "no", checks: 9, funded: "z" }]) {
    const s = sanitizeState(bad, "2026-10-31");
    assert.deepEqual(s.inputs, DEFAULT_INPUTS);
    assert.ok(s.rules.length > 0);
    assert.equal(s.funded, null);
  }
  assert.deepEqual(sanitizeState(null).rules, DEFAULT_RULES);
});

test("ticks only count for the same day and only for rules that still exist", () => {
  const rules = [{ id: "a", text: "A" }, { id: "b", text: "B" }];
  assert.deepEqual(sanitizeState({ rules, checks: { day: "2026-10-31", ids: ["a", "zz", 3] } }, "2026-10-31").checks.ids, ["a"]);
  assert.deepEqual(sanitizeState({ rules, checks: { day: "2026-10-30", ids: ["a"] } }, "2026-10-31").checks.ids, []);
});

test("user rules: user can empty the list and it stays empty; long text is cut", () => {
  assert.deepEqual(sanitizeState({ rules: [] }).rules, []);
  assert.equal(sanitizeState({ rules: [{ id: "x", text: "y".repeat(999) }] }).rules[0].text.length, 200);
});

test("funded numbers outside a sane range are dropped", () => {
  const f = sanitizeFunded({ accountSize: -5, profitTargetPct: 10, dailyLossPct: 500, drawdownType: "x", otherRules: ["a", 1] });
  assert.equal(f!.accountSize, null); assert.equal(f!.profitTargetPct, 10); assert.equal(f!.dailyLossPct, null); assert.equal(f!.drawdownType, "unknown"); assert.deepEqual(f!.otherRules, ["a"]);
  assert.equal(sanitizeFunded(null), null);
});

test("typed numbers: commas ok, empty is NaN", () => {
  assert.equal(n("1,000"), 1000); assert.ok(Number.isNaN(n(""))); assert.ok(Number.isNaN(n("abc")));
});

test("trade log belongs to one day; history keeps only sane entries and the last 14 days", () => {
  assert.deepEqual(sanitizeState({ log: { day: "2026-10-31", usd: [10, -5, "x", NaN, 1e12] } }, "2026-10-31").log.usd, [10, -5]);
  assert.deepEqual(sanitizeState({ log: { day: "2026-10-30", usd: [10] } }, "2026-10-31").log.usd, []);
  const hist: any = { "bad": { done: 1, total: 2 }, "2026-10-01": { done: 3, total: 2 }, "2026-10-02": { done: 2, total: 4 }, "2026-10-03": { done: 0, total: 0 } };
  assert.deepEqual(sanitizeState({ history: hist }).history, { "2026-10-02": { done: 2, total: 4 } });
  const many: any = {}; for (let d = 1; d <= 20; d++) many[`2026-09-${String(d).padStart(2, "0")}`] = { done: 1, total: 1 };
  assert.equal(Object.keys(sanitizeState({ history: many }).history).length, 14);
});

test("last 7 days: oldest first, today last, month borders handled, missing days are null", () => {
  const r = lastDays({ "2026-11-01": { done: 3, total: 4 }, "2026-10-30": { done: 1, total: 1 } }, "2026-11-02", 7);
  assert.equal(r.length, 7);
  assert.equal(r[6].day, "2026-11-02"); assert.equal(r[0].day, "2026-10-27");
  assert.equal(r.find((x) => x.day === "2026-11-01")!.pct, 75);
  assert.equal(r.find((x) => x.day === "2026-10-30")!.pct, 100);
  assert.equal(r[6].pct, null);
});

import { sanitizeState as sanitizeNew } from "../../src/services/rulesStore.ts";
test("sanitizeState keeps good pnlDays/mood/cooldown and drops junk", () => {
  const s = sanitizeNew({ pnlDays: { "2026-10-01": 12.5, bad: 3, "2026-10-02": "x" }, mood: { day: "2026-10-31", v: "angry" }, cooldownUntil: 1.7e12 }, "2026-10-31");
  assert.deepEqual(s.pnlDays, { "2026-10-01": 12.5 });
  assert.equal(s.mood.v, "angry");
  assert.equal(s.cooldownUntil, 1.7e12);
  const t = sanitizeNew({ mood: { day: "2026-10-30", v: "calm" }, cooldownUntil: -5 }, "2026-10-31");
  assert.equal(t.mood.v, null);
  assert.equal(t.cooldownUntil, 0);
});
