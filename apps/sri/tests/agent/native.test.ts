import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createNativeBridge, explainNativeCode, findNativePlugin, sanitizeLook, sanitizeStatus, sessionCapabilities } from "../../src/agent/native.ts";

type Call = [string, unknown];
function fake(overrides: Record<string, (a?: any) => unknown> = {}) {
  const calls: Call[] = [];
  const listeners: Record<string, Array<(e: unknown) => void>> = {};
  const base: Record<string, any> = {
    status: async () => ({ control: true, voiceService: false, sdk: 34, screenshot: true }),
    openAccessibilitySettings: async () => ({ ok: true, message: "OK" }),
    startVoiceService: async () => ({ ok: true, message: "OK" }),
    stopVoiceService: async () => ({ ok: true, message: "OK" }),
    look: async () => ({ allowed: true, app: "TradingView", width: 1080, height: 2400, labels: ["XAUUSD", "15m"], image: "QUJD" }),
    tap: async () => ({ ok: true, message: "OK" }),
    swipe: async () => ({ ok: true, message: "OK" }),
    clickText: async () => ({ ok: true, message: "OK" }),
    typeText: async () => ({ ok: true, message: "OK" }),
    back: async () => ({ ok: true, message: "OK" }),
    addListener: async (ev: string, cb: (e: unknown) => void) => { (listeners[ev] ||= []).push(cb); return { remove: async () => { listeners[ev] = (listeners[ev] || []).filter((x) => x !== cb); } }; },
  };
  const plugin: Record<string, any> = {};
  for (const k of Object.keys(base)) plugin[k] = async (a?: unknown) => { calls.push([k, a]); return (overrides[k] ?? base[k])(a); };
  plugin.addListener = base.addListener;
  return { plugin, calls, emit: (ev: string) => (listeners[ev] || []).forEach((f) => f({})) };
}

test("findNativePlugin: only inside the installed app and only when the plugin is really there", () => {
  const p = { status: () => {} };
  assert.equal(findNativePlugin(undefined), null);
  assert.equal(findNativePlugin({}), null);
  assert.equal(findNativePlugin({ Capacitor: { isNativePlatform: () => false, Plugins: { SriNative: p } } }), null, "the website");
  assert.equal(findNativePlugin({ Capacitor: { isNativePlatform: () => true, Plugins: {} } }), null, "an APK built without the extras");
  assert.equal(findNativePlugin({ Capacitor: { isNativePlatform: () => true, Plugins: { SriNative: {} } } }), null, "not the real plugin");
  assert.equal(findNativePlugin({ Capacitor: { isNativePlatform: () => { throw new Error("x"); }, Plugins: { SriNative: p } } }), null);
  assert.equal(findNativePlugin({ Capacitor: { isNativePlatform: () => true, Plugins: { SriNative: p } } }), p);
  assert.equal(createNativeBridge(null), null);
});

test("status is cleaned; a plugin that fails or answers nonsense gives null", async () => {
  assert.deepEqual(await createNativeBridge(fake().plugin)!.status(), { control: true, voiceService: false, sdk: 34, screenshot: true });
  assert.deepEqual(sanitizeStatus({ control: "yes", voiceService: 1, sdk: "34", screenshot: null }), { control: false, voiceService: false, sdk: 0, screenshot: false }, "only a real true counts");
  assert.equal(sanitizeStatus("x"), null);
  assert.equal(await createNativeBridge(fake({ status: () => { throw new Error("boom"); } }).plugin)!.status(), null);
});

test("look: labels are cleaned and capped, a damaged or oversized picture is dropped, 'allowed' needs a real true", () => {
  const l = sanitizeLook({ allowed: true, app: "TradingView", width: 1080.4, height: "x", labels: ["  a\n", "", 7, "x".repeat(80), ...Array.from({ length: 100 }, (_, i) => "L" + i)], image: "QUJD", shotMessage: "OK" });
  assert.equal(l.allowed, true);
  assert.equal(l.width, 1080);
  assert.equal(l.height, 0);
  assert.equal(l.labels[0], "a");
  assert.equal(l.labels[1].length, 40);
  assert.ok(l.labels.length <= 60);
  assert.equal(l.image, "QUJD");
  assert.equal(sanitizeLook({ allowed: true, image: "not base64 !!" }).image, null);
  assert.equal(sanitizeLook({ allowed: true, image: "A".repeat(700_001) }).image, null);
  assert.equal(sanitizeLook({ allowed: "true" }).allowed, false);
  assert.deepEqual(sanitizeLook(null), { allowed: false, app: null, width: 0, height: 0, labels: [], image: null, shotMessage: null });
});

test("actions: coordinates are kept inside 0..1000, durations inside 150..3000, and the plugin's answer decides ok", async () => {
  const f = fake();
  const b = createNativeBridge(f.plugin)!;
  assert.deepEqual(await b.tap(1500, -20), { ok: true, message: "OK" });
  assert.deepEqual(f.calls.at(-1), ["tap", { x: 1000, y: 0 }]);
  await b.swipe(10.4, 20, 990, 500, 5);
  assert.deepEqual(f.calls.at(-1), ["swipe", { x1: 10, y1: 20, x2: 990, y2: 500, durationMs: 150 }]);
  await b.swipe(0, 0, 1, 1, 99999);
  assert.equal((f.calls.at(-1)![1] as any).durationMs, 3000);
  await b.clickText("x".repeat(200));
  assert.equal(((f.calls.at(-1)![1] as any).text as string).length, 60);
  await b.typeText("y".repeat(500));
  assert.equal(((f.calls.at(-1)![1] as any).text as string).length, 100);
  assert.equal((await createNativeBridge(fake({ tap: () => ({ ok: false, message: "BLOCKED_ORDER_BUTTON" }) }).plugin)!.tap(1, 1)).message, "BLOCKED_ORDER_BUTTON");
  assert.deepEqual(await createNativeBridge(fake({ tap: () => ({ ok: "yes" }) }).plugin)!.tap(1, 1), { ok: false, message: "FAILED" }, "only a real true is success");
});

test("a rejected call turns into its code; a call that never answers times out instead of hanging the conversation", async () => {
  const rej = createNativeBridge(fake({ back: () => { throw new Error("CONTROL_OFF"); } }).plugin)!;
  assert.deepEqual(await rej.back(), { ok: false, message: "CONTROL_OFF" });
  const weird = createNativeBridge(fake({ back: () => { throw new Error("java.lang.NullPointerException at x.y.Z"); } }).plugin)!;
  assert.deepEqual(await weird.back(), { ok: false, message: "FAILED" }, "a stack trace is never passed on");
  const looked = await createNativeBridge(fake({ look: () => { throw new Error("CONTROL_OFF"); } }).plugin)!.look();
  assert.equal(looked.allowed, false);
  assert.equal(looked.shotMessage, "CONTROL_OFF");
});

test("voice service: start reports success only on a real ok, the stop button of the notification is delivered, unsubscribing works", async () => {
  const f = fake();
  const b = createNativeBridge(f.plugin)!;
  assert.equal(await b.startVoiceService(), true);
  assert.equal(await createNativeBridge(fake({ startVoiceService: () => { throw new Error("VOICE_SERVICE_FAILED"); } }).plugin)!.startVoiceService(), false);
  let stopped = 0;
  const off = b.onVoiceStopped(() => { stopped++; });
  await new Promise((r) => setTimeout(r, 5));
  f.emit("voiceStopped");
  assert.equal(stopped, 1);
  off();
  await new Promise((r) => setTimeout(r, 5));
  f.emit("voiceStopped");
  assert.equal(stopped, 1, "no more calls after unsubscribing");
  await b.stopVoiceService();
  assert.equal(f.calls.some((c) => c[0] === "stopVoiceService"), true);
});

test("sessionCapabilities: nothing without the Android extras, nothing unless switched on, screen control also needs Android's service ON", () => {
  const on = { background: true, control: true };
  assert.deepEqual(sessionCapabilities(on, false, { control: true }), { background: false, control: false }, "website");
  assert.deepEqual(sessionCapabilities({ background: false, control: false }, true, { control: true }), { background: false, control: false }, "switches off");
  assert.deepEqual(sessionCapabilities(on, true, { control: false }), { background: true, control: false }, "service off in Android settings");
  assert.deepEqual(sessionCapabilities(on, true, null), { background: true, control: false }, "status unknown");
  assert.deepEqual(sessionCapabilities(on, true, { control: true }), { background: true, control: true });
  assert.deepEqual(sessionCapabilities({ background: false, control: true }, true, { control: true }), { background: false, control: true });
});

test("every code the Java side can send has a plain explanation for the model", () => {
  const java = ["SriControlService.java", "SriNativePlugin.java", "SriVoiceService.java"].map((f) => readFileSync(new URL(`../../android-native/java/${f}`, import.meta.url), "utf8")).join("\n");
  const codes = new Set<string>();
  for (const m of java.matchAll(/(?:run\((?:false|ok|null|base64Jpeg),\s*|reject\()"([A-Z][A-Z0-9_]+)"/g)) codes.add(m[1]);
  for (const m of java.matchAll(/ok \? "OK" : "([A-Z][A-Z0-9_]+)"/g)) codes.add(m[1]);
  assert.ok(codes.size >= 12, `found ${codes.size} codes: ${[...codes].join(", ")}`);
  for (const c of codes) {
    if (c === "OK") continue;
    assert.doesNotMatch(explainNativeCode(c), /^The action did not work \(/, `no plain explanation for ${c}`);
  }
  assert.match(explainNativeCode("SCREENSHOT_FAILED_3"), /screenshot/i);
  assert.match(explainNativeCode("SOMETHING_NEW"), /SOMETHING_NEW/);
});
