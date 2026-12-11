import { test } from "node:test";
import assert from "node:assert/strict";
import { createAppFetch, type AppFetch, type LocalAnswer } from "../../src/data/appFetch.ts";

const ok = (body: unknown): Awaited<ReturnType<AppFetch>> => ({ ok: true, status: 200, json: async () => body });
const never: AppFetch = async () => { throw new Error("remote must not be called"); };

test("browser (no local service): the request goes straight to the network fetch", async () => {
  const calls: string[] = [];
  const f = createAppFetch({ local: null, remote: async (u) => { calls.push(u); return ok({ via: "net" }); }, fallbackBase: "https://s.test" });
  const r = await f("/api/prices");
  assert.deepEqual(await r.json(), { via: "net" });
  assert.deepEqual(calls, ["/api/prices"], "the fallback base is never added in a browser");
});

test("installed app: a good local answer is final and the server is not contacted", async () => {
  const f = createAppFetch({ local: { handle: async (): Promise<LocalAnswer> => ({ handled: true, status: 200, body: { price: 1 } }) }, remote: never, fallbackBase: "https://s.test" });
  const r = await f("/api/prices");
  assert.equal(r.ok, true);
  assert.deepEqual(await r.json(), { price: 1 });
});

test("a local 4xx (bad request) is a real answer too: it is not retried on the server", async () => {
  const f = createAppFetch({ local: { handle: async () => ({ handled: true, status: 400, body: { error: "bad asset" } }) }, remote: never, fallbackBase: "https://s.test" });
  const r = await f("/api/ohlc?asset=NOPE");
  assert.equal(r.status, 400);
  assert.deepEqual(await r.json(), { error: "bad asset" });
});

test("local source down (502): the optional server answers with the same path", async () => {
  const calls: string[] = [];
  const f = createAppFetch({
    local: { handle: async () => ({ handled: true, status: 502, body: { error: "down" } }) },
    remote: async (u) => { calls.push(u); return ok({ via: "server" }); },
    fallbackBase: "https://s.test",
  });
  const r = await f("/api/ohlc?asset=XAUUSD&tf=1h");
  assert.deepEqual(await r.json(), { via: "server" });
  assert.deepEqual(calls, ["https://s.test/api/ohlc?asset=XAUUSD&tf=1h"]);
});

test("local source down and the fallback also fails: the honest local error is returned (nothing invented)", async () => {
  const f = createAppFetch({
    local: { handle: async () => ({ handled: true, status: 502, body: { error: "down" } }) },
    remote: async () => { throw new Error("offline"); },
    fallbackBase: "https://s.test",
  });
  const r = await f("/api/news?asset=XAUUSD");
  assert.equal(r.ok, false);
  assert.equal(r.status, 502);
  assert.deepEqual(await r.json(), { error: "down" });
});

test("local source down and no fallback configured: the local error is returned and the network is not used", async () => {
  const f = createAppFetch({ local: { handle: async () => ({ handled: true, status: 502, body: { error: "down" } }) }, remote: never, fallbackBase: "" });
  assert.equal((await f("/api/news")).status, 502);
});

test("the local service throwing counts as down; with nothing else to try the answer is 503", async () => {
  const f = createAppFetch({ local: { handle: async () => { throw new Error("boom"); } }, remote: never, fallbackBase: "" });
  const r = await f("/api/prices");
  assert.equal(r.status, 503);
  assert.match(String((await r.json() as any).error), /unavailable/i);
});

test("a path the phone does not serve falls back to the server when there is one", async () => {
  const f = createAppFetch({
    local: { handle: async () => ({ handled: false, status: 404, body: { error: "not served" } }) },
    remote: async (u) => ok({ u }),
    fallbackBase: "https://s.test",
  });
  assert.deepEqual(await (await f("/api/other")).json(), { u: "https://s.test/api/other" });
});

test("an aborted request rejects with AbortError before and after the local work", async () => {
  const ctl = new AbortController();
  ctl.abort();
  const f = createAppFetch({ local: { handle: async () => ({ handled: true, status: 200, body: {} }) }, remote: never, fallbackBase: "" });
  await assert.rejects(f("/api/prices", { signal: ctl.signal }), (e: any) => e.name === "AbortError");

  const ctl2 = new AbortController();
  const g = createAppFetch({ local: { handle: async () => { ctl2.abort(); return { handled: true, status: 200, body: {} }; } }, remote: never, fallbackBase: "" });
  await assert.rejects(g("/api/prices", { signal: ctl2.signal }), (e: any) => e.name === "AbortError");
});

test("the local service receives the method, headers and body (so POST routes work on the phone)", async () => {
  let seen: { url: string; init?: { method?: string; headers?: Record<string, string>; body?: string } } | null = null;
  const f = createAppFetch({
    local: { handle: async (url, init) => { seen = { url, init }; return { handled: true, status: 200, body: { success: true } }; } },
    remote: never,
    fallbackBase: "",
  });
  const r = await f("/api/rules/read", { method: "POST", headers: { "x-gemini-key": "k" }, body: "{\"url\":\"https://a.example\"}" });
  assert.equal(r.status, 200);
  assert.equal(seen!.url, "/api/rules/read");
  assert.equal(seen!.init!.method, "POST");
  assert.equal(seen!.init!.headers!["x-gemini-key"], "k");
  assert.equal(seen!.init!.body, "{\"url\":\"https://a.example\"}");
});
