import { test } from "node:test";
import assert from "node:assert/strict";
import { ALLOWED_APPS, POLICY, PolicyGate, TOOL_EFFECTS, isAllowedPackage, isAppKey, packageFor } from "../../src/agent/policy.ts";

const clock = (start = 1_000_000) => {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
};

test("phase 1 is observe-only: controlling other apps and trading are OFF and cannot be changed at runtime", () => {
  assert.equal(POLICY.phase, 1);
  assert.equal(POLICY.effects.device, false);
  assert.equal(POLICY.effects.trade, false);
  assert.equal(POLICY.effects.read, true);
  assert.ok(Object.isFrozen(POLICY));
  assert.ok(Object.isFrozen(POLICY.effects));
  assert.ok(Object.isFrozen(TOOL_EFFECTS));
  assert.ok(Object.isFrozen(ALLOWED_APPS));
  // assignment to a frozen object must not take effect (modules are strict, so it throws)
  assert.throws(() => { (POLICY.effects as unknown as Record<string, boolean>).trade = true; });
  assert.equal(POLICY.effects.trade, false);
});

test("no allowlisted tool can touch a trade, a device, a shell or money, and none has a trade-like name", () => {
  for (const [name, effect] of Object.entries(TOOL_EFFECTS)) {
    assert.notEqual(effect, "trade", name);
    assert.notEqual(effect, "device", name);
    assert.doesNotMatch(name, /trade|order|buy|sell|execute|close|modify|position|withdraw|transfer|deposit|shell|install|delete|file|sms|call_|contact/i, name);
  }
});

test("a tool that is not on the allowlist is refused whatever it is called", () => {
  const g = new PolicyGate(clock().now);
  for (const bad of ["place_order", "run_shell", "open_app", "tap", "screenshot", "toString", "__proto__", "constructor", "", "GET_NEWS", " get_news"]) {
    const d = g.decide(bad, {});
    assert.equal(d.ok, false, `"${bad}" must be refused`);
    if (!d.ok) assert.equal(d.code, "UNKNOWN_TOOL");
  }
  for (const notAString of [null, undefined, 5, {}, [], true]) assert.equal(g.decide(notAString, {}).ok, false);
});

test("allowlisted tools pass; only open_external_app needs the on-screen tap", () => {
  const g = new PolicyGate(clock().now);
  for (const name of Object.keys(TOOL_EFFECTS)) {
    const d = g.decide(name, {});
    assert.equal(d.ok, true, name);
    if (d.ok) assert.equal(d.needsConfirm, name === "open_external_app", name);
  }
});

test("apps: exactly TradingView and MetaTrader 5, reached only through a key", () => {
  assert.deepEqual(Object.keys(ALLOWED_APPS).sort(), ["MT5", "TRADINGVIEW"]);
  assert.equal(packageFor("TRADINGVIEW"), "com.tradingview.tradingviewapp");
  assert.equal(packageFor("MT5"), "net.metaquotes.metatrader5");
  for (const bad of ["tradingview", "mt5", "Mt5", "com.android.chrome", "com.tradingview.tradingviewapp", "", null, undefined, 7, {}, ["MT5"], "__proto__", "toString", "constructor"]) {
    assert.equal(packageFor(bad), null, String(bad));
    assert.equal(isAppKey(bad), false, String(bad));
  }
});

test("isAllowedPackage is an exact match: no prefix, suffix, case or whitespace tricks, no banking or system apps", () => {
  assert.equal(isAllowedPackage("com.tradingview.tradingviewapp"), true);
  assert.equal(isAllowedPackage("net.metaquotes.metatrader5"), true);
  for (const bad of [
    "com.tradingview.tradingviewapp.evil", "com.tradingview.tradingviewapp ", " net.metaquotes.metatrader5", "NET.METAQUOTES.METATRADER5",
    "net.metaquotes.metatrader4", "com.tradingview", "evil.com.tradingview.tradingviewapp", "com.android.settings", "com.android.chrome",
    "com.chase.sig.android", "com.google.android.apps.walletnfcrel", "com.whatsapp", "", null, undefined, 0, {}, ["net.metaquotes.metatrader5"],
  ]) assert.equal(isAllowedPackage(bad), false, String(bad));
});

test("arguments must be a small plain object; prototype-poisoning keys and oversize payloads are refused", () => {
  const g = new PolicyGate(clock().now);
  assert.equal(g.decide("get_news", undefined).ok, true);
  assert.equal(g.decide("get_news", null).ok, true);
  assert.equal(g.decide("get_news", { asset: "XAUUSD" }).ok, true);
  for (const bad of [[], "x", 5, true, JSON.parse('{"__proto__": {"x": 1}}'), { constructor: 1 }, { prototype: 1 }, { query: "x".repeat(POLICY.maxArgChars + 1) }]) {
    const d = g.decide("get_news", bad);
    assert.equal(d.ok, false);
    if (!d.ok) assert.equal(d.code, "BAD_ARGS");
  }
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.equal(g.decide("get_news", circular).ok, false);
});

test("rate limit: the 13th call inside a minute is refused, and the window frees up", () => {
  const c = clock();
  const g = new PolicyGate(c.now);
  for (let i = 0; i < POLICY.maxCallsPerMinute; i++) assert.equal(g.decide("get_news", {}).ok, true, `call ${i + 1}`);
  const d = g.decide("get_news", {});
  assert.equal(d.ok, false);
  if (!d.ok) assert.equal(d.code, "RATE_LIMITED");
  c.advance(60_001);
  assert.equal(g.decide("get_news", {}).ok, true);
});

test("opening apps is limited to 3 per 5 minutes, counted when a launch really happened", () => {
  const c = clock();
  const g = new PolicyGate(c.now);
  for (let i = 0; i < POLICY.maxAppOpensPer5Min; i++) {
    const d = g.decide("open_external_app", { app: "MT5" });
    assert.equal(d.ok, true);
    g.noteOpened();
    c.advance(1000);
  }
  const d = g.decide("open_external_app", { app: "MT5" });
  assert.equal(d.ok, false);
  if (!d.ok) assert.equal(d.code, "RATE_LIMITED");
  // reading data is not affected by the app limit
  assert.equal(g.decide("get_news", {}).ok, true);
  c.advance(300_001);
  assert.equal(g.decide("open_external_app", { app: "MT5" }).ok, true);
});

test("a refused call does not use up the rate budget", () => {
  const g = new PolicyGate(clock().now);
  for (let i = 0; i < 50; i++) g.decide("place_order", {});
  for (let i = 0; i < POLICY.maxCallsPerMinute; i++) assert.equal(g.decide("get_news", {}).ok, true);
});

test("audit log: refusals are recorded, newest first, capped at 50, and control characters are removed", () => {
  const c = clock();
  const g = new PolicyGate(c.now);
  g.decide("place_order", {});
  c.advance(5);
  g.decide("run_shell\n\u0000rm -rf", {});
  let e = g.entries();
  assert.equal(e.length, 2);
  assert.match(e[0].tool, /^run_shell/);
  assert.doesNotMatch(e[0].tool, /[\u0000-\u001f]/);
  assert.equal(e[0].verdict, "denied");
  assert.equal(e[0].note, "UNKNOWN_TOOL");
  assert.ok(e[0].at > e[1].at);
  for (let i = 0; i < 80; i++) g.record({ tool: `t${i}`, effect: "read", verdict: "allowed", note: "ok" });
  e = g.entries();
  assert.equal(e.length, 50);
  assert.equal(e[0].tool, "t79");
  g.record({ tool: "x", effect: null, verdict: "failed", note: "a".repeat(500) });
  assert.ok(g.entries()[0].note.length <= 90);
});
