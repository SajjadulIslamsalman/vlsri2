import { test } from "node:test";
import assert from "node:assert/strict";
import { createNativeTransport, nativeHttpPlugin, type NativeHttpPlugin } from "../../src/data/nativeHttp.ts";

const plugin = (impl: NativeHttpPlugin["request"]): NativeHttpPlugin => ({ request: impl });

test("GET: options carry url, headers and timeouts; the body comes back as text and json", async () => {
  let seen: Record<string, unknown> = {};
  const t = createNativeTransport(plugin(async (o) => { seen = o; return { status: 200, data: '{"a":1}' }; }));
  const r = await t({ url: "https://x.test/p?q=1", headers: { Accept: "*/*" }, timeoutMs: 5000 });
  assert.equal(seen.url, "https://x.test/p?q=1");
  assert.equal(seen.method, "GET");
  assert.equal(seen.connectTimeout, 5000);
  assert.equal(seen.readTimeout, 5000);
  assert.equal(seen.responseType, "text");
  assert.equal(seen.data, undefined);
  assert.equal(r.ok, true);
  assert.equal(await r.text(), '{"a":1}');
  assert.deepEqual(await r.json(), { a: 1 });
});

test("POST: the JSON body is sent as data and a content type is added when missing", async () => {
  let seen: any = {};
  const t = createNativeTransport(plugin(async (o) => { seen = o; return { status: 200, data: "{}" }; }));
  await t({ url: "https://x.test/scan", method: "POST", json: { symbols: [1] }, timeoutMs: 6000 });
  assert.equal(seen.method, "POST");
  assert.deepEqual(seen.data, { symbols: [1] });
  assert.equal(seen.headers["Content-Type"], "application/json");
  // an explicit header is kept as it is
  await t({ url: "https://x.test/scan", method: "POST", json: {}, headers: { "content-type": "application/json; charset=utf-8" }, timeoutMs: 1000 });
  assert.equal(seen.headers["content-type"], "application/json; charset=utf-8");
  assert.equal(seen.headers["Content-Type"], undefined);
});

test("status decides ok; an object reply (already parsed by the plugin) still works as text and json", async () => {
  const t = createNativeTransport(plugin(async (o) => (String(o.url).endsWith("/bad") ? { status: 503, data: "down" } : { status: 200, data: { n: 2 } })));
  const bad = await t({ url: "https://x.test/bad", timeoutMs: 1000 });
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 503);
  const good = await t({ url: "https://x.test/ok", timeoutMs: 1000 });
  assert.equal(good.ok, true);
  assert.deepEqual(await good.json(), { n: 2 });
  assert.equal(await good.text(), '{"n":2}');
});

test("a stalled bridge call still ends: the extra deadline rejects with a TimeoutError", async () => {
  const t = createNativeTransport(plugin(() => new Promise(() => { /* never answers */ })));
  const started = Date.now();
  await assert.rejects(t({ url: "https://x.test/slow", timeoutMs: 10 }), (e: any) => e.name === "TimeoutError");
  assert.ok(Date.now() - started < 1900);
});

test("a rejected plugin call (no network) propagates", async () => {
  const t = createNativeTransport(plugin(async () => { throw new Error("UnknownHostException"); }));
  await assert.rejects(t({ url: "https://x.test", timeoutMs: 1000 }), /UnknownHost/);
});

test("nativeHttpPlugin: found only inside the installed app and only when the plugin exists", () => {
  const req = async () => ({ status: 200 });
  assert.equal(nativeHttpPlugin({}), null);
  assert.equal(nativeHttpPlugin({ Capacitor: { isNativePlatform: () => false, Plugins: { CapacitorHttp: { request: req } } } }), null);
  assert.equal(nativeHttpPlugin({ Capacitor: { isNativePlatform: () => true, Plugins: {} } }), null);
  const p = { request: req };
  assert.equal(nativeHttpPlugin({ Capacitor: { isNativePlatform: () => true, Plugins: { CapacitorHttp: p } } }), p);
});
