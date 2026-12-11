import { test } from "node:test";
import assert from "node:assert/strict";
import { CURRENT, OLD, WIDER, compare, toMarkdown, type Series } from "../../tools/backtest-compare.ts";
import { randomWalk } from "../engine/helpers.ts";

const series = (): Series[] =>
  [1, 2, 3, 4].map((seed) => ({ asset: "XAUUSD" as const, tf: "15m", candles: randomWalk(seed, 900, { start: 4000, vol: 6, drift: (seed % 3 - 1) * 0.15 } as never) }));

test("the comparison pools every series per geometry; the old geometry fires far more signals than the current one", () => {
  const rows = compare(series(), [OLD, CURRENT, WIDER]);
  assert.deepEqual(rows.map((r) => r.config), [OLD.name, CURRENT.name, WIDER.name]);
  for (const r of rows) {
    assert.ok(r.signals > 0 && r.closed > 0, r.config);
    assert.ok(r.closed <= r.signals, "a trade can only close after it was signalled");
    assert.ok(r.winRate !== null && r.winRate >= 0 && r.winRate <= 1);
    assert.ok(r.expectancyR !== null && Number.isFinite(r.expectancyR));
    assert.ok(r.stdErr !== null && r.stdErr > 0);
    assert.ok(r.maxDrawdownR >= 0);
  }
  assert.ok(rows[0].signals > rows[1].signals * 1.5, `old ${rows[0].signals} vs current ${rows[1].signals}`);
});

test("the comparison is deterministic and survives empty input", () => {
  assert.deepEqual(compare(series(), [CURRENT]), compare(series(), [CURRENT]));
  const empty = compare([], [OLD]);
  assert.deepEqual(empty, [{ config: OLD.name, signals: 0, closed: 0, winRate: null, expectancyR: null, stdErr: null, profitFactor: null, maxDrawdownR: 0 }]);
});

test("the markdown report has the table and the honesty note", () => {
  const rows = compare(series(), [OLD, CURRENT]);
  const md = toMarkdown(rows, { assets: ["XAUUSD"], tfs: ["15m"], target: 1, series: 4, candles: 3600 });
  assert.match(md, /^## Engine backtest: old vs current signal geometry/);
  assert.match(md, /\| Geometry \| Signals \| Closed \| Win rate \| Expectancy \(R\) \| ± std err \|/);
  assert.ok(md.includes(OLD.name) && md.includes(CURRENT.name));
  assert.match(md, /do not prove an edge/);
  assert.match(md, /4 series, 3600 candles/);
});
