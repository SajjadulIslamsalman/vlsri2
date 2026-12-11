import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { AsyncCache, HttpError, errorMessage, fetchJson, fetchText, redact } from "../../src/server/net.ts";
import { fakeClock } from "./helpers.ts";

test("redact removes credentials from URLs and text, case-insensitively, and leaves the rest alone", () => {
  assert.equal(redact("GET https://x.io/v1?symbol=AAPL&apikey=SECRET123&interval=1h"), "GET https://x.io/v1?symbol=AAPL&apikey=***&interval=1h");
  assert.equal(redact("https://api.polygon.io/v2/news?apiKey=abcDEF&limit=5"), "https://api.polygon.io/v2/news?apiKey=***&limit=5");
  assert.equal(redact("https://finnhub.io/api/v1/news?category=forex&token=tok_en-1"), "https://finnhub.io/api/v1/news?category=forex&token=***");
  assert.equal(redact("fetch failed for https://a.b/c?TOKEN=zzz"), "fetch failed for https://a.b/c?TOKEN=***");
  assert.equal(redact("nothing secret here"), "nothing secret here");
  assert.equal(redact("https://a.b/?q=gold&sort=asc"), "https://a.b/?q=gold&sort=asc");
});

test("errorMessage: timeouts are named, URLs are redacted, non-errors are stringified, length is capped", () => {
  const timeout = new Error("The operation was aborted due to timeout");
  timeout.name = "TimeoutError";
  assert.equal(errorMessage(timeout), "timeout");
  const abort = new Error("x");
  abort.name = "AbortError";
  assert.equal(errorMessage(abort), "timeout");
  assert.equal(errorMessage(new Error("boom https://a.b/?apikey=KEY&x=1")), "boom https://a.b/?apikey=***&x=1");
  assert.equal(errorMessage("plain"), "plain");
  assert.equal(errorMessage(new HttpError(429, "HTTP 429")), "HTTP 429");
  assert.ok(errorMessage(new Error("y".repeat(1000))).length <= 200);
});

test("AsyncCache serves from the cache within the TTL and reloads after it", async () => {
  const clock = fakeClock(1_000_000);
  const cache = new AsyncCache<number>(clock.now);
  let loads = 0;
  const get = () => cache.get("k", { ttlMs: 1000, load: async () => ++loads });

  const a = await get();
  assert.deepEqual([a.value, a.fromCache, a.stale], [1, false, false]);
  clock.advance(999);
  const b = await get();
  assert.deepEqual([b.value, b.fromCache, b.ageMs], [1, true, 999]);
  clock.advance(2); // 1001 ms old
  const c = await get();
  assert.deepEqual([c.value, c.fromCache], [2, false]);
  assert.equal(loads, 2);
});

test("AsyncCache de-duplicates concurrent loads of the same key (and only that key)", async () => {
  const cache = new AsyncCache<string>(() => 0);
  let loads = 0;
  let release: (v: string) => void = () => {};
  const gate = new Promise<string>((r) => (release = r));
  const slow = () => cache.get("a", { ttlMs: 1000, load: () => (loads++, gate) });
  const p1 = slow();
  const p2 = slow();
  const other = cache.get("b", { ttlMs: 1000, load: async () => "B" });
  release("A");
  const [r1, r2, r3] = await Promise.all([p1, p2, other]);
  assert.equal(loads, 1);
  assert.equal(r1.value, "A");
  assert.equal(r2.value, "A");
  assert.equal(r3.value, "B");
});

test("AsyncCache: isExpired forces a reload even inside the TTL", async () => {
  const clock = fakeClock(0);
  const cache = new AsyncCache<{ n: number; stale: boolean }>(clock.now);
  let n = 0;
  const load = async () => ({ n: ++n, stale: false });
  await cache.get("k", { ttlMs: 10_000, load });
  const hit = await cache.get("k", { ttlMs: 10_000, load, isExpired: () => false });
  assert.equal(hit.value.n, 1);
  const miss = await cache.get("k", { ttlMs: 10_000, load, isExpired: (v) => v.n === 1 });
  assert.equal(miss.value.n, 2);
  assert.equal(miss.fromCache, false);
});

test("AsyncCache: a failed load is not cached; the previous value is served stale only inside staleOnErrorMs", async () => {
  const clock = fakeClock(0);
  const cache = new AsyncCache<string>(clock.now);
  await cache.get("k", { ttlMs: 100, load: async () => "good" });

  clock.advance(500); // expired, but within the 1000 ms stale window
  const failing = () => cache.get("k", { ttlMs: 100, load: async () => { throw new Error("down"); }, staleOnErrorMs: 1000 });
  const s = await failing();
  assert.deepEqual([s.value, s.stale, s.fromCache, s.ageMs], ["good", true, true, 500]);

  clock.advance(600); // 1100 ms old: beyond the stale window
  await assert.rejects(failing(), /down/);

  // nothing stuck in flight: a healthy loader works again immediately
  const ok = await cache.get("k", { ttlMs: 100, load: async () => "fresh" });
  assert.deepEqual([ok.value, ok.stale], ["fresh", false]);
});

test("AsyncCache: no stale fallback by default, and a cold failure propagates", async () => {
  const clock = fakeClock(0);
  const cache = new AsyncCache<string>(clock.now);
  await assert.rejects(cache.get("x", { ttlMs: 10, load: async () => { throw new Error("cold"); } }), /cold/);
  await cache.get("y", { ttlMs: 10, load: async () => "v" });
  clock.advance(1000);
  await assert.rejects(cache.get("y", { ttlMs: 10, load: async () => { throw new Error("fail"); } }), /fail/);
});

test("AsyncCache: concurrent callers share one failing load and all get the stale copy", async () => {
  const clock = fakeClock(0);
  const cache = new AsyncCache<string>(clock.now);
  await cache.get("k", { ttlMs: 10, load: async () => "old" });
  clock.advance(100);
  let calls = 0;
  const load = async () => {
    calls++;
    throw new Error("nope");
  };
  const [a, b] = await Promise.all([
    cache.get("k", { ttlMs: 10, load, staleOnErrorMs: 1000 }),
    cache.get("k", { ttlMs: 10, load, staleOnErrorMs: 1000 }),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual([a.value, a.stale, b.value, b.stale], ["old", true, "old", true]);
});

test("AsyncCache evicts the oldest entries beyond maxEntries; peek never loads", async () => {
  const clock = fakeClock(0);
  const cache = new AsyncCache<number>(clock.now, 3);
  for (let i = 1; i <= 5; i++) {
    await cache.get(`k${i}`, { ttlMs: 1000, load: async () => i });
    clock.advance(1);
  }
  assert.equal(cache.peek("k1"), null);
  assert.equal(cache.peek("k2"), null);
  assert.equal(cache.peek("k3")?.value, 3);
  assert.equal(cache.peek("k5")?.value, 5);
  assert.equal(cache.peek("never"), null);
});

test("AsyncCache: refreshing a key makes it the newest, so eviction takes the one nobody refreshed", async () => {
  const clock = fakeClock(0);
  const cache = new AsyncCache<number>(clock.now, 2);
  await cache.get("a", { ttlMs: 10, load: async () => 1 });
  clock.advance(1);
  await cache.get("b", { ttlMs: 10, load: async () => 2 });
  clock.advance(100); // both expired
  await cache.get("a", { ttlMs: 10, load: async () => 11 }); // a is refreshed: now newer than b
  clock.advance(1);
  await cache.get("c", { ttlMs: 10, load: async () => 3 }); // evicts the oldest = b, not the refreshed a
  assert.equal(cache.peek("a")?.value, 11);
  assert.equal(cache.peek("b"), null);
  assert.equal(cache.peek("c")?.value, 3);
});

// ── the real network layer (fetchJson / fetchText), against a loopback server ────────────────────────────────────

function serve(handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((done) => {
            srv.closeAllConnections();
            srv.close(() => done());
          }),
      });
    });
  });
}

test("fetchJson sends a browser User-Agent plus the caller's headers (keys travel in headers) and parses the body", async () => {
  let seen: http.IncomingHttpHeaders = {};
  let seenUrl = "";
  const s = await serve((req, res) => {
    seen = req.headers;
    seenUrl = req.url ?? "";
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ hello: "world" }));
  });
  try {
    const out = await fetchJson(`${s.url}/v1/x?a=1`, { headers: { Authorization: "apikey K1", "X-Api-Key": "N2" } });
    assert.deepEqual(out, { hello: "world" });
    assert.equal(seenUrl, "/v1/x?a=1");
    assert.match(String(seen["user-agent"]), /^Mozilla\/5\.0 .*Chrome/);
    assert.equal(seen["authorization"], "apikey K1");
    assert.equal(seen["x-api-key"], "N2");
  } finally {
    await s.close();
  }
});

test("a caller-supplied header can override the default User-Agent", async () => {
  let ua = "";
  const s = await serve((req, res) => {
    ua = String(req.headers["user-agent"]);
    res.end("{}");
  });
  try {
    await fetchJson(`${s.url}/`, { headers: { "User-Agent": "my-agent/1" } });
    assert.equal(ua, "my-agent/1");
  } finally {
    await s.close();
  }
});

test("fetchText returns the body as text", async () => {
  const s = await serve((_req, res) => res.end("<rss>ok</rss>"));
  try {
    assert.equal(await fetchText(`${s.url}/feed`), "<rss>ok</rss>");
  } finally {
    await s.close();
  }
});

test("a non-2xx answer becomes an HttpError with the status and a message that carries neither the URL nor its key", async () => {
  const s = await serve((_req, res) => {
    res.statusCode = 429;
    res.end("slow down");
  });
  try {
    for (const call of [fetchJson, fetchText]) {
      await assert.rejects(call(`${s.url}/secret?apikey=SEKRET`), (e: unknown) => {
        assert.ok(e instanceof HttpError);
        assert.equal(e.status, 429);
        assert.equal(e.message, "HTTP 429");
        return true;
      });
    }
  } finally {
    await s.close();
  }
  const s2 = await serve((_req, res) => {
    res.statusCode = 503;
    res.end("down");
  });
  try {
    await assert.rejects(fetchJson(`${s2.url}/`), (e: unknown) => e instanceof HttpError && e.status === 503);
  } finally {
    await s2.close();
  }
});

test("a 200 whose body is not JSON fails with a clean message that does not echo the body", async () => {
  const s = await serve((_req, res) => res.end("<html>Please log in. token=SEKRET</html>"));
  try {
    await assert.rejects(fetchJson(`${s.url}/`), (e: unknown) => {
      assert.equal((e as Error).message, "invalid JSON in response");
      return true;
    });
  } finally {
    await s.close();
  }
});

test("a request that does not answer in time fails as 'timeout'; the message has no URL", async () => {
  const s = await serve(() => {
    /* never answers */
  });
  try {
    const t0 = Date.now();
    await assert.rejects(fetchJson(`${s.url}/slow?token=SEKRET`, { timeoutMs: 80 }), (e: unknown) => {
      assert.equal((e as Error).message, "timeout");
      return true;
    });
    assert.ok(Date.now() - t0 < 3000, "the timeout option is honoured (default is 8 s)");
  } finally {
    await s.close();
  }
});

test("a connection error is rethrown without the URL (undici messages can embed it)", async () => {
  // nothing listens on port 1
  await assert.rejects(fetchJson("http://127.0.0.1:1/x?apikey=SEKRET", { timeoutMs: 3000 }), (e: unknown) => {
    assert.ok(e instanceof Error);
    assert.ok(!/SEKRET|127\.0\.0\.1/.test(e.message), `message leaked the URL: ${e.message}`);
    return true;
  });
});

test("errorMessage redacts credentials in plain strings and other thrown values too", () => {
  assert.equal(errorMessage("failed: https://a.b/?token=ABC&x=1"), "failed: https://a.b/?token=***&x=1");
  assert.equal(errorMessage({ toString: () => "boom ?apikey=ZZZ" }), "boom ?apikey=***");
});

test("AsyncCache: a value is still fresh at exactly its TTL and expired one millisecond later", async () => {
  const clock = fakeClock(0);
  const cache = new AsyncCache<number>(clock.now);
  let n = 0;
  const get = () => cache.get("k", { ttlMs: 1000, load: async () => ++n });
  await get();
  clock.advance(1000);
  assert.equal((await get()).fromCache, true);
  clock.advance(1);
  assert.equal((await get()).fromCache, false);
});

test("the request timeout defaults to 8 s and honours the caller's value", async () => {
  const seen: number[] = [];
  const original = AbortSignal.timeout;
  AbortSignal.timeout = ((ms: number) => {
    seen.push(ms);
    return original.call(AbortSignal, ms);
  }) as typeof AbortSignal.timeout;
  const s = await serve((_req, res) => res.end("{}"));
  try {
    await fetchJson(`${s.url}/`);
    await fetchJson(`${s.url}/`, { timeoutMs: 1234 });
    await fetchText(`${s.url}/`);
    assert.deepEqual(seen, [8000, 1234, 8000]);
  } finally {
    AbortSignal.timeout = original;
    await s.close();
  }
});
