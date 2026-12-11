import test from "node:test";
import assert from "node:assert/strict";
import { createPgPushStore } from "../../src/db/pushStore.ts";
import { createPushService } from "../../src/server/push.ts";
import type { SqlQuery } from "../../src/db/schemaSql.ts";

type Call = { sql: string; params?: unknown[] };
function fake(rowsFor: (sql: string) => any[] = () => []) {
  const calls: Call[] = [];
  const q: SqlQuery = async (sql, params) => { calls.push({ sql: sql.replace(/\s+/g, " ").trim(), params }); return { rows: rowsFor(sql) }; };
  return { q, calls };
}

test("pendingEntries reads the watch list, only unresolved rows of users that have a device", async () => {
  const T = Date.parse("2026-11-14T10:00:00Z");
  const { q, calls } = fake((sql) => /FROM push_watch w/.test(sql)
    ? [{ id: "7", user_id: "u1", asset: "XAUUSD", timeframe: "15m", entry_price: 100, stop_loss: 98, take_profit: 104, signal_at: new Date(T) }]
    : []);
  const store = createPgPushStore(q, () => T);
  const rows = await store.pendingEntries();
  assert.deepEqual(rows, [{ id: 7, userId: "u1", asset: "XAUUSD", timeframe: "15m", entryPrice: 100, stopLoss: 98, takeProfit: 104, createdAt: new Date(T) }]);
  const select = calls.find((c) => /FROM push_watch w/.test(c.sql))!.sql;
  assert.match(select, /w\.outcome IS NULL/);
  assert.match(select, /EXISTS \(SELECT 1 FROM push_tokens p WHERE p\.user_id = w\.user_id\)/);
  assert.doesNotMatch(select, /journal_entries/); // the legacy table is not the source any more
});

test("old rows are pruned at most once an hour", async () => {
  let t = 10 * 3_600_000;
  const { q, calls } = fake();
  const store = createPgPushStore(q, () => t);
  await store.pendingEntries();
  await store.pendingEntries();
  assert.equal(calls.filter((c) => /^DELETE FROM push_watch WHERE created_at/.test(c.sql)).length, 1);
  t += 3_600_001;
  await store.pendingEntries();
  assert.equal(calls.filter((c) => /^DELETE FROM push_watch WHERE created_at/.test(c.sql)).length, 2);
});

test("a failing prune never stops the pass", async () => {
  const calls: string[] = [];
  const q: SqlQuery = async (sql) => { calls.push(sql); if (/^\s*DELETE/.test(sql)) throw new Error("boom"); return { rows: [] }; };
  const store = createPgPushStore(q, () => 99 * 3_600_000);
  assert.deepEqual(await store.pendingEntries(), []);
});

test("setOutcome only ever flips a row that is still unresolved", async () => {
  const { q, calls } = fake();
  await createPgPushStore(q).setOutcome(7, "WIN");
  assert.deepEqual(calls[0].params, ["WIN", 7]);
  assert.match(calls[0].sql, /WHERE id = \$2 AND outcome IS NULL/);
});

test("replaceWatchList removes what the phone dropped, then adds the new ones without overwriting existing rows", async () => {
  const { q, calls } = fake();
  const store = createPgPushStore(q);
  await store.replaceWatchList("u1", [
    { id: "a", asset: "XAUUSD", timeframe: "15m", entryPrice: 100, stopLoss: 98, takeProfit: 104, signalAtMs: 1_700_000_000_000 },
    { id: "b", asset: "BTCUSD", timeframe: "1h", entryPrice: 50, stopLoss: 52, takeProfit: 46, signalAtMs: 1_700_000_100_000 },
  ]);
  assert.equal(calls.length, 3);
  assert.match(calls[0].sql, /^DELETE FROM push_watch WHERE user_id = \$1 AND NOT \(signal_id = ANY\(\$2::text\[\]\)\)/);
  assert.deepEqual(calls[0].params, ["u1", ["a", "b"]]);
  assert.match(calls[1].sql, /ON CONFLICT \(user_id, signal_id\) DO NOTHING/);
  assert.deepEqual(calls[1].params, ["u1", "a", "XAUUSD", "15m", 100, 98, 104, 1_700_000_000_000]);
  assert.deepEqual(calls[2].params, ["u1", "b", "BTCUSD", "1h", 50, 52, 46, 1_700_000_100_000]);
});

test("an empty list clears the user's watch list and inserts nothing", async () => {
  const { q, calls } = fake();
  await createPgPushStore(q).replaceWatchList("u1", []);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params, ["u1", []]);
});

test("token helpers use the push_tokens table", async () => {
  const { q, calls } = fake((sql) => (/SELECT token/.test(sql) ? [{ token: "t1" }, { token: "t2" }] : []));
  const store = createPgPushStore(q);
  assert.deepEqual(await store.tokensFor("u1"), ["t1", "t2"]);
  await store.removeTokens([]);
  assert.equal(calls.length, 1); // nothing sent for an empty list
  await store.removeTokens(["t1"]);
  assert.match(calls[1].sql, /DELETE FROM push_tokens WHERE token = ANY/);
});

test("end to end: a watched signal that hits its target is resolved once and pushed", async () => {
  const T0 = Date.parse("2026-11-14T10:00:00Z");
  const rows: any[] = [{ id: 1, user_id: "u1", asset: "XAUUSD", timeframe: "15m", entry_price: 100, stop_loss: 98, take_profit: 104, signal_at: new Date(T0), outcome: null }];
  const q: SqlQuery = async (sql, params) => {
    if (/FROM push_watch w/.test(sql)) return { rows: rows.filter((r) => r.outcome == null) };
    if (/^UPDATE push_watch SET outcome/.test(sql.trim())) { const r = rows.find((x) => x.id === params![1] && x.outcome == null); if (r) r.outcome = params![0]; return { rows: [] }; }
    if (/SELECT token/.test(sql)) return { rows: [{ token: "tok" }] };
    return { rows: [] };
  };
  const c = (i: number, o: number, h: number, l: number, cl: number) => ({ time: Math.floor(T0 / 1000) + i * 900, open: o, high: h, low: l, close: cl, volume: 1 });
  const candles = [c(0, 100, 101, 99.5, 100.5), c(1, 100.5, 100.8, 99.9, 100.2), c(2, 100.2, 104.5, 100.1, 104.2)];
  const sent: any[] = [];
  const svc = createPushService({
    store: createPgPushStore(q, () => T0),
    sender: { send: async (tokens, msg) => { sent.push({ tokens, msg }); return { invalidTokens: [] }; } },
    getOhlc: async () => ({ candles, intervalSec: 900 }),
    now: () => T0 + 10 * 900_000,
    log: () => {},
  });
  const first = await svc.pass();
  assert.deepEqual(first, { checked: 1, resolved: 1, pushed: 1 });
  assert.equal(sent.length, 1);
  assert.match(sent[0].msg.title, /Take profit/);
  const second = await svc.pass(); // the row is resolved now: nothing is pushed again
  assert.deepEqual(second, { checked: 0, resolved: 0, pushed: 0 });
  assert.equal(sent.length, 1);
});
