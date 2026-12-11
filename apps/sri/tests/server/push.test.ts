import test from "node:test";
import assert from "node:assert/strict";
import { createPushService, entryMessage, type PendingEntry } from "../../src/server/push.ts";

const T0 = Date.parse("2026-10-22T10:00:00Z");
const entry = (over: Partial<PendingEntry> = {}): PendingEntry => ({ id: 1, userId: "u1", asset: "XAUUSD", timeframe: "15m", entryPrice: 100, stopLoss: 98, takeProfit: 104, createdAt: new Date(T0), ...over });
// candles of 15m after T0: first one (the forming candle at T0) is skipped, then price touches entry and reaches TP
const c = (i: number, o: number, h: number, l: number, cl: number) => ({ time: Math.floor(T0 / 1000) + i * 900, open: o, high: h, low: l, close: cl, volume: 1 });
const winCandles = [c(0, 100, 101, 99.5, 100.5), c(1, 100.5, 100.8, 99.9, 100.2), c(2, 100.2, 104.5, 100.1, 104.2)];
const lossCandles = [c(0, 100, 101, 99.5, 100.5), c(1, 100.5, 100.8, 99.9, 100.2), c(2, 100.2, 100.4, 97.5, 98)];

function setup(candles: any[], opts: { tokens?: string[]; invalid?: string[]; sender?: boolean } = {}) {
  const set: Array<[number, string]> = []; const sent: any[] = []; const removed: string[][] = [];
  const svc = createPushService({
    store: {
      pendingEntries: async () => [entry()],
      setOutcome: async (id, o) => { set.push([id, o]); },
      tokensFor: async () => opts.tokens ?? ["tok"],
      removeTokens: async (t) => { removed.push(t); },
    },
    sender: opts.sender === false ? null : { send: async (tokens, msg) => { sent.push({ tokens, msg }); return { invalidTokens: opts.invalid ?? [] }; } },
    getOhlc: async () => ({ candles, intervalSec: 900 }),
    now: () => T0 + 10 * 900_000,
    log: () => {},
  });
  return { svc, set, sent, removed };
}

test("take profit resolves, saves and pushes", async () => {
  const { svc, set, sent } = setup(winCandles);
  const r = await svc.pass();
  assert.deepEqual(r, { checked: 1, resolved: 1, pushed: 1 });
  assert.deepEqual(set, [[1, "WIN"]]);
  assert.match(sent[0].msg.title, /Take profit/);
});
test("stop loss resolves and pushes", async () => {
  const { svc, set, sent } = setup(lossCandles);
  await svc.pass();
  assert.deepEqual(set, [[1, "LOSS"]]);
  assert.match(sent[0].msg.title, /Stop loss/);
});
test("no push when price has not decided yet", async () => {
  const { svc, set, sent } = setup(winCandles.slice(0, 2));
  const r = await svc.pass();
  assert.equal(r.resolved, 0); assert.equal(set.length, 0); assert.equal(sent.length, 0);
});
test("invalid tokens are removed; no sender still saves the outcome", async () => {
  const a = setup(winCandles, { invalid: ["tok"] });
  const r = await a.svc.pass();
  assert.equal(r.pushed, 0); assert.deepEqual(a.removed, [["tok"]]);
  const b = setup(winCandles, { sender: false });
  await b.svc.pass(); assert.deepEqual(b.set, [[1, "WIN"]]);
});
test("incomplete entries and failing candle source are skipped", async () => {
  const svc = createPushService({
    store: { pendingEntries: async () => [entry({ stopLoss: null }), entry({ id: 2 })], setOutcome: async () => { throw new Error("must not be called"); }, tokensFor: async () => [], removeTokens: async () => {} },
    sender: null, getOhlc: async () => { throw new Error("down"); }, now: () => T0 + 99999, log: () => {},
  });
  assert.deepEqual(await svc.pass(), { checked: 1, resolved: 0, pushed: 0 });
  assert.match(entryMessage(entry(), "WIN").body, /104/);
});
