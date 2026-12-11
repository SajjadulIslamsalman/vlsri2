import test from "node:test";
import assert from "node:assert/strict";
import { createRateLimiter, clientIp, keyByIp, keyByUser, keyByUserOrIp, envInt, parseTrustProxy, setClientIpHeader } from "../../src/server/rateLimit.ts";

function fakeRes() {
  const res: any = {
    headers: {} as Record<string, string>,
    statusCode: 200,
    body: undefined as unknown,
    setHeader(k: string, v: string) { this.headers[k] = v; },
    status(n: number) { this.statusCode = n; return this; },
    json(b: unknown) { this.body = b; return this; },
  };
  return res;
}

/** Runs the middleware once and reports whether next() was called. */
function hit(limiter: ReturnType<typeof createRateLimiter>, req: any) {
  const res = fakeRes();
  let passed = false;
  limiter(req, res, () => { passed = true; });
  return { passed, res };
}

test("lets `max` requests through, then answers 429 with Retry-After and a JSON reason", () => {
  let t = 1_000_000;
  const rl = createRateLimiter({ windowMs: 60_000, max: 3, key: keyByIp, now: () => t, message: "slow down" });
  const req = { ip: "1.2.3.4" };
  for (let i = 0; i < 3; i++) assert.equal(hit(rl, req).passed, true);
  const blocked = hit(rl, req);
  assert.equal(blocked.passed, false);
  assert.equal(blocked.res.statusCode, 429);
  assert.deepEqual(
    { ...(blocked.res.body as object) },
    { success: false, rateLimited: true, retryAfterSec: 60, error: "slow down" },
  );
  assert.equal(blocked.res.headers["Retry-After"], "60");
  assert.equal(blocked.res.headers["RateLimit-Remaining"], "0");
  assert.equal(blocked.res.headers["RateLimit-Limit"], "3");
});

test("the window resets after windowMs, and Retry-After counts down", () => {
  let t = 5_000;
  const rl = createRateLimiter({ windowMs: 10_000, max: 1, key: keyByIp, now: () => t });
  const req = { ip: "9.9.9.9" };
  assert.equal(hit(rl, req).passed, true);
  t += 4_000;
  const blocked = hit(rl, req);
  assert.equal(blocked.passed, false);
  assert.equal(blocked.res.headers["Retry-After"], "6");
  t += 6_000; // exactly at the end of the window
  assert.equal(hit(rl, req).passed, true);
});

test("callers are counted separately", () => {
  const rl = createRateLimiter({ windowMs: 60_000, max: 1, key: keyByIp });
  assert.equal(hit(rl, { ip: "1.1.1.1" }).passed, true);
  assert.equal(hit(rl, { ip: "2.2.2.2" }).passed, true);
  assert.equal(hit(rl, { ip: "1.1.1.1" }).passed, false);
  assert.equal(hit(rl, { ip: "2.2.2.2" }).passed, false);
});

test("a null key is not limited at all", () => {
  const rl = createRateLimiter({ windowMs: 60_000, max: 1, key: keyByUser });
  for (let i = 0; i < 20; i++) assert.equal(hit(rl, {}).passed, true); // no user on the request
  assert.equal(rl.size(), 0);
});

test("a signed-in user is limited by uid, whatever the IP", () => {
  const rl = createRateLimiter({ windowMs: 60_000, max: 2, key: keyByUserOrIp });
  assert.equal(hit(rl, { ip: "1.1.1.1", user: { uid: "u1" } }).passed, true);
  assert.equal(hit(rl, { ip: "2.2.2.2", user: { uid: "u1" } }).passed, true);
  assert.equal(hit(rl, { ip: "3.3.3.3", user: { uid: "u1" } }).passed, false); // same user, third IP
  assert.equal(hit(rl, { ip: "1.1.1.1", user: { uid: "u2" } }).passed, true); // other user, same IP as before
});

test("memory stays bounded: expired keys go first, then the oldest", () => {
  let t = 0;
  const rl = createRateLimiter({ windowMs: 1_000, max: 5, key: (r) => r.k, now: () => t, maxKeys: 100 });
  for (let i = 0; i < 100; i++) hit(rl, { k: `a${i}` });
  assert.equal(rl.size(), 100);
  t += 1_500; // all of them expired
  hit(rl, { k: "fresh" });
  assert.equal(rl.size(), 1);
  // without expiry the oldest entries are dropped instead
  for (let i = 0; i < 300; i++) hit(rl, { k: `b${i}` });
  assert.ok(rl.size() <= 100, `size ${rl.size()}`);
  // the newest key is still tracked
  assert.equal(rl.consume("b299").remaining, 3);
});

test("clientIp falls back to the socket and never throws", () => {
  assert.equal(clientIp({ ip: "5.5.5.5", socket: { remoteAddress: "6.6.6.6" } }), "5.5.5.5");
  assert.equal(clientIp({ socket: { remoteAddress: "6.6.6.6" } }), "6.6.6.6");
  assert.equal(clientIp({}), "unknown");
  assert.equal(clientIp(undefined), "unknown");
});

test("clientIp can read a platform header instead of counting proxy hops", () => {
  try {
    setClientIpHeader(" True-Client-IP ");
    const req = { ip: "10.0.0.7", headers: { "true-client-ip": "203.0.113.9" } };
    assert.equal(clientIp(req), "203.0.113.9");
    assert.equal(clientIp({ ip: "10.0.0.7", headers: { "true-client-ip": "203.0.113.9, 10.1.1.1" } }), "203.0.113.9"); // first entry
    assert.equal(clientIp({ ip: "2001:db8::1", headers: { "true-client-ip": ["2001:db8::9"] } }), "2001:db8::9"); // IPv6 / repeated header
    assert.equal(clientIp({ ip: "10.0.0.7", headers: {} }), "10.0.0.7"); // header missing: falls back
    assert.equal(clientIp({ ip: "10.0.0.7", headers: { "true-client-ip": "not an ip <script>" } }), "10.0.0.7"); // junk is ignored
    assert.equal(keyByIp(req), "ip:203.0.113.9");
  } finally {
    setClientIpHeader(undefined); // keep the other tests unaffected
  }
  assert.equal(clientIp({ ip: "10.0.0.7", headers: { "true-client-ip": "203.0.113.9" } }), "10.0.0.7");
});

test("envInt only accepts positive whole numbers", () => {
  assert.equal(envInt(undefined, 7), 7);
  assert.equal(envInt("", 7), 7);
  assert.equal(envInt("12", 7), 12);
  assert.equal(envInt("12.9", 7), 12);
  assert.equal(envInt("0", 7), 7);
  assert.equal(envInt("-3", 7), 7);
  assert.equal(envInt("abc", 7), 7);
  assert.equal(envInt("0", 7, 0), 0);
});

test("parseTrustProxy: one hop in production, none in development, explicit values win", () => {
  assert.equal(parseTrustProxy(undefined, true), 1);
  assert.equal(parseTrustProxy("", true), 1);
  assert.equal(parseTrustProxy(undefined, false), false);
  assert.equal(parseTrustProxy("3", true), 3);
  assert.equal(parseTrustProxy("false", true), false);
  assert.equal(parseTrustProxy("0", true), false);
  assert.equal(parseTrustProxy("true", false), true);
  assert.equal(parseTrustProxy("loopback, uniquelocal", true), "loopback, uniquelocal");
});
