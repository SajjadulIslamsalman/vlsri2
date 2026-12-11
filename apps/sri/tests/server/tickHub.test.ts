import { test } from "node:test";
import assert from "node:assert/strict";
import { createTickHub, parseSubscription, MAX_SUBSCRIPTIONS, type HubClient } from "../../src/server/tickHub.ts";
import { ASSET_LIST } from "../../src/server/assets.ts";
import type { TickMessage } from "../../src/server/priceBook.ts";
import type { AssetSymbol } from "../../src/types.ts";

function setup(opts: { minIntervalMs?: number; heartbeatMs?: number } = {}) {
  let t = 1_000_000;
  const prices = new Map<AssetSymbol, number>();
  let fetchedAt = 0;
  const getTick = (a: AssetSymbol): TickMessage | null => {
    const price = prices.get(a);
    if (price == null) return null;
    return { type: "TICK", asset: a, price, bid: price - 0.1, ask: price + 0.1, spread: 0.2, spreadAssumed: false, ts: fetchedAt, fetchedAt, status: "live", source: "test", symbol: a, proxy: false };
  };
  const hub = createTickHub({ getTick, assets: ASSET_LIST, now: () => t, ...opts });
  const quote = (a: AssetSymbol, price: number) => { prices.set(a, price); fetchedAt = t; hub.markDirty(a); };
  const advance = (ms: number) => { t += ms; };
  const client = (open = true) => {
    const got: TickMessage[] = [];
    const c: HubClient & { got: TickMessage[]; open: boolean } = {
      got, open,
      send(d: string) { got.push(JSON.parse(d)); },
      isOpen() { return c.open; },
    };
    return c;
  };
  return { hub, quote, advance, client, prices, now: () => t };
}

test("parseSubscription keeps only real, unique assets (case-insensitive) and caps the list", () => {
  assert.deepEqual(parseSubscription(["xauusd", " BTCUSD ", "XAUUSD", "NOPE", 5, null]), ["XAUUSD", "BTCUSD"]);
  assert.deepEqual(parseSubscription("XAUUSD"), []);
  assert.deepEqual(parseSubscription(undefined), []);
  assert.ok(parseSubscription(ASSET_LIST.concat(ASSET_LIST)).length <= MAX_SUBSCRIPTIONS);
});

test("a client only receives the assets it subscribed to", () => {
  const { hub, quote, client } = setup();
  const a = client(), b = client();
  hub.add(a); hub.add(b);
  hub.subscribe(a, ["XAUUSD"]);
  hub.subscribe(b, ["BTCUSD"]);
  quote("XAUUSD", 4000);
  quote("BTCUSD", 100000);
  assert.deepEqual(a.got.map((m) => m.asset), ["XAUUSD"]);
  assert.deepEqual(b.got.map((m) => m.asset), ["BTCUSD"]);
});

test("subscribing sends the current price at once, for the subscribed assets only", () => {
  const { hub, prices, client } = setup();
  prices.set("XAUUSD", 4000);
  prices.set("BTCUSD", 100000);
  const a = client();
  hub.add(a);
  assert.equal(a.got.length, 0, "nothing before the client says what it wants");
  hub.subscribe(a, ["BTCUSD"]);
  assert.deepEqual(a.got.map((m) => m.asset), ["BTCUSD"]);
});

test("changing the subscription replaces the old one", () => {
  const { hub, quote, advance, client } = setup();
  const a = client();
  hub.add(a);
  hub.subscribe(a, ["XAUUSD"]);
  hub.subscribe(a, ["BTCUSD"]);
  quote("XAUUSD", 4000);
  advance(1500);
  quote("BTCUSD", 100000);
  assert.deepEqual(a.got.map((m) => m.asset), ["BTCUSD"]);
});

test("a burst of quotes becomes one message per interval, carrying the newest price", () => {
  const { hub, quote, advance, client } = setup({ minIntervalMs: 1000 });
  const a = client();
  hub.add(a);
  hub.subscribe(a, ["BTCUSD"]);
  quote("BTCUSD", 100000); // quiet asset: goes out immediately
  assert.equal(a.got.length, 1);
  for (let i = 1; i <= 20; i++) { advance(40); quote("BTCUSD", 100000 + i); } // 20 updates within 800 ms
  assert.equal(a.got.length, 1, "merged, not sent one by one");
  advance(300);
  hub.flush();
  assert.equal(a.got.length, 2);
  assert.equal(a.got[1].price, 100020, "the newest price wins");
});

test("nothing is sent when nothing changed, but a heartbeat repeats the tick", () => {
  const { hub, quote, advance, client } = setup({ minIntervalMs: 1000, heartbeatMs: 15_000 });
  const a = client();
  hub.add(a);
  hub.subscribe(a, ["XAUUSD"]);
  quote("XAUUSD", 4000);
  assert.equal(a.got.length, 1);
  advance(2000);
  hub.flush();
  hub.flush();
  assert.equal(a.got.length, 1, "no change, no message");
  advance(14_000);
  hub.flush();
  assert.equal(a.got.length, 2, "heartbeat keeps the page's freshness badge alive");
  assert.equal(a.got[1].price, 4000);
});

test("an old client that never subscribes becomes a legacy client and gets every asset", () => {
  const { hub, quote, prices, client } = setup();
  prices.set("XAUUSD", 4000);
  prices.set("BTCUSD", 100000);
  const old = client();
  hub.add(old);
  quote("XAUUSD", 4001);
  assert.equal(old.got.length, 0, "still pending: nothing is pushed during the grace period");
  assert.equal(hub.legacyIfPending(old), true);
  assert.deepEqual(old.got.map((m) => m.asset).sort(), ["BTCUSD", "XAUUSD"], "snapshot of every asset that has a price");
  assert.equal(hub.legacyIfPending(old), false, "only once");
  quote("BTCUSD", 100005);
  assert.equal(old.got.at(-1)!.asset, "BTCUSD");
});

test("a client that already subscribed is never turned into a legacy client", () => {
  const { hub, client } = setup();
  const a = client();
  hub.add(a);
  hub.subscribe(a, ["XAUUSD"]);
  assert.equal(hub.legacyIfPending(a), false);
});

test("closed or failing clients are skipped without stopping the others", () => {
  const { hub, quote, client } = setup();
  const dead = client(false);
  const broken = client();
  broken.send = () => { throw new Error("socket gone"); };
  const ok = client();
  for (const c of [dead, broken, ok]) { hub.add(c); hub.subscribe(c, ["XAUUSD"]); }
  quote("XAUUSD", 4000);
  assert.equal(dead.got.length, 0);
  assert.equal(ok.got.length, 1);
});

test("removed clients receive nothing, and no work is done for an asset nobody wants", () => {
  const { hub, quote, client } = setup();
  const a = client();
  hub.add(a);
  hub.subscribe(a, ["XAUUSD"]);
  hub.remove(a);
  quote("XAUUSD", 4000);
  assert.equal(a.got.length, 0);
  assert.equal(hub.clientCount(), 0);
  assert.equal(hub.stats().messages, 0);
});

test("no price yet means nothing is sent", () => {
  const { hub, client, advance } = setup();
  const a = client();
  hub.add(a);
  hub.subscribe(a, ["XAUUSD"]);
  advance(60_000);
  hub.flush();
  assert.equal(a.got.length, 0);
});

test("stats count what was really sent and can be reset", () => {
  const { hub, quote, client } = setup();
  const a = client();
  hub.add(a);
  hub.subscribe(a, ["XAUUSD"]);
  quote("XAUUSD", 4000);
  const s = hub.stats(true);
  assert.equal(s.clients, 1);
  assert.equal(s.messages, 1);
  assert.ok(s.bytes > 100 && s.bytes < 400);
  assert.equal(hub.stats().messages, 0);
});

test("bandwidth: 10 minutes of a busy crypto feed for one subscribed client stays small", () => {
  const { hub, quote, advance, client } = setup({ minIntervalMs: 1000 });
  const a = client();
  hub.add(a);
  hub.subscribe(a, ["BTCUSD"]);
  // Binance pushes ~25 book updates a second for BTC; the old server forwarded up to 4 of them a second per asset
  for (let sec = 0; sec < 600; sec++) {
    for (let i = 0; i < 25; i++) { advance(40); quote("BTCUSD", 100000 + sec + i / 100); }
    hub.flush();
  }
  const s = hub.stats();
  assert.ok(s.messages <= 620, `expected about one message a second, got ${s.messages}`);
  const perHourMB = (s.bytes / 600) * 3600 / 1e6;
  assert.ok(perHourMB < 1, `expected well under 1 MB/hour for one asset, got ${perHourMB.toFixed(2)} MB/hour`);
});
